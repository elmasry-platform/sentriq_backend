import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';
import { SupabaseAuthGuard } from '../identity/supabase-auth.guard';

const U = '11111111-1111-4111-8111-111111111111', V = '22222222-2222-4222-8222-222222222222';
describe('schedule routes over HTTP (guard and service mocked: NOTHING here touches a database)', () => {
  let app: INestApplication;
  const s = { list: jest.fn(), create: jest.fn(), cancel: jest.fn(), reassign: jest.fn(), upgrade: jest.fn(), occurrences: jest.fn() };
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [SchedulesController], providers: [{ provide: SchedulesService, useValue: s }] })
      .overrideGuard(SupabaseAuthGuard).useValue({ canActivate: (c: { switchToHttp: () => { getRequest: () => { accessToken?: string } } }) => { c.switchToHttp().getRequest().accessToken = 'user-token'; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => Object.values(s).forEach((f) => f.mockReset().mockResolvedValue({ ok: 1 })));
  const http = () => request(app.getHttpServer());
  const body = { tenantId: U, siteId: U, templateId: U, title: 'Fire check', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: V };

  it('create: 201 with the caller token; a missing inspector or the old field name is 400', async () => {
    const r = await http().post('/v1/schedules').send(body);
    expect(r.status).toBe(201); expect(s.create).toHaveBeenCalledWith('user-token', expect.objectContaining({ inspectorMembershipId: V }));
    expect((await http().post('/v1/schedules').send({ ...body, inspectorMembershipId: undefined })).status).toBe(400);
    expect((await http().post('/v1/schedules').send({ ...body, assigneeMembershipId: V })).status).toBe(400);
    expect(s.create).toHaveBeenCalledTimes(1);
  });
  it('cancel, reassign, upgrade: 200 with a body; bad uuid, missing revision or stale field are 400', async () => {
    expect((await http().post(`/v1/schedules/${U}/cancel`).send({ expectedRevision: 2, reason: 'site closed' })).status).toBe(200);
    expect((await http().post(`/v1/schedules/${U}/reassign`).send({ expectedRevision: 2, membershipId: V })).status).toBe(200);
    expect((await http().post(`/v1/schedules/${U}/upgrade`).send({ expectedRevision: 2 })).status).toBe(200);
    expect(s.cancel).toHaveBeenCalledWith('user-token', U, expect.objectContaining({ expectedRevision: 2 }));
    expect((await http().post('/v1/schedules/not-a-uuid/upgrade').send({ expectedRevision: 2 })).status).toBe(400);
    expect((await http().post(`/v1/schedules/${U}/cancel`).send({ reason: 'site closed' })).status).toBe(400);
    expect((await http().post(`/v1/schedules/${U}/reassign`).send({ expectedRevision: 2, membershipId: V, reason: 'old' })).status).toBe(400);
    expect(s.upgrade).toHaveBeenCalledTimes(1);
  });
  it('lists: query parsed, bounds enforced, unknown params 400', async () => {
    expect((await http().get(`/v1/schedules?tenantId=${U}&status=active&limit=5`)).status).toBe(200);
    expect(s.list).toHaveBeenCalledWith('user-token', expect.objectContaining({ tenantId: U, status: 'active', limit: 5 }));
    expect((await http().get(`/v1/occurrences?tenantId=${U}&overdue=true&dueFrom=2026-12-01`)).status).toBe(200);
    expect(s.occurrences).toHaveBeenCalledWith('user-token', expect.objectContaining({ overdue: true, dueFrom: '2026-12-01' }));
    for (const p of ['/v1/schedules', `/v1/schedules?tenantId=${U}&limit=201`, `/v1/schedules?tenantId=${U}&evil=1`, '/v1/occurrences', `/v1/occurrences?tenantId=${U}&overdue=maybe`, `/v1/occurrences?tenantId=${U}&status=overdue`]) {
      expect({ p, s: (await http().get(p)).status }).toEqual({ p, s: 400 });
    }
  });
});
