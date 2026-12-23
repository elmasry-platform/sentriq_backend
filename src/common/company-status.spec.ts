import { Logger } from '@nestjs/common';
import { companyIsClosed, companyStatusOf, tenantIdFrom } from './company-status';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const logger = { warn: jest.fn() } as unknown as Logger;

describe('company status for the request', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reads the company from the two places the handlers read it, and only when it is unambiguous', () => {
    expect(tenantIdFrom({ headers: { 'x-tenant-id': TENANT } })).toBe(TENANT);
    expect(tenantIdFrom({ query: { tenantId: TENANT } })).toBe(TENANT);
    expect(tenantIdFrom({ headers: { 'x-tenant-id': 'not-a-uuid' } })).toBeUndefined();
    expect(tenantIdFrom({ headers: {}, query: {} })).toBeUndefined();
    expect(tenantIdFrom({ headers: { 'x-tenant-id': TENANT }, query: { tenantId: OTHER } })).toBeUndefined();
  });

  it('asks once per request and answers from the cache after that', async () => {
    const select = jest.fn().mockResolvedValue([{ status: 'suspended' }]);
    const req = { headers: { 'x-tenant-id': TENANT } };
    expect(await companyStatusOf({ select }, req, 't', logger)).toBe('suspended');
    expect(await companyStatusOf({ select }, req, 't', logger)).toBe('suspended');
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('fails open when the read itself fails, and says so', async () => {
    const select = jest.fn().mockRejectedValue(new Error('504 timeout'));
    const status = await companyStatusOf({ select }, { headers: { 'x-tenant-id': TENANT } }, 't', logger);
    expect(status).toBeNull();
    expect(logger.warn).toHaveBeenCalled();
    expect(companyIsClosed(status)).toBe(false);
  });

  it('makes no call at all for a request that names no company, or names it ambiguously', async () => {
    const select = jest.fn();
    expect(await companyStatusOf({ select }, { headers: {} }, 't', logger)).toBeNull();
    expect(await companyStatusOf({ select }, { headers: { 'x-tenant-id': 'junk' } }, 't', logger)).toBeNull();
    expect(await companyStatusOf({ select }, { headers: { 'x-tenant-id': TENANT }, query: { tenantId: OTHER } }, 't', logger)).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it('calls a company closed for any status that is not active', () => {
    expect(companyIsClosed('suspended')).toBe(true);
    expect(companyIsClosed('closed')).toBe(true);
    expect(companyIsClosed('active')).toBe(false);
    expect(companyIsClosed(null)).toBe(false);
    expect(companyIsClosed(undefined)).toBe(false);
  });
});
