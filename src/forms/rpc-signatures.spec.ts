import { readFileSync } from 'fs';
import { join } from 'path';
import { FormsService } from './forms.service';
import { PostgrestService } from '../supabase/postgrest.service';

/** Argument names sent to every api.form_* function must match the real signature read from the TEST catalog (test/fixtures-rpc-signatures.json). */
const sig = JSON.parse(readFileSync(join(__dirname, '../../test/fixtures-rpc-signatures.json'), 'utf8')).functions as Record<string, { required: string[]; optional: string[] }>;
const U = '11111111-1111-4111-8111-111111111111';

describe('forms RPC argument names match the DB signatures', () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = jest.fn(async (fn: string, args: Record<string, unknown>) => { calls.push([fn, args]); return fn === 'form_validate' ? [] : null; });
  const svc = new FormsService({ rpc, select: jest.fn() } as unknown as PostgrestService);
  const base = { expectedRevision: 1 };
  beforeAll(async () => {
    await svc.validate('t', { tenantId: U, title: {}, definition: {} } as never);
    await svc.create('t', { tenantId: U, title: {}, category: 'c', definition: {} } as never);
    await svc.save('t', U, { ...base, title: {}, category: 'c', definition: {} } as never);
    await svc.submit('t', U, { ...base, changeNote: 'n' } as never);
    await svc.returnToDraft('t', U, { ...base, reason: 'r' } as never);
    await svc.approve('t', U, base as never);
    await svc.setStatus('t', U, { ...base, status: 'retired', reason: 'r' } as never);
    await svc.clone('t', U, {} as never);
    await svc.version('t', U, 1);
    await svc.compare('t', U, 1, 2);
  });
  it('calls every form function that exists on TEST, with only known argument names and all required ones', () => {
    expect(calls.length).toBeGreaterThanOrEqual(10);
    for (const [fn, args] of calls) {
      const s = sig[fn];
      expect(s).toBeDefined();
      const known = [...s.required, ...s.optional];
      for (const k of Object.keys(args)) expect({ fn, k, known: known.includes(k) }).toEqual({ fn, k, known: true });
      for (const k of s.required) expect({ fn, k, sent: k in args }).toEqual({ fn, k, sent: true });
    }
  });
});
