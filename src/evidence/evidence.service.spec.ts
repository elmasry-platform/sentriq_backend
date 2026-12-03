import { BadGatewayException, ConflictException, ForbiddenException, HttpException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { EvidenceService } from './evidence.service';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { StorageService } from '../supabase/storage.service';
import { evidenceFlags } from '../policy/policy';

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const dto = { tenantId: U, clientEvidenceId: U, linkedType: 'inspection' as const, linkedId: U, fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 1000 };
const mk = (rpc: jest.Mock, sign = jest.fn().mockResolvedValue('https://x/signed')) =>
  new EvidenceService({ rpc } as unknown as PostgrestService, { signedDownloadUrl: sign } as unknown as StorageService);
const err = (m: string, code = '22023', status = 400) => jest.fn().mockRejectedValue(new PostgrestError(status, code, m));

describe('EvidenceService', () => {
  it('rejects video and oversize before touching the DB', async () => {
    const rpc = jest.fn();
    await expect(mk(rpc).createIntent('t', { ...dto, mimeType: 'video/mp4' })).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(mk(rpc).createIntent('t', { ...dto, bytes: 10 * 1024 * 1024 + 1 })).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('forwards token and client id (duplicate prevention is keyed by client id)', async () => {
    const rpc = jest.fn().mockResolvedValue({ id: 'e1' });
    await mk(rpc).createIntent('tokA', dto);
    expect(rpc).toHaveBeenCalledWith('evidence_create_intent', { p_tenant_id: U, p_linked_type: 'inspection', p_linked_id: U, p_file_name: 'a.jpg', p_mime_type: 'image/jpeg', p_size_bytes: 1000, p_original_sha256: null, p_supersedes: null, p_client_request_id: U }, 'tokA');
  });
  it('passes the original hash, the superseded row id and the client id', async () => {
    const rpc = jest.fn().mockResolvedValue({ id: 'e1' });
    await mk(rpc).createIntent('t', { ...dto, originalSha256: 'b'.repeat(64), supersedes: V });
    expect(rpc).toHaveBeenCalledWith('evidence_create_intent', expect.objectContaining({ p_original_sha256: 'b'.repeat(64), p_supersedes: V, p_client_request_id: U }), 't');
  });
  it('retry with the same clientEvidenceId and same content: the same DB row comes back both times, and both calls carry the same p_client_request_id (the DB decides; mocked)', async () => {
    const row = { evidenceId: V, storageKey: 'k', fileName: 'a.jpg', mimeType: 'image/jpeg', status: 'pending' };
    const rpc = jest.fn().mockResolvedValue(row);
    const a = await mk(rpc).createIntent('t', dto); const b = await mk(rpc).createIntent('t', dto);
    expect(a).toEqual(b); expect(rpc.mock.calls[0][1].p_client_request_id).toBe(U); expect(rpc.mock.calls[1][1].p_client_request_id).toBe(U);
  });
  it('same clientEvidenceId with other content: DB evidence_request_id_reused is 409 with its own code', async () => {
    const e = await mk(err('evidence_request_id_reused')).createIntent('t', dto).catch((x) => x);
    expect((e as HttpException).getStatus()).toBe(409); expect((e as HttpException).getResponse()).toMatchObject({ code: 'evidence_request_id_reused' });
  });
  it('same client id with different content = 409 payload_mismatch', async () => {
    await expect(mk(err('evidence_payload_mismatch')).createIntent('t', dto)).rejects.toBeInstanceOf(ConflictException);
  });
  it('aggregate limit from DB = 422; RLS denial = 403; unknown = 502', async () => {
    await expect(mk(err('evidence_submission_too_large')).createIntent('t', dto)).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(mk(err('x', '42501', 403)).createIntent('t', dto)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(mk(err('boom', 'XX', 500)).createIntent('t', dto)).rejects.toBeInstanceOf(BadGatewayException);
  });
  it('download sends p_tenant_id and p_evidence_id, signs the DB storageKey for 10 minutes with the caller token, and never returns the key', async () => {
    const sign = jest.fn().mockResolvedValue('https://x/signed');
    const rpc = jest.fn().mockResolvedValue({ evidenceId: U, storageKey: 'p/a.jpg', fileName: 'a.jpg', mimeType: 'image/jpeg', sizeBytes: 5, sha256: 'a'.repeat(64), supersededBy: null, expiresInSeconds: 600, disposition: 'attachment' });
    const out = await mk(rpc, sign).download('tokA', U, V);
    expect(rpc).toHaveBeenCalledWith('evidence_get_download', { p_tenant_id: V, p_evidence_id: U }, 'tokA');
    expect(sign).toHaveBeenCalledWith('sentriq-hse-evidence', 'p/a.jpg', 600, 'tokA');
    expect(out).toMatchObject({ url: 'https://x/signed', expiresInSeconds: 600, fileName: 'a.jpg', disposition: 'attachment' });
    expect(JSON.stringify(out)).not.toContain('p/a.jpg');
  });
  it('download: DB refusals evidence_not_available is 409 and never signs; the old storagePath shape gives 404 (no key)', async () => {
    const sign = jest.fn();
    const e = await mk(err('evidence_not_available', '22023', 400), sign).download('t', U, V).catch((x) => x);
    expect((e as HttpException).getStatus()).toBe(409);
    await expect(mk(jest.fn().mockResolvedValue({ storagePath: 'p', scanStatus: 'clean' }), sign).download('t', U, V)).rejects.toBeInstanceOf(NotFoundException);
    expect(sign).not.toHaveBeenCalled();
  });
  it('download second layer: if the DB return carries a scan field, only clean passes (no signing otherwise); absent field = DB decides', async () => {
    for (const k of ['scanState', 'scanStatus']) for (const st of ['pending', 'infected', 'not_scanned', 'quarantined', '']) {
      const sign = jest.fn();
      const e = await mk(jest.fn().mockResolvedValue({ storageKey: 'p', [k]: st }), sign).download('t', U, V).catch((x) => x);
      expect({ k, st, s: (e as HttpException).getStatus() }).toEqual({ k, st, s: 409 }); expect(sign).not.toHaveBeenCalled();
    }
    const sign = jest.fn().mockResolvedValue('u');
    expect((await mk(jest.fn().mockResolvedValue({ storageKey: 'p', scanState: 'clean' }), sign).download('t', U, V)).url).toBe('u');
  });
  it('download of an invisible row (other company/site) is 404 or 403, never a link', async () => {
    const sign = jest.fn();
    await expect(mk(err('evidence_not_found'), sign).download('t', U, V)).rejects.toBeInstanceOf(NotFoundException);
    await expect(mk(jest.fn().mockResolvedValue(null), sign).download('t', U, V)).rejects.toBeInstanceOf(NotFoundException);
    expect(sign).not.toHaveBeenCalled();
  });
  it('storage refusing the user token gives 403', async () => {
    const sign = jest.fn().mockRejectedValue(new Error('storage_sign_400'));
    await expect(mk(jest.fn().mockResolvedValue({ storageKey: 'p' }), sign).download('t', U, V)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('discard sends tenant and evidence id; not pending is 409, other uploader or unknown is 403 (one answer), 22023 type rules are not leaked', async () => {
    const rpc = jest.fn().mockResolvedValue(null);
    await expect(mk(rpc).discard('tokD', U, { tenantId: U })).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith('evidence_discard', { p_tenant_id: U, p_evidence_id: U }, 'tokD');
    const run = (m: string, code: string) => mk(jest.fn().mockRejectedValue(new PostgrestError(400, code, m))).discard('t', U, { tenantId: U }).catch((x) => x);
    expect(await run('evidence_not_pending', '22023')).toBeInstanceOf(ConflictException);
    expect(await run('insufficient_privilege', '42501')).toBeInstanceOf(ForbiddenException);
  });
  it('evidence_target_missing (DB 068, 22023) is 404 with its own code on intent; no DB text leaked', async () => {
    const intent = { tenantId: U, clientEvidenceId: U, linkedType: 'inspection', linkedId: U, fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 10 };
    const e = (await mk(jest.fn().mockRejectedValue(new PostgrestError(400, '22023', 'evidence_target_missing'))).createIntent('t', intent as never).catch((x) => x)) as HttpException;
    expect(e).toBeInstanceOf(NotFoundException);
    expect(e.getResponse()).toEqual({ code: 'evidence_target_missing' });
  });

  describe('limits and names in the Backend (mocked; the DB stays the authority)', () => {
    const MB = 1024 * 1024;
    it('HEIC is refused for every name and type; ext/mime mismatches, .exe, bare dots, empty mime are 422 with no DB call; plain jpeg goes through', async () => {
      const rpc = jest.fn().mockResolvedValue({ id: 'e1' });
      await mk(rpc).createIntent('t', { ...dto, fileName: 'IMG.JPG', mimeType: 'image/jpeg; x=y' });
      expect(rpc.mock.calls[0][1]).toMatchObject({ p_file_name: 'IMG.JPG', p_mime_type: 'image/jpeg' });
      const bad: Array<[string, string, string]> = [['IMG.HEIC', 'image/heic', 'unsupported_type'], ['IMG.HEIC', 'image/heif', 'unsupported_type'], ['a.heif', 'image/heif', 'unsupported_type'], ['a.jpg', 'image/heic', 'unsupported_type'], ['a.heic', 'image/jpeg', 'evidence_type_not_allowed'], ['a.heif', 'image/png', 'evidence_type_not_allowed'], ['a.pdf', 'image/jpeg', 'evidence_mime_mismatch'], ['a.exe', 'image/jpeg', 'evidence_type_not_allowed'], ['a.jpg', '', 'unsupported_type']];
      for (const [fileName, mimeType, code] of bad) {
        const r = jest.fn(); const e = await mk(r).createIntent('t', { ...dto, fileName, mimeType }).catch((x) => x);
        expect({ fileName, mimeType, s: (e as HttpException).getStatus(), c: (e as HttpException).getResponse() }).toEqual({ fileName, mimeType, s: 422, c: { code } }); expect(r).not.toHaveBeenCalled();
      }
    });
    describe('totals (api.evidence_usage is a draft RPC; flag off by default)', () => {
      afterEach(() => { evidenceFlags.usageRpc = false; });
      const pdf = { ...dto, fileName: 'a.pdf', mimeType: 'application/pdf', bytes: 25 * MB };
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- _a/_t document the (fn, args, token) rpc shape
      const rpcWith = (u: unknown) => jest.fn(async (fn: string, _a?: unknown, _t?: unknown) => (fn === 'evidence_usage' ? u : { id: 'e1' }));
      it('flag off: the usage RPC is never called', async () => {
        const rpc = rpcWith({ count: 99, bytes: 999 * MB }); await mk(rpc as unknown as jest.Mock).createIntent('t', pdf);
        expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_create_intent']);
      });
      it('flag on: 4 x 25 MB pass, the 5th is 422 evidence_inspection_bytes_exceeded before evidence_create_intent', async () => {
        evidenceFlags.usageRpc = true;
        const ok = rpcWith({ count: 3, bytes: 75 * MB }); await mk(ok as unknown as jest.Mock).createIntent('tok', pdf);
        expect(ok.mock.calls[0]).toEqual(['evidence_usage', { p_tenant_id: U, p_linked_type: 'inspection', p_linked_id: U, p_supersedes: null }, 'tok']);
        expect(ok.mock.calls.map((c) => c[0])).toEqual(['evidence_usage', 'evidence_create_intent']);
        const full = rpcWith({ count: 4, bytes: 100 * MB }); const e = await mk(full as unknown as jest.Mock).createIntent('t', pdf).catch((x) => x);
        expect(e).toBeInstanceOf(UnprocessableEntityException); expect((e as HttpException).getResponse()).toEqual({ code: 'evidence_inspection_bytes_exceeded' });
        expect(full.mock.calls.map((c) => c[0])).toEqual(['evidence_usage']);
      });
      it('flag on: the DB count limit gives 422 evidence_inspection_full (inspectionId in the answer is accepted and ignored)', async () => {
        evidenceFlags.usageRpc = true;
        const rpc = rpcWith({ inspectionId: V, count: 20, bytes: 0, maxFiles: 20, maxBytes: 100 * MB });
        const e = await mk(rpc as unknown as jest.Mock).createIntent('t', dto).catch((x) => x);
        expect((e as HttpException).getResponse()).toEqual({ code: 'evidence_inspection_full' });
      });
      it('flag on: the supersedes id is passed as the 4th argument so the DB can leave that row out', async () => {
        evidenceFlags.usageRpc = true;
        const rpc = rpcWith({ inspectionId: V, count: 1, bytes: 1, maxFiles: 20, maxBytes: 100 * MB });
        await mk(rpc as unknown as jest.Mock).createIntent('t', { ...dto, supersedes: V });
        expect(rpc.mock.calls[0]).toEqual(['evidence_usage', { p_tenant_id: U, p_linked_type: 'inspection', p_linked_id: U, p_supersedes: V }, 't']);
        expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_usage', 'evidence_create_intent']);
      });
      it('flag on: the exact DB answer for a target with no inspection (action, follow-up) is accepted: nulls mean no limit, the intent goes on to the DB', async () => {
        evidenceFlags.usageRpc = true;
        const rpc = rpcWith({ inspectionId: null, count: 0, bytes: 0, maxFiles: null, maxBytes: null });
        await mk(rpc as unknown as jest.Mock).createIntent('t', { ...dto, linkedType: 'action' as const });
        expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_usage', 'evidence_create_intent']);
      });
      it('flag on: null limits are NOT turned into the policy 20 / 100 MB: exact DB answer with 0 used, and one with 500 files and 900 MB already counted, both reach evidence_create_intent', async () => {
        evidenceFlags.usageRpc = true;
        for (const used of [{ count: 0, bytes: 0 }, { count: 500, bytes: 900 * MB }]) {
          const rpc = rpcWith({ inspectionId: null, ...used, maxFiles: null, maxBytes: null });
          await mk(rpc as unknown as jest.Mock).createIntent('t', { ...dto, linkedType: 'action' as const, fileName: 'a.pdf', mimeType: 'application/pdf', bytes: 25 * MB });
          expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_usage', 'evidence_create_intent']);
        }
        const capped = rpcWith({ inspectionId: V, count: 20, bytes: 0, maxFiles: 20, maxBytes: 100 * MB });
        const e = await mk(capped as unknown as jest.Mock).createIntent('t', dto).catch((x) => x);
        expect((e as HttpException).getResponse()).toEqual({ code: 'evidence_inspection_full' });
      });
      it('flag on: a malformed or failing usage answer fails closed (502 database_error) and never reaches evidence_create_intent', async () => {
        evidenceFlags.usageRpc = true;
        for (const bad of [null, {}, { count: '1', bytes: 1 }, { count: 1, bytes: -1 }, { count: 1, bytes: 1, maxFiles: 'x' }]) {
          const rpc = rpcWith(bad); const e = await mk(rpc as unknown as jest.Mock).createIntent('t', dto).catch((x) => x);
          expect(e).toBeInstanceOf(BadGatewayException); expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_usage']);
        }
        const e2 = await mk(err('function_missing', '42883', 404)).createIntent('t', dto).catch((x) => x);
        expect(e2).toBeInstanceOf(BadGatewayException);
      });
    });
  });

  describe('confirm content check (mocked only; flag off by default; header check, not a scan)', () => {
    afterEach(() => { evidenceFlags.contentCheck = false; });
    const pend = (fileName: string, status = 'pending') => ({ storageKey: 'tenant/x/k', fileName, mimeType: 'image/jpeg', sizeBytes: 5, status });
    const run = async (fn: (name: string) => unknown, readPrefix: jest.Mock) => {
      const rpc = jest.fn(async (name: string) => fn(name));
      const svc = new EvidenceService({ rpc } as unknown as PostgrestService, { readPrefix } as unknown as StorageService);
      const e = await svc.confirm('tok', V, { tenantId: U, sha256: 'a'.repeat(64) } as never).catch((x) => x);
      return { rpc, e };
    };
    const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
    it('flag off: no pending read, no storage read, confirm goes straight to the DB', async () => {
      const rp = jest.fn(); const { rpc } = await run(() => ({ ok: 1 }), rp);
      expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_confirm']); expect(rp).not.toHaveBeenCalled();
    });
    it('flag on, matching bytes: reads 4096 bytes with the user token, then confirms', async () => {
      evidenceFlags.contentCheck = true; const rp = jest.fn().mockResolvedValue(JPEG);
      const { rpc, e } = await run((n) => (n === 'evidence_get_pending' ? pend('a.jpg') : { ok: 1 }), rp);
      expect(e).toEqual({ ok: 1 }); expect(rp).toHaveBeenCalledWith('sentriq-hse-evidence', 'tenant/x/k', 4096, 'tok');
      expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_get_pending', 'evidence_confirm']);
    });
    it('flag on, renamed file: 422 evidence_content_mismatch, discard is called, confirm is NOT', async () => {
      evidenceFlags.contentCheck = true;
      const { rpc, e } = await run((n) => (n === 'evidence_get_pending' ? pend('a.png') : undefined), jest.fn().mockResolvedValue(JPEG));
      expect((e as HttpException).getStatus()).toBe(422); expect((e as HttpException).getResponse()).toEqual({ code: 'evidence_content_mismatch' });
      expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_get_pending', 'evidence_discard']);
    });
    it('flag on, row already confirmed (retry): goes straight to the DB confirm, no storage read, no discard, no 409', async () => {
      evidenceFlags.contentCheck = true; const rp = jest.fn();
      const { rpc, e } = await run((n) => (n === 'evidence_get_pending' ? pend('a.jpg', 'confirmed') : { ok: 1 }), rp);
      expect(e).toEqual({ ok: 1 }); expect(rp).not.toHaveBeenCalled(); expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_get_pending', 'evidence_confirm']);
    });
    it('flag on, empty object: 422 evidence_content_mismatch, discard called, confirm NOT called', async () => {
      evidenceFlags.contentCheck = true;
      const { rpc, e } = await run((n) => (n === 'evidence_get_pending' ? pend('a.jpg') : undefined), jest.fn().mockRejectedValue(new Error('storage_read_empty')));
      expect((e as HttpException).getStatus()).toBe(422); expect((e as HttpException).getResponse()).toEqual({ code: 'evidence_content_mismatch' });
      expect(rpc.mock.calls.map((c) => c[0])).toEqual(['evidence_get_pending', 'evidence_discard']);
    });
    it('flag on, fail closed: bad pending answer 502, not pending 409, object 404 409, other storage error 502; confirm never reached', async () => {
      evidenceFlags.contentCheck = true;
      for (const [pending, rp, status] of [[null, jest.fn(), 502], [{ fileName: 'a.jpg' }, jest.fn(), 502], [pend('a.jpg', 'rejected'), jest.fn(), 409],
        [pend('a.jpg'), jest.fn().mockRejectedValue(new Error('storage_read_404')), 409], [pend('a.jpg'), jest.fn().mockRejectedValue(new Error('storage_read_500')), 502]] as Array<[unknown, jest.Mock, number]>) {
        const { rpc, e } = await run((n) => (n === 'evidence_get_pending' ? pending : { ok: 1 }), rp);
        expect({ s: (e as HttpException).getStatus, st: (e as HttpException).getStatus?.() }.st).toBe(status);
        expect(rpc.mock.calls.map((c) => c[0])).not.toContain('evidence_confirm');
      }
    });
  });
});
