import request from 'supertest';
import { buildApp, Harness } from '../../test/harness';

/**
 * The library catalogue is a list a person reads, so its order must not be the code string. LIB-CHM-05 sorts above
 * LIB-EQP-01, and a four-digit sequence code sorts before a three-digit one, which is the defect a code-as-primary-sort
 * causes anywhere. The list is recently-updated first, with the code only as a tiebreak.
 */
describe('the library catalogue is not sorted by its code string (CONTRACT §5.1)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRows([]); h.setRpc(() => null); h.setAuthorize(true); });

  const auth = (r: request.Test) => r.set('Authorization', 'Bearer tok');

  it('asks the database for recently updated first, with the code only as a tiebreak', async () => {
    h.setRows({ v_library_templates: [{ id: 't1', code: 'LIB-EQP-01', category: 'equipment', title_en: 'Forklift', title_ar: 'رافعة', updated_at: '2026-11-18', section_count: 2, question_count: 5 }] });
    const res = await auth(request(h.app.getHttpServer()).get('/v1/library/templates'));
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ code: 'LIB-EQP-01', titleEn: 'Forklift', titleAr: 'رافعة', sectionCount: 2 });
    expect(h.sel[0]).toMatchObject({ resource: 'v_library_templates', query: { order: 'updated_at.desc,code.asc', select: '*' } });
  });

  it('keeps the category filter and never orders by code alone', async () => {
    h.setRows({ v_library_templates: [] });
    await auth(request(h.app.getHttpServer()).get('/v1/library/templates?category=storage'));
    expect(h.sel[0].query).toMatchObject({ order: 'updated_at.desc,code.asc', category: 'eq.storage' });
    expect(h.sel[0].query.order).not.toBe('code.asc');
  });
});
