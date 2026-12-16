import 'reflect-metadata';
import { BadRequestException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { ERROR_SPECS, ApiErrorFilter, apiError } from './api-error';

const host = (headers: Record<string, string> = {}) => {
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  return {
    json,
    status,
    ctx: {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ headers }),
      }),
    },
  };
};

describe('the contract error catalogue', () => {
  it('every code carries the HTTP status CONTRACT §7 fixes, an English message and an Arabic message', () => {
    const fixed: Record<string, number> = {
      validation_failed: 400, reason_required: 400, assignee_equals_reviewer: 400, contractor_company_required: 400,
      multiple_primary_engagements: 400, required_answers_missing: 400, unauthenticated: 401, capability_denied: 403,
      owner_only: 403, self_closure_forbidden: 403, site_outside_delegation: 403, not_found: 404, stale_revision: 409,
      invalid_transition: 409, code_taken: 409, email_exists: 409, invitation_pending: 409, too_large: 413,
      entitlement_inactive: 422,
    };
    const specs = ERROR_SPECS as Record<string, { status: number }>;
    for (const [code, status] of Object.entries(fixed)) expect({ code, status: specs[code].status }).toEqual({ code, status });
    for (const [code, spec] of Object.entries(ERROR_SPECS)) {
      expect({ code, en: spec.message.length > 0, ar: /[\u0600-\u06FF]/.test(spec.messageAr) }).toEqual({ code, en: true, ar: true });
    }
  });

  it('apiError builds an HttpException that already carries both messages and the details', () => {
    const e = apiError('stale_revision', { revision: 3 });
    expect(e.getStatus()).toBe(409);
    expect(e.getResponse()).toMatchObject({ code: 'stale_revision', details: { revision: 3 } });
    expect((e.getResponse() as { messageAr: string }).messageAr).toMatch(/[\u0600-\u06FF]/);
  });
});

describe('ApiErrorFilter - the CONTRACT §0 envelope', () => {
  it('wraps a coded exception as { code, error: { code, message, messageAr, details, requestId } }', () => {
    const h = host({ 'x-request-id': 'req-12345678' });
    new ApiErrorFilter().catch(apiError('capability_denied'), h.ctx as never);
    expect(h.status).toHaveBeenCalledWith(403);
    expect(h.json).toHaveBeenCalledWith({
      code: 'capability_denied',
      error: { code: 'capability_denied', message: ERROR_SPECS.capability_denied.message, messageAr: ERROR_SPECS.capability_denied.messageAr, requestId: 'req-12345678' },
    });
  });

  it('mints a request id when the caller did not send one, and refuses to echo an unsafe one', () => {
    const candidates: Record<string, string>[] = [{}, { 'x-request-id': 'short' }, { 'x-request-id': '<script>' }];
    for (const headers of candidates) {
      const h = host(headers);
      new ApiErrorFilter().catch(apiError('not_found'), h.ctx as never);
      const body = h.json.mock.calls[0][0] as { error: { requestId: string } };
      expect(body.error.requestId).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('turns the ValidationPipe field list into validation_failed with details.fields', () => {
    const h = host();
    new ApiErrorFilter().catch(new BadRequestException({ message: ['name must be longer than or equal to 1 characters', 'code should not be empty'] }), h.ctx as never);
    expect(h.status).toHaveBeenCalledWith(400);
    const body = h.json.mock.calls[0][0] as { code: string; error: { code: string; details: { fields: unknown[] } } };
    expect(body.code).toBe('validation_failed');
    expect(body.error.details.fields).toEqual([
      { field: 'name', constraints: ['must be longer than or equal to 1 characters'] },
      { field: 'code', constraints: ['should not be empty'] },
    ]);
  });

  it('keeps the status of an exception that carries no known code and still answers the envelope', () => {
    const h = host();
    new ApiErrorFilter().catch(new ForbiddenException('forbidden'), h.ctx as never);
    expect(h.status).toHaveBeenCalledWith(403);
    expect(h.json.mock.calls[0][0]).toMatchObject({ code: 'forbidden', error: { code: 'forbidden' } });
  });

  it('an unhandled error is 500 internal_error, never the raw error text', () => {
    const h = host();
    new ApiErrorFilter().catch(new Error('boom: connection string leaked'), h.ctx as never);
    expect(h.status).toHaveBeenCalledWith(500);
    const body = h.json.mock.calls[0][0] as { code: string; error: { message: string } };
    expect(body.code).toBe('internal_error');
    expect(body.error.message).not.toContain('connection string');
  });

  it('a coded HttpException keeps its own status', () => {
    const h = host();
    new ApiErrorFilter().catch(new HttpException({ code: 'busy_retry' }, 503), h.ctx as never);
    expect(h.status).toHaveBeenCalledWith(503);
    expect(h.json.mock.calls[0][0]).toMatchObject({ code: 'busy_retry' });
  });

  it('NotFoundException with an object body keeps its code', () => {
    const h = host();
    new ApiErrorFilter().catch(new NotFoundException({ code: 'finding_not_found' }), h.ctx as never);
    expect(h.status).toHaveBeenCalledWith(404);
    expect(h.json.mock.calls[0][0]).toMatchObject({ code: 'finding_not_found' });
  });
});
