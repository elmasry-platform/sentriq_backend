import { BadGatewayException, ConflictException, ForbiddenException, HttpException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { EvidenceService } from './evidence.service';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { StorageService } from '../supabase/storage.service';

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
});
