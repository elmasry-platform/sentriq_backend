import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { InspectionsController } from './inspections.controller';
import { InspectionSyncService } from './sync.service';
import { InspectionReadService } from './read.service';
import { SupabaseAuthGuard } from '../identity/supabase-auth.guard';

const T = '33333333-3333-4333-8333-333333333333', I = '44444444-4444-4444-8444-444444444444';
describe('inspection read routes over HTTP (guard and services mocked: NOTHING here touches a database)', () => {
  let app: INestApplication;
  const read = { listPage: jest.fn(), get: jest.fn(), reviews: jest.fn(), history: jest.fn(), findings: jest.fn(), queuePage: jest.fn() };
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [InspectionsController], providers: [{ provide: InspectionSyncService, useValue: {} }, { provide: InspectionReadService, useValue: read }] })
      .overrideGuard(SupabaseAuthGuard).useValue({ canActivate: (c: { switchToHttp: () => { getRequest: () => { accessToken?: string; authUser?: { id: string } } } }) => { const r = c.switchToHttp().getRequest(); r.accessToken = 'user-token'; r.authUser = { id: 'user-1' }; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => Object.entries(read).forEach(([k, f]) => f.mockReset().mockResolvedValue(k === 'listPage' || k === 'queuePage' ? { rows: [], nextCursor: null } : [])));
  const get = (p: string) => request(app.getHttpServer()).get(p);

  it('list: parsed query reaches the service with the caller token; status list is split', async () => {
    const r = await get(`/v1/inspections?tenantId=${T}&status=submitted,in_review&limit=5&offset=10`);
    expect(r.status).toBe(200);
    expect(read.listPage).toHaveBeenCalledWith('user-token', expect.objectContaining({ tenantId: T, status: ['submitted', 'in_review'], limit: 5, offset: 10 }), 'user-1');
  });
  it('list: mine=true passes the verified user id; mine cannot carry an id, bad values are 400', async () => {
    expect((await get(`/v1/inspections?tenantId=${T}&mine=true`)).status).toBe(200);
    expect(read.listPage).toHaveBeenLastCalledWith('user-token', expect.objectContaining({ mine: true }), 'user-1');
    for (const q of ['mine=yes', 'mine=1', 'inspectorId=' + T, 'userId=' + T]) expect((await get(`/v1/inspections?tenantId=${T}&${q}`)).status).toBe(400);
  });
  it('list: pagination bounds, status allowlist and unknown params are 400 and never reach the service', async () => {
    for (const qs of ['limit=0', 'limit=201', 'limit=abc', 'offset=-1', 'offset=100001', 'status=bogus', 'status=draft,draft', 'evil=1', '']) {
      const r = await get(`/v1/inspections?${qs}${qs && '&'}${qs === '' ? '' : `tenantId=${T}`}`);
      expect({ qs, status: r.status }).toEqual({ qs, status: 400 });
    }
    expect((await get('/v1/inspections?tenantId=not-a-uuid')).status).toBe(400);
    expect(read.listPage).not.toHaveBeenCalled();
  });
  it('a bad uuid in the path is 400 on every id route', async () => {
    for (const p of ['', '/reviews', '/history', '/findings']) expect((await get(`/v1/inspections/not-a-uuid${p}`)).status).toBe(400);
    expect(read.get).not.toHaveBeenCalled(); expect(read.reviews).not.toHaveBeenCalled();
  });
  it('reviews, history and findings answer 200 with an empty list (not 404) when nothing is visible', async () => {
    for (const p of ['reviews', 'history', 'findings']) {
      const r = await get(`/v1/inspections/${I}/${p}`);
      expect({ p, status: r.status, body: r.body }).toEqual({ p, status: 200, body: [] });
    }
  });
  it('review-queue: path is not read as an inspection id; params parsed; bad input is 400', async () => {
    const r = await get(`/v1/inspections/review-queue?tenantId=${T}&assignedToMe=true&limit=5`);
    expect(r.status).toBe(200);
    expect(read.queuePage).toHaveBeenCalledWith('user-token', expect.objectContaining({ tenantId: T, assignedToMe: true, limit: 5 }));
    expect(read.get).not.toHaveBeenCalled();
    for (const qs of ['', `tenantId=${T}&assignedToMe=maybe`, `tenantId=${T}&limit=0`, `tenantId=${T}&evil=1`]) expect((await get(`/v1/inspections/review-queue?${qs}`)).status).toBe(400);
  });
});
