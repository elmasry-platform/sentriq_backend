import request from 'supertest';
import { buildApp, Harness } from '../../test/harness';
import { PostgrestError } from '../supabase/postgrest.service';

const T = '33333333-3333-4333-8333-333333333333';
const F = '4c487ad8-e150-40a2-a09f-493a04f6eeb9';

describe('POST /v1/forms/{id}/publish (CONTRACT §5.1)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRows([]); h.setRpc(() => null); h.setAuthorize(true); });

  const publish = (body: unknown) =>
    request(h.app.getHttpServer()).post(`/v1/forms/${F}/publish`).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send(body as object);

  it('publishes a draft: the RPC answers the version row and the route reports it', async () => {
    h.setRpc((fn) => (fn === 'hse_form_publish' ? { version: 2, publishedAt: '2026-12-16T20:00:00Z' } : null));
    const res = await publish({ revision: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ version: 2, publishedAt: '2026-12-16T20:00:00Z' });
    expect(h.rpc.find((c) => c.fn === 'hse_form_publish')?.args).toEqual({ p_form: F, p_revision: 1 });
  });

  it('refuses a stale revision with 409 stale_revision and publishes nothing', async () => {
    h.setRpc((fn) => {
      if (fn === 'hse_form_publish') throw new PostgrestError(400, '40001', 'stale_revision');
      return null;
    });
    const res = await publish({ revision: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('stale_revision');
  });

  it('a lifecycle guard refusal is named, not a blank validation_failed', async () => {
    h.setRpc((fn) => {
      if (fn === 'hse_form_publish') throw new PostgrestError(400, '22023', 'form_not_in_approval');
      return null;
    });
    const res = await publish({ revision: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('invalid_transition');
    expect(res.body.error.details.reason).toBe('form_not_in_approval');
  });

  it('a definition the database rejects carries its own errors', async () => {
    h.setRpc((fn) => {
      if (fn === 'hse_form_publish') {
        throw new PostgrestError(400, '22023', 'form_validation_failed', undefined, JSON.stringify([{ code: 'no_sections' }]));
      }
      return null;
    });
    const res = await publish({ revision: 1 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_failed');
    expect(res.body.error.details.reason).toBe('form_validation_failed');
    expect(res.body.error.details.formErrors).toEqual([{ code: 'no_sections' }]);
  });

  it('a body without a revision is refused before any database call', async () => {
    const res = await publish({});
    expect(res.status).toBe(400);
    expect(h.rpc.filter((c) => c.fn === 'hse_form_publish')).toHaveLength(0);
  });
});
