import 'reflect-metadata';
import { INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { PostgrestService } from '../src/supabase/postgrest.service';
import { SupabaseAuthGuard } from '../src/identity/supabase-auth.guard';

/** The caller every HTTP spec signs in as; the real guard is replaced so no token is ever verified. */
export const USER_ID = '11111111-1111-4111-8111-111111111111';

/** The membership the capability guard resolves for USER_ID in the active company unless a spec says otherwise. */
export const MEMBERSHIP_ID = '44444444-4444-4444-8444-444444444444';

export type RpcCall = { fn: string; args: Record<string, unknown> };
export type SelectCall = { resource: string; query: Record<string, string>; profile?: string };

export interface Harness {
  app: INestApplication;
  rpc: RpcCall[];
  sel: SelectCall[];
  /** Rows the next reads answer with (one list for every resource, or one list per resource name). */
  setRows: (rows: Record<string, unknown>[] | Record<string, Record<string, unknown>[]>) => void;
  /** What the next rpcSingle/rpc answers: a function of the name, so one route can be scripted. */
  setRpc: (answer: (fn: string, args: Record<string, unknown>) => unknown) => void;
  /** What api.authorize answers for every capability check in this test. */
  setAuthorize: (allowed: boolean) => void;
  close: () => Promise<void>;
}

/**
 * The whole application with PostgREST mocked: real controllers, services, DTOs, pipes and guards, so a spec checks the
 * routing, the validation, the capability gate and the exact call the database would receive. Nothing here touches a
 * database. `authorize` answers true unless a spec says otherwise, so a route's own logic is what is under test.
 */
export async function buildApp(options: { authorize?: boolean } = {}): Promise<Harness> {
  process.env.SUPABASE_URL = 'https://ref.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon';
  const rpc: RpcCall[] = [];
  const sel: SelectCall[] = [];
  let rows: Record<string, unknown>[] | Record<string, Record<string, unknown>[]> = [];
  let rpcAnswer: (fn: string, args: Record<string, unknown>) => unknown = () => null;
  let authorizeAnswer = options.authorize !== false;

  const pg = {
    rpc: jest.fn(async (fn: string, args: Record<string, unknown>): Promise<unknown> => {
      rpc.push({ fn, args });
      if (fn === 'authorize') return authorizeAnswer;
      // The composed route question the capability guard asks. A spec that stubs it wins; otherwise it answers like
      // api.authorize, so a route's own logic is what the spec is testing.
      if (fn === 'route_authorize') {
        const stubbed = rpcAnswer(fn, args);
        return stubbed ?? [{ allowed: authorizeAnswer, reason_key: authorizeAnswer ? 'allowed' : 'inherited_deny' }];
      }
      return rpcAnswer(fn, args);
    }),
    rpcSingle: jest.fn(async (fn: string, args: Record<string, unknown>): Promise<unknown> => {
      rpc.push({ fn, args });
      return rpcAnswer(fn, args);
    }),
    select: jest.fn(async (resource: string, query: Record<string, string>, _token: string, profile?: string): Promise<unknown> => {
      sel.push({ resource, query, profile });
      if (Array.isArray(rows)) return rows;
      if (rows[resource]) return rows[resource];
      // The capability guard reads the caller's membership id before it asks the database about a capability; a spec
      // that does not stage v_memberships still gets the signed-in caller's own membership.
      if (resource === 'v_memberships') return [{ membershipId: MEMBERSHIP_ID, status: 'active' }];
      return [];
    }),
  };

  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PostgrestService).useValue(pg)
    .overrideGuard(SupabaseAuthGuard).useValue({
      canActivate: (c: { switchToHttp: () => { getRequest: () => { headers: Record<string, string | undefined>; accessToken?: string; authUser?: { id: string } } } }) => {
        const r = c.switchToHttp().getRequest();
        if (!r.headers.authorization) throw new UnauthorizedException('bearer_token_required');
        r.accessToken = 'tok';
        r.authUser = { id: USER_ID };
        return true;
      },
    })
    .compile();
  const app = mod.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();

  return {
    app,
    rpc,
    sel,
    setRows: (next) => { rows = next; },
    setRpc: (answer) => { rpcAnswer = answer; },
    setAuthorize: (allowed) => { authorizeAnswer = allowed; },
    close: () => app.close(),
  };
}
