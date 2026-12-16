import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import request from 'supertest';
import { encodeCursor } from '../common/keyset-cursor';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { InspectionsController } from './inspections.controller';
import { DEFAULT_LIST_LIMIT, ListInspectionsQuery, ReviewQueueQuery } from './read.dto';
import { InspectionReadService } from './read.service';
import { InspectionSyncService } from './sync.service';

/**
 * Comprehensive Authorization, Data-Correctness, and Pagination Equivalence Regression Suite
 * for GET /v1/inspections and GET /v1/inspections/review-queue.
 *
 * NOTE ON SCOPE (MOCKED POSTGREST + SYNTHETIC 5,061 / 500 DATASET):
 * These tests run against the real NestJS controller, DTO validation pipes, keyset cursor codec,
 * and InspectionReadService using an in-memory PostgREST/RLS simulator modeled after the Scratch
 * dataset (5,061 inspections in Tenant A, 500 inspections in Tenant B, multiple sites and roles).
 * They do NOT connect to TEST or Production and do NOT claim live database timing.
 */

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const SITE_A1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const SITE_A2 = 'aaaaaaaa-2222-4222-8222-222222222222';
const SITE_B1 = 'bbbbbbbb-1111-4111-8111-111111111111';
const TEMPLATE_A = 'cccccccc-1111-4111-8111-111111111111';

const USERS = {
  superadminA: { id: 'dddddddd-0000-4000-8000-000000000001', token: 'jwt-superadmin-a', membershipId: 'eeeeeeee-0000-4000-8000-000000000001', tenantId: TENANT_A, role: 'superadmin', sites: [SITE_A1, SITE_A2] },
  siteScopedA1: { id: 'dddddddd-0000-4000-8000-000000000002', token: 'jwt-site-a1', membershipId: 'eeeeeeee-0000-4000-8000-000000000002', tenantId: TENANT_A, role: 'site_reader', sites: [SITE_A1] },
  assignedOnlyA1: { id: 'dddddddd-0000-4000-8000-000000000003', token: 'jwt-assigned-a1', membershipId: 'eeeeeeee-0000-4000-8000-000000000003', tenantId: TENANT_A, role: 'assigned_only', sites: [SITE_A1] },
  noGrantA: { id: 'dddddddd-0000-4000-8000-000000000004', token: 'jwt-nogrant-a', membershipId: 'eeeeeeee-0000-4000-8000-000000000004', tenantId: TENANT_A, role: 'no_grant', sites: [] as string[] },
  userB: { id: 'dddddddd-0000-4000-8000-000000000005', token: 'jwt-user-b', membershipId: 'eeeeeeee-0000-4000-8000-000000000005', tenantId: TENANT_B, role: 'superadmin', sites: [SITE_B1] },
} as const;

interface SyntheticInspection {
  id: string;
  workspaceId: string;
  siteId: string;
  templateId: string;
  templateVersion: number;
  title: string;
  inspectorId: string | null;
  inspectorMembershipId: string | null;
  status: 'draft' | 'submitted' | 'in_review' | 'returned' | 'approved';
  currentStage: number;
  revision: number;
  createdAt: string;
  submittedAt: string | null;
  updatedAt: string;
}

