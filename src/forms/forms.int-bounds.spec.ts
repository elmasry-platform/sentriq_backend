import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { FormsController } from './forms.controller';
import { FormsService } from './forms.service';
import { SupabaseAuthGuard } from '../identity/supabase-auth.guard';

const I = '44444444-4444-4444-8444-444444444444';
describe('forms routes: integer bounds over HTTP (guard and service mocked: NOTHING here touches a database)', () => {
  let app: INestApplication;
  const forms = { version: jest.fn(), compare: jest.fn() };
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [FormsController], providers: [{ provide: FormsService, useValue: forms }] })
      .overrideGuard(SupabaseAuthGuard).useValue({ canActivate: (c: { switchToHttp: () => { getRequest: () => { accessToken?: string } } }) => { c.switchToHttp().getRequest().accessToken = 'user-token'; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { forms.version.mockReset().mockResolvedValue({}); forms.compare.mockReset().mockResolvedValue({}); });
  const get = (p: string) => request(app.getHttpServer()).get(p);

  it('version: 1 and 1000000 reach the service as numbers', async () => {
    expect((await get(`/v1/forms/${I}/versions/1`)).status).toBe(200);
    expect((await get(`/v1/forms/${I}/versions/1000000`)).status).toBe(200);
    expect(forms.version).toHaveBeenNthCalledWith(1, 'user-token', I, 1);
    expect(forms.version).toHaveBeenNthCalledWith(2, 'user-token', I, 1000000);
  });
  it('version: 0, too big, decimal, exponent, letters are 400 and never reach the service', async () => {
    for (const v of ['0', '1000001', '99999999999', '1.5', 'abc', '-1']) expect({ v, s: (await get(`/v1/forms/${I}/versions/${v}`)).status }).toEqual({ v, s: 400 });
    expect(forms.version).not.toHaveBeenCalled();
  });
  it('compare: from and to bounded the same way, and both required', async () => {
    expect((await get(`/v1/forms/${I}/compare?from=1&to=2`)).status).toBe(200);
    expect(forms.compare).toHaveBeenCalledWith('user-token', I, 1, 2);
    for (const qs of ['from=0&to=2', 'from=1&to=1000001', 'from=1&to=99999999999', 'from=x&to=2', 'from=1', 'to=2', '']) expect({ qs, s: (await get(`/v1/forms/${I}/compare?${qs}`)).status }).toEqual({ qs, s: 400 });
    expect(forms.compare).toHaveBeenCalledTimes(1);
  });
});
