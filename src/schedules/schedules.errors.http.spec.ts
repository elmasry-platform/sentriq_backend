import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { SupabaseAuthGuard } from '../identity/supabase-auth.guard';

const U = '11111111-1111-4111-8111-111111111111', V = '22222222-2222-4222-8222-222222222222';
describe('DB error names through the schedule routes over HTTP (real service, controller and global pipes; PostgREST mocked: NOTHING touches a database)', () => {
  let app: INestApplication;
  const rpc = jest.fn();
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [SchedulesController], providers: [SchedulesService, { provide: PostgrestService, useValue: { rpc, select: jest.fn() } }] })
      .overrideGuard(SupabaseAuthGuard).useValue({ canActivate: (c: { switchToHttp: () => { getRequest: () => { accessToken?: string } } }) => { c.switchToHttp().getRequest().accessToken = 'user-token'; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => rpc.mockReset().mockRejectedValue(new PostgrestError(400, '22023', 'reviewer_same_as_inspector')));
  it('POST /v1/schedules: reviewer_same_as_inspector is 422 {code}', async () => {
    const r = await request(app.getHttpServer()).post('/v1/schedules').send({ tenantId: U, siteId: U, templateId: U, title: 'Fire check', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: V, reviewerMembershipId: V });
    expect(r.status).toBe(422); expect(r.body).toMatchObject({ code: 'reviewer_same_as_inspector' });
    expect(rpc).toHaveBeenCalledWith('schedule_create', expect.objectContaining({ p_reviewer_membership_id: V }), 'user-token');
  });
  it('POST /v1/schedules/:id/reassign: reviewer_same_as_inspector is 422 {code}', async () => {
    const r = await request(app.getHttpServer()).post(`/v1/schedules/${U}/reassign`).send({ expectedRevision: 2, membershipId: V });
    expect(r.status).toBe(422); expect(r.body).toMatchObject({ code: 'reviewer_same_as_inspector' });
    expect(rpc).toHaveBeenCalledWith('schedule_reassign', { p_id: U, p_expected_revision: 2, p_membership_id: V }, 'user-token');
  });
});