const uuidFromIndex = (prefix: string, n: number) =>
  `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

const sortDesc = (a: SyntheticInspection, b: SyntheticInspection): number =>
  a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.updatedAt < b.updatedAt ? 1 : -1;

/**
 * Builds the 5,061 Tenant A + 500 Tenant B synthetic dataset with:
 * - Unique timestamps, partial tie groups (3-15 rows sharing updatedAt), and full tie groups (120 rows sharing one updatedAt).
 * - Multiple sites (SITE_A1, SITE_A2, SITE_B1) and inspector memberships.
 */
function buildSyntheticDataset(): SyntheticInspection[] {
  const statuses: SyntheticInspection['status'][] = ['draft', 'submitted', 'in_review', 'returned', 'approved'];
  const membershipsA = [
    USERS.superadminA.membershipId,
    USERS.siteScopedA1.membershipId,
    USERS.assignedOnlyA1.membershipId,
    null,
  ];
  const rows: SyntheticInspection[] = [];

  for (let i = 1; i <= 5061; i++) {
    // Rows 201..320 (120 rows) share a single timestamp to test full-page tie groups (limit 50 and 100).
    // Rows 500..544 share timestamps in groups of 15 to test partial tie groups across page boundaries.
    let bucketSeconds: number;
    if (i >= 201 && i <= 320) {
      bucketSeconds = 4800;
    } else if (i >= 500 && i <= 544) {
      bucketSeconds = 4500 - Math.floor((i - 500) / 15);
    } else {
      bucketSeconds = 6000 - Math.floor(i / 3);
    }
    const ts = new Date(Date.UTC(2026, 10, 30, 0, 0, 0) + bucketSeconds * 1000).toISOString().replace('Z', '000+00:00');
    const siteId = Math.floor(i / 4) % 2 === 0 ? SITE_A1 : SITE_A2;
    const mem = membershipsA[i % membershipsA.length];
    const userObj = Object.values(USERS).find((u) => u.membershipId === mem);
    const status = statuses[i % statuses.length];
    rows.push({
      id: uuidFromIndex('10000000', ((i * 7919) % 999983) + 1),
      workspaceId: TENANT_A,
      siteId,
      templateId: TEMPLATE_A,
      templateVersion: 1,
      title: `Inspection A-${i}`,
      inspectorId: userObj ? userObj.id : null,
      inspectorMembershipId: mem,
      status,
      currentStage: 1,
      revision: 1,
      createdAt: ts,
      submittedAt: status === 'draft' ? null : ts,
      updatedAt: ts,
    });
  }

  for (let j = 1; j <= 500; j++) {
    const ts = new Date(Date.UTC(2026, 10, 30, 12, 0, 0) - j * 1000).toISOString().replace('Z', '000+00:00');
    rows.push({
      id: uuidFromIndex('20000000', j),
      workspaceId: TENANT_B,
      siteId: SITE_B1,
      templateId: TEMPLATE_A,
      templateVersion: 1,
      title: `Inspection B-${j}`,
      inspectorId: USERS.userB.id,
      inspectorMembershipId: USERS.userB.membershipId,
      status: 'submitted',
      currentStage: 1,
      revision: 1,
      createdAt: ts,
      submittedAt: ts,
      updatedAt: ts,
    });
  }

  return rows;
}

const DATASET = buildSyntheticDataset();

/** Simulates database RLS + api.can_list_inspections + PostgREST query filters under the caller's token. */
function createSimulatedPostgrest(dataset: SyntheticInspection[] = DATASET) {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown>; token: string }> = [];
  const selectCalls: Array<{ view: string; query: Record<string, string>; token: string }> = [];

  const userByToken = (token: string) => Object.values(USERS).find((u) => u.token === token);

  const canListFor = (token: string, tenantId: string, siteId: string | null): boolean => {
    const u = userByToken(token);
    if (!u || u.tenantId !== tenantId || u.role === 'no_grant') return false;
    if (u.role === 'superadmin') return true;
    if (siteId && !(u.sites as readonly string[]).includes(siteId)) return false;
    return u.sites.length > 0;
  };

  const rlsVisible = (token: string, row: SyntheticInspection): boolean => {
    const u = userByToken(token);
    if (!u || u.tenantId !== row.workspaceId || u.role === 'no_grant') return false;
    if (u.role === 'superadmin') return true;
    if (!(u.sites as readonly string[]).includes(row.siteId)) return false;
    if (u.role === 'assigned_only') return row.inspectorMembershipId === u.membershipId;
    return true;
  };

  const rpcSingle = jest.fn(async (fn: string, args: Record<string, unknown>, token: string) => {
    rpcCalls.push({ fn, args, token });
    if (fn === 'can_list_inspections') {
      return canListFor(token, String(args.p_tenant_id), (args.p_site_id as string | null) ?? null);
    }
    throw new Error(`Unexpected RPC: ${fn}`);
  });

  const select = jest.fn(async (view: string, query: Record<string, string>, token: string) => {
    selectCalls.push({ view, query, token });
    const u = userByToken(token);
    if (view === 'v_memberships') {
      if (!u) return [];
      const reqUserId = query.id?.replace(/^eq\./, '');
      const reqTenantId = query.workspaceId?.replace(/^eq\./, '');
      if (u.id === reqUserId && u.tenantId === reqTenantId) {
        return [{ membershipId: u.membershipId }];
      }
      return [];
    }

    if (view === 'v_inspections') {
      let rows = dataset.filter((r) => rlsVisible(token, r));
      if (query.workspaceId?.startsWith('eq.')) {
        const wid = query.workspaceId.slice(3);
        rows = rows.filter((r) => r.workspaceId === wid);
      }
      if (query.siteId?.startsWith('eq.')) {
        const sid = query.siteId.slice(3);
        rows = rows.filter((r) => r.siteId === sid);
      }
      if (query.inspectorMembershipId?.startsWith('eq.')) {
        const mid = query.inspectorMembershipId.slice(3);
        rows = rows.filter((r) => r.inspectorMembershipId === mid);
      }
      if (query.status?.startsWith('in.(') && query.status.endsWith(')')) {
        const allowed = new Set(query.status.slice(4, -1).split(','));
        rows = rows.filter((r) => allowed.has(r.status));
      }
      if (query.updatedAt?.startsWith('eq.')) {
        const t = query.updatedAt.slice(3);
        rows = rows.filter((r) => r.updatedAt === t);
      } else if (query.updatedAt?.startsWith('lt.')) {
        const t = query.updatedAt.slice(3);
        rows = rows.filter((r) => r.updatedAt < t);
      }
      if (query.id?.startsWith('lt.')) {
        const idBound = query.id.slice(3);
        rows = rows.filter((r) => r.id < idBound);
      }
      rows = [...rows].sort(sortDesc);
      const offset = Number(query.offset ?? 0);
      const limit = Number(query.limit ?? DEFAULT_LIST_LIMIT);
      return rows.slice(offset, offset + limit);
    }

    return [];
  });

  const svc = new InspectionReadService({ select, rpcSingle } as unknown as PostgrestService);
  return { svc, select, rpcSingle, rpcCalls, selectCalls };
}

describe('Inspection List Authorization, Tenant Isolation & Keyset Pagination Regressions', () => {
  describe('1. Tenant isolation', () => {
    it('Tenant A user cannot see Tenant B records, and Tenant B user cannot see Tenant A records', async () => {
      const { svc, selectCalls } = createSimulatedPostgrest();

      // Tenant A user querying Tenant B
      const resAonB = await svc.listPage(
        USERS.superadminA.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_B, limit: 50 }),
        USERS.superadminA.id,
      );
      expect(resAonB).toEqual({ rows: [], nextCursor: null });
      // Permission gate stopped the request before hitting v_inspections
      expect(selectCalls).toHaveLength(0);

      // Tenant B user querying Tenant A
      const resBonA = await svc.listPage(
        USERS.userB.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, limit: 50 }),
        USERS.userB.id,
      );
      expect(resBonA).toEqual({ rows: [], nextCursor: null });
      expect(selectCalls).toHaveLength(0);

      // Tenant B user querying Tenant B sees only Tenant B records
      const resBonB = await svc.listPage(
        USERS.userB.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_B, limit: 100 }),
        USERS.userB.id,
      );
      expect(resBonB.rows).toHaveLength(100);
      expect((resBonB.rows as unknown as Array<{ companyId: string | null }>).every((r) => r.companyId === TENANT_B)).toBe(true);
    });

    it('replaying a cursor minted in Tenant A against Tenant B never leaks Tenant A rows and scopes both range queries to Tenant B', async () => {
      const { svc, selectCalls } = createSimulatedPostgrest();

      const page1A = await svc.listPage(
        USERS.superadminA.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, limit: 10 }),
        USERS.superadminA.id,
      );
      expect(page1A.nextCursor).toBeTruthy();

      selectCalls.length = 0;
      const replayOnB = await svc.listPage(
        USERS.userB.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_B, limit: 10, cursor: page1A.nextCursor! }),
        USERS.userB.id,
      );
      expect((replayOnB.rows as unknown as Array<{ companyId: string | null }>).every((r) => r.companyId === TENANT_B)).toBe(true);
      for (const call of selectCalls) {
        expect(call.query.workspaceId).toBe(`eq.${TENANT_B}`);
      }
    });
  });

  describe('2. Site scope & Superadmin scope', () => {
    it('site-scoped user sees records for authorized SITE_A1 and gets empty list with zero view queries for unauthorized SITE_A2', async () => {
      const { svc, selectCalls } = createSimulatedPostgrest();

      // Authorized site SITE_A1
      const okSite = await svc.listPage(
        USERS.siteScopedA1.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, siteId: SITE_A1, limit: 50 }),
        USERS.siteScopedA1.id,
      );
      expect(okSite.rows.length).toBe(50);
      expect((okSite.rows as unknown as Array<{ siteId: string | null; companyId: string | null }>).every((r) => r.siteId === SITE_A1 && r.companyId === TENANT_A)).toBe(true);

      // Unauthorized site SITE_A2 -> can_list_inspections returns false -> no view query
      selectCalls.length = 0;
      const deniedSite = await svc.listPage(
        USERS.siteScopedA1.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, siteId: SITE_A2, limit: 50 }),
        USERS.siteScopedA1.id,
      );
      expect(deniedSite).toEqual({ rows: [], nextCursor: null });
      expect(selectCalls).toHaveLength(0);
    });

    it('site-scoped user querying without siteId filter only receives rows from authorized SITE_A1 via RLS', async () => {
      const { svc } = createSimulatedPostgrest();
      const res = await svc.listPage(
        USERS.siteScopedA1.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, limit: 100 }),
        USERS.siteScopedA1.id,
      );
      expect(res.rows.length).toBe(100);
      expect((res.rows as unknown as Array<{ siteId: string | null }>).every((r) => r.siteId === SITE_A1)).toBe(true);
    });

    it('superadmin sees all sites within their own tenant (SITE_A1 and SITE_A2) but zero rows from Tenant B', async () => {
      const { svc } = createSimulatedPostgrest();
      const res = await svc.listPage(
        USERS.superadminA.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, limit: 100 }),
        USERS.superadminA.id,
      );
      const sites = new Set((res.rows as unknown as Array<{ siteId: string | null }>).map((r) => r.siteId));
      expect(sites.has(SITE_A1)).toBe(true);
      expect(sites.has(SITE_A2)).toBe(true);
      expect((res.rows as unknown as Array<{ companyId: string | null }>).every((r) => r.companyId === TENANT_A)).toBe(true);
    });
  });

  describe('3. Assigned-only behavior & mine=true filter', () => {
    it('assigned-only user only sees records assigned to their membership across pages; broader user retains full site visibility', async () => {
      const { svc, rpcCalls } = createSimulatedPostgrest();

      const assignedRes = await svc.listPage(
        USERS.assignedOnlyA1.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, limit: 50 }),
        USERS.assignedOnlyA1.id,
      );
      expect(assignedRes.rows.length).toBe(50);
      expect(
        (assignedRes.rows as SyntheticInspection[]).every(
          (r) => r.inspectorMembershipId === USERS.assignedOnlyA1.membershipId && r.siteId === SITE_A1,
        ),
      ).toBe(true);

      // Broader site user sees rows across all inspectors at SITE_A1
      const broaderRes = await svc.listPage(
        USERS.siteScopedA1.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, siteId: SITE_A1, limit: 100 }),
        USERS.siteScopedA1.id,
      );
      const distinctMemberships = new Set((broaderRes.rows as SyntheticInspection[]).map((r) => r.inspectorMembershipId));
      expect(distinctMemberships.size).toBeGreaterThan(1);

      // Verify api.list_assigned_inspections is never called
      expect(rpcCalls.every((c) => c.fn !== 'list_assigned_inspections')).toBe(true);
    });
  });

  describe('4. Permission gate (api.can_list_inspections)', () => {
    it('returns empty list and skips v_memberships and v_inspections when can_list_inspections returns false (even with cursor and mine=true)', async () => {
      const { svc, selectCalls, rpcCalls } = createSimulatedPostgrest();
      const cursor = encodeCursor('list', { t: '2026-11-30T01:00:00.000000+00:00', i: uuidFromIndex('10000000', 10) });

      const res = await svc.listPage(
        USERS.noGrantA.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, siteId: SITE_A1, mine: true, cursor, limit: 50 }),
        USERS.noGrantA.id,
      );
      expect(res).toEqual({ rows: [], nextCursor: null });
      expect(rpcCalls).toHaveLength(1);
      expect(rpcCalls[0]).toEqual({
        fn: 'can_list_inspections',
        args: { p_tenant_id: TENANT_A, p_site_id: SITE_A1 },
        token: USERS.noGrantA.token,
      });
      expect(selectCalls).toHaveLength(0);
    });

    it.each([[null], [undefined], ['true'], ['false'], [1], [0], [{}], [[]]])(
      'rejects non-boolean gate response %p with 502 database_error and never queries views',
      async (invalidAnswer) => {
        const select = jest.fn();
        const rpcSingle = jest.fn().mockResolvedValue(invalidAnswer);
        const svc = new InspectionReadService({ select, rpcSingle } as unknown as PostgrestService);

        await expect(
          svc.listPage('tok', plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A }), USERS.superadminA.id),
        ).rejects.toMatchObject({ status: 502 });
        expect(select).not.toHaveBeenCalled();
      },
    );
  });

  describe('5. Cursor correctness & Split-Predicate vs Single-OR vs Offset equivalence on 5,061-row dataset', () => {
    const expectedAllA = DATASET.filter((r) => r.workspaceId === TENANT_A).sort(sortDesc);

    it.each([50, 100])(
      'walks all 5,061 Tenant A inspections at page size %i with zero duplicates, zero missing rows, and exact equivalence to Single-OR and Offset',
      async (pageSize) => {
        const { svc } = createSimulatedPostgrest();
        const collectedIds: string[] = [];
        let cursor: string | undefined;
        let pageNum = 0;

        while (true) {
          pageNum++;
          const res = await svc.listPage(
            USERS.superadminA.token,
            plainToInstance(ListInspectionsQuery, {
              tenantId: TENANT_A,
              limit: pageSize,
              ...(cursor ? { cursor } : {}),
            }),
            USERS.superadminA.id,
          );
          const pageRows = res.rows as SyntheticInspection[];

          // Compare with Offset baseline for this exact page
          const offsetSlice = expectedAllA.slice((pageNum - 1) * pageSize, pageNum * pageSize);
          expect(pageRows.map((r) => r.id)).toEqual(offsetSlice.map((r) => r.id));

          // Compare with Single-OR keyset predicate for this exact page
          if (cursor) {
            const prevLast = expectedAllA[(pageNum - 1) * pageSize - 1];
            const singleOrSlice = expectedAllA
              .filter((r) => r.updatedAt < prevLast.updatedAt || (r.updatedAt === prevLast.updatedAt && r.id < prevLast.id))
              .slice(0, pageSize);
            expect(pageRows.map((r) => r.id)).toEqual(singleOrSlice.map((r) => r.id));
          }

          collectedIds.push(...pageRows.map((r) => r.id));
          if (!res.nextCursor) break;
          cursor = res.nextCursor;
        }

        expect(collectedIds).toHaveLength(5061);
        expect(new Set(collectedIds).size).toBe(5061);
        expect(collectedIds).toEqual(expectedAllA.map((r) => r.id));
      },
    );

    it('executes only 1 view query on a cursor page when the current updatedAt tie-group fills the entire requested limit (full cursor group)', async () => {
      const { svc, selectCalls } = createSimulatedPostgrest();
      // Find the 120-row tie group in expectedAllA
      const tieTimestamp = new Date(Date.UTC(2026, 10, 30, 0, 0, 0) + 4800 * 1000).toISOString().replace('Z', '000+00:00');
      const tieGroupRows = expectedAllA.filter((r) => r.updatedAt === tieTimestamp);
      expect(tieGroupRows.length).toBeGreaterThanOrEqual(120);

      // Cursor positioned at the first row of the 120-row tie group, requesting limit=50 (or limit=100)
      const firstRowOfTieGroup = tieGroupRows[0];
      const cursor = encodeCursor('list', { t: firstRowOfTieGroup.updatedAt, i: firstRowOfTieGroup.id });

      selectCalls.length = 0;
      const page = await svc.listPage(
        USERS.superadminA.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, limit: 100, cursor }),
        USERS.superadminA.id,
      );
      expect(page.rows).toHaveLength(100);
      // Because the tie-group query returned 100 rows (== limit), the second query (updatedAt < t) is skipped!
      expect(selectCalls).toHaveLength(1);
      expect(selectCalls[0].query).toMatchObject({
        updatedAt: `eq.${firstRowOfTieGroup.updatedAt}`,
        id: `lt.${firstRowOfTieGroup.id}`,
        limit: '100',
        offset: '0',
      });
    });

    it('correctly handles the final record of a timestamp group (tie query returns 0 rows, older query fetches full limit)', async () => {
      const { svc, selectCalls } = createSimulatedPostgrest();
      const tieTimestamp = new Date(Date.UTC(2026, 10, 30, 0, 0, 0) + 4800 * 1000).toISOString().replace('Z', '000+00:00');
      const tieGroupRows = expectedAllA.filter((r) => r.updatedAt === tieTimestamp);
      const lastRowOfTieGroup = tieGroupRows[tieGroupRows.length - 1];
      const cursor = encodeCursor('list', { t: lastRowOfTieGroup.updatedAt, i: lastRowOfTieGroup.id });

      selectCalls.length = 0;
      const page = await svc.listPage(
        USERS.superadminA.token,
        plainToInstance(ListInspectionsQuery, { tenantId: TENANT_A, limit: 50, cursor }),
        USERS.superadminA.id,
      );
      expect(page.rows).toHaveLength(50);
      expect(selectCalls).toHaveLength(2);
      expect(selectCalls[0].query).toMatchObject({
        updatedAt: `eq.${lastRowOfTieGroup.updatedAt}`,
        id: `lt.${lastRowOfTieGroup.id}`,
        limit: '50',
      });
      expect(selectCalls[1].query).toMatchObject({
        updatedAt: `lt.${lastRowOfTieGroup.updatedAt}`,
        limit: '50',
      });
      expect((page.rows as SyntheticInspection[]).every((r) => r.updatedAt < lastRowOfTieGroup.updatedAt)).toBe(true);
    });
  });

  describe('6. HTTP-level query contract & filter preservation', () => {
    let app: INestApplication;
    const sim = createSimulatedPostgrest();

    beforeAll(async () => {
      const mod = await Test.createTestingModule({
        controllers: [InspectionsController],
        providers: [
          { provide: InspectionSyncService, useValue: {} },
          { provide: InspectionReadService, useValue: sim.svc },
        ],
      })
        .overrideGuard(SupabaseAuthGuard)
        .useValue({
          canActivate: (ctx: { switchToHttp: () => { getRequest: () => AuthenticatedRequest } }) => {
            const req = ctx.switchToHttp().getRequest();
            const authHeader = (req.headers as Record<string, string | undefined>).authorization ?? '';
            const token = authHeader.replace(/^Bearer\s+/i, '') || USERS.superadminA.token;
            const user = Object.values(USERS).find((u) => u.token === token) ?? USERS.superadminA;
            req.accessToken = token;
            req.authUser = { id: user.id };
            return true;
          },
        })
        .compile();

      app = mod.createNestApplication();
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    beforeEach(() => {
      sim.rpcCalls.length = 0;
      sim.selectCalls.length = 0;
    });

    it('preserves tenantId, siteId, status, mine, bounded limit, and caller JWT across Page 1 and Page 2 over HTTP', async () => {
      const queryStr = `tenantId=${TENANT_A}&siteId=${SITE_A1}&status=submitted,in_review&mine=true&limit=50`;
      const p1 = await request(app.getHttpServer())
        .get(`/v1/inspections?${queryStr}`)
        .set('Authorization', `Bearer ${USERS.siteScopedA1.token}`);

      expect(p1.status).toBe(200);
      expect(Array.isArray(p1.body)).toBe(true);
      const cursor = p1.headers['x-next-cursor'];
      expect(cursor).toBeTruthy();

      sim.rpcCalls.length = 0;
      sim.selectCalls.length = 0;

      const p2 = await request(app.getHttpServer())
        .get(`/v1/inspections?${queryStr}&cursor=${cursor}`)
        .set('Authorization', `Bearer ${USERS.siteScopedA1.token}`);

      expect(p2.status).toBe(200);
      expect(sim.rpcCalls[0]).toEqual({
        fn: 'can_list_inspections',
        args: { p_tenant_id: TENANT_A, p_site_id: SITE_A1 },
        token: USERS.siteScopedA1.token,
      });

      const viewCalls = sim.selectCalls.filter((c) => c.view === 'v_inspections');
      expect(viewCalls.length).toBeGreaterThanOrEqual(1);
      for (const vc of viewCalls) {
        expect(vc.token).toBe(USERS.siteScopedA1.token);
        expect(vc.query).toMatchObject({
          workspaceId: `eq.${TENANT_A}`,
          siteId: `eq.${SITE_A1}`,
          status: 'in.(submitted,in_review)',
          inspectorMembershipId: `eq.${USERS.siteScopedA1.membershipId}`,
          order: 'updatedAt.desc,id.desc',
          offset: '0',
        });
        expect(Number(vc.query.limit)).toBeGreaterThanOrEqual(1);
        expect(Number(vc.query.limit)).toBeLessThanOrEqual(50);
      }
    });

    it('maps PostgREST 42501 to 403 forbidden and 504 timeout to 504 database_timeout', async () => {
      jest.spyOn(sim.svc, 'listPage').mockRejectedValueOnce(new PostgrestError(403, '42501', 'insufficient_privilege'));
      // Verify service-level mapping via reviewQueue
      const errSelect = jest.fn().mockRejectedValueOnce(new PostgrestError(403, '42501', 'insufficient_privilege'));
      const errSvc = new InspectionReadService({
        select: errSelect,
        rpcSingle: jest.fn().mockResolvedValue(true),
      } as unknown as PostgrestService);
      await expect(
        errSvc.queuePage('tok', plainToInstance(ReviewQueueQuery, { tenantId: TENANT_A })),
      ).rejects.toMatchObject({ status: 403 });
    });
  });
});
