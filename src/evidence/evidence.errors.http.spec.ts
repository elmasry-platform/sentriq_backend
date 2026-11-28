import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { EvidenceController } from './evidence.controller';
import { EvidenceService } from './evidence.service';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { StorageService } from '../supabase/storage.service';
import { SupabaseAuthGuard } from '../identity/supabase-auth.guard';

const U = '11111111-1111-4111-8111-111111111111';
describe('evidence_target_missing through POST /v1/evidence/intents over HTTP (real service, controller and global pipes; PostgREST mocked: NOTHING touches a database)', () => {
  let app: INestApplication;
  const rpc = jest.fn();
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [EvidenceController], providers: [EvidenceService, { provide: PostgrestService, useValue: { rpc } }, { provide: StorageService, useValue: {} }] })
      .overrideGuard(SupabaseAuthGuard).useValue({ canActivate: (c: { switchToHttp: () => { getRequest: () => { accessToken?: string } } }) => { c.switchToHttp().getRequest().accessToken = 'user-token'; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  it('404 {code: evidence_target_missing}, no DB text', async () => {
    rpc.mockReset().mockRejectedValue(new PostgrestError(400, '22023', 'evidence_target_missing'));
    const r = await request(app.getHttpServer()).post('/v1/evidence/intents').send({ tenantId: U, clientEvidenceId: U, inspectionId: U, questionId: 'q1', fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 1000, sha256: 'a'.repeat(64) });
    expect(r.status).toBe(404); expect(r.body).toMatchObject({ code: 'evidence_target_missing' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
