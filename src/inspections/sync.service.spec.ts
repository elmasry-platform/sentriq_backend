import { Logger, PayloadTooLargeException, BadGatewayException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { InspectionSyncService, toDbOp } from './sync.service';
import { SyncOpDto } from './dto';
import { BusyException, DatabaseTimeoutException, PostgrestError, PostgrestService } from '../supabase/postgrest.service';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', T = '33333333-3333-4333-8333-333333333333';
const op = (id: string) => ({ clientOpId: id, type: 'submit' as const, inspectionId: T, payload: {} });
const svc = (rpc: jest.Mock, select: jest.Mock = jest.fn()) => new InspectionSyncService({ rpc, select } as unknown as PostgrestService);

describe('InspectionSyncService', () => {
  it('forwards the caller token and the whole batch to the DB RPC', async () => {
    const rpc = jest.fn().mockResolvedValue({ results: [{ clientOpId: A, status: 'applied' }] });
    await svc(rpc).sync('tokA', { tenantId: T, ops: [op(A)] });
    expect(rpc).toHaveBeenCalledWith('inspection_sync', { p_ops: [expect.objectContaining({ clientOpId: A, op: 'submit', tenantId: T, inspectionId: T })] }, 'tokA');
    expect(Object.keys(rpc.mock.calls[0][1])).toEqual(['p_ops']); // the DB function has ONE argument
  });
  it('returns one result per op in request order; retry returns duplicate', async () => {
    const rpc = jest.fn().mockResolvedValue({ results: [{ clientOpId: B, status: 'duplicate' }, { clientOpId: A, status: 'applied' }] });
    const out = await svc(rpc).sync('t', { tenantId: T, ops: [op(A), op(B)] });
    expect(out.results.map((r) => [r.clientOpId, r.status])).toEqual([[A, 'applied'], [B, 'duplicate']]);
  });
  it('never reports a missing op as applied', async () => {
    const out = await svc(jest.fn().mockResolvedValue({ results: [] })).sync('t', { tenantId: T, ops: [op(A)] });
    expect(out.results[0]).toMatchObject({ status: 'rejected', reason: 'server_no_result' });
  });
  it('keeps known rejection reasons and normalises unknown ones', async () => {
    const rpc = jest.fn().mockResolvedValue({ results: [
      { clientOpId: A, status: 'rejected', reason: 'payload_mismatch' },
      { clientOpId: B, status: 'rejected', reason: 'internal secret text' },
    ] });
    const out = await svc(rpc).sync('t', { tenantId: T, ops: [op(A), op(B)] });
    expect(out.results[0].reason).toBe('payload_mismatch');
    expect(out.results[1].reason).toBe('server_conflict');
  });
  it('maps RLS denial to 403 and other failures to generic 502', async () => {
    await expect(svc(jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'x'))).sync('t', { tenantId: T, ops: [op(A)] })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc(jest.fn().mockRejectedValue(new PostgrestError(500, 'XX', 'x'))).sync('t', { tenantId: T, ops: [op(A)] })).rejects.toBeInstanceOf(BadGatewayException);
  });
  it('a stale review error (P0409, inspection_review_stale) raised by the sync RPC is 409 inspection_revision_conflict, not 502', async () => {
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(400, 'P0409', 'inspection_review_stale'));
    const e = await svc(rpc).sync('t', { tenantId: T, ops: [op(A)] }).catch((x) => x);
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as ConflictException).getResponse()).toEqual({ code: 'inspection_revision_conflict' });
  });
  it('maps the public op to the flat DB op: type -> op, tenantId in every op, payload to the top level, reserved keys win, clientMeta dropped', () => {
    const o = toDbOp(T, { clientOpId: A, type: 'answers', inspectionId: B, payload: { answers: [{ questionId: 'q1', value: 'x' }], expectedRevision: 3, op: 'evil', tenantId: 'evil', clientOpId: 'evil' }, clientMeta: { a: 1 }, deviceNowAtSend: '2026-11-28T00:00:00Z' } as never);
    expect(o).toEqual({ answers: [{ questionId: 'q1', value: 'x' }], expectedRevision: 3, clientOpId: A, op: 'answers', tenantId: T, inspectionId: B, deviceNowAtSend: '2026-11-28T00:00:00Z' });
  });
  it('DB 062/072 reject: reason reply_required_when_unchanged (SY001 message becomes the reason) and its errors array pass through untouched', async () => {
    const rej = { clientOpId: A, inspectionId: B, status: 'rejected', reason: 'reply_required_when_unchanged', errors: [{ code: 'reply_required_when_unchanged' }] };
    const pg = { rpc: jest.fn().mockResolvedValue({ results: [rej] }) } as unknown as PostgrestService;
    const out = await new InspectionSyncService(pg).sync('tok', { tenantId: T, ops: [{ clientOpId: A, op: 'submit', inspectionId: B, payload: { expectedRevision: 3, reply: 'short' } }] } as never);
    expect(out.results[0]).toEqual(rej);
  });
  it('a DB result WITHOUT clientOpId (malformed uuid in the DB) is matched by position when counts agree; otherwise server_no_result, never applied', async () => {
    const C = '77777777-7777-4777-8777-777777777777';
    const ops = [{ clientOpId: A, op: 'start', inspectionId: B, payload: {} }, { clientOpId: C, op: 'start', inspectionId: B, payload: {} }];
    const run = async (rows: unknown[]) => new InspectionSyncService({ rpc: jest.fn().mockResolvedValue({ results: rows }) } as unknown as PostgrestService).sync('tok', { tenantId: T, ops } as never);
    const same = await run([{ clientOpId: A, status: 'applied' }, { status: 'rejected', reason: 'validation_failed', errors: [{ code: 'op_malformed' }] }]);
    expect(same.results).toEqual([{ clientOpId: A, status: 'applied' }, { clientOpId: C, status: 'rejected', reason: 'validation_failed', errors: [{ code: 'op_malformed' }], blocking: true }]);
    const fewer = await run([{ status: 'applied' }]);
    expect(fewer.results).toEqual([{ clientOpId: A, status: 'rejected', reason: 'server_no_result' }, { clientOpId: C, status: 'rejected', reason: 'server_no_result' }]);
  });
  it('two ops with the same clientOpId in one batch (also differing only in letter case) are 400 duplicate_client_op_id and the DB is not called', async () => {
    const rpc = jest.fn();
    const svc = new InspectionSyncService({ rpc } as unknown as PostgrestService);
    const mk = (id: string) => ({ clientOpId: id, op: 'start', inspectionId: B, payload: {} });
    for (const ops of [[mk(A), mk(A)], [mk('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), mk('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA')]]) {
      await expect(svc.sync('tok', { tenantId: T, ops } as never)).rejects.toMatchObject({ response: { code: 'duplicate_client_op_id' } });
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it('upper-case clientOpId from the client, lower-case id from the DB: matched, applied, and returned with the client spelling', async () => {
    const up = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const svc = new InspectionSyncService({ rpc: jest.fn().mockResolvedValue({ results: [{ clientOpId: up.toLowerCase(), status: 'applied', revision: 2 }] }) } as unknown as PostgrestService);
    const out = await svc.sync('tok', { tenantId: T, ops: [{ clientOpId: up, op: 'start', inspectionId: B, payload: {} }] } as never);
    expect(out.results).toEqual([{ clientOpId: up, status: 'applied', revision: 2 }]);
  });
  it('start with a bad uuid in payload.siteId or payload.templateId is 400 invalid_uuid with field and clientOpId; a good one and other ops are not affected', () => {
    const S = '66666666-6666-4666-8666-666666666666';
    for (const [f, v] of [['siteId', 'nope'], ['templateId', 5], ['siteId', `{${S}}`], ['templateId', S.replace(/-/g, '')]] as const) {
      expect(() => toDbOp(T, { clientOpId: A, op: 'start', inspectionId: B, payload: { [f]: v } } as never)).toThrow(expect.objectContaining({ response: { code: 'invalid_uuid', field: f, clientOpId: A } }));
    }
    expect(toDbOp(T, { clientOpId: A, op: 'start', inspectionId: B, payload: { siteId: S, templateId: S } } as never).siteId).toBe(S);
    expect(() => toDbOp(T, { clientOpId: A, op: 'answers', inspectionId: B, payload: { siteId: 'nope' } } as never)).not.toThrow();
  });
  describe('Title Guard after flatten (one rule for top-level and payload.title)', () => {
    const S = '66666666-6666-4666-8666-666666666666';
    const start = (o: Record<string, unknown>) => toDbOp(T, { clientOpId: A, op: 'start', inspectionId: B, siteId: S, templateId: S, ...o } as never);
    const bad = (o: Record<string, unknown>) => expect(() => start(o)).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', clientOpId: A } }));
    it('accepts absent, null, EN/AR at 300, and sends the normalized title (edge whitespace trimmed)', () => {
      expect(start({}).title).toBeUndefined();
      expect(start({ title: null }).title).toBeNull();
      expect(start({ title: 'a'.repeat(300) }).title).toBe('a'.repeat(300));
      expect(start({ title: 'ش'.repeat(300) }).title).toBe('ش'.repeat(300));
      expect(start({ title: 'a'.repeat(300) + '  ' }).title).toBe('a'.repeat(300));
      expect(start({ payload: { title: 'a'.repeat(300) + '  ' } }).title).toBe('a'.repeat(300));
      expect(start({ title: '  Draft  ' }).title).toBe('Draft');
      expect(start({ payload: { title: 'Draft' } }).title).toBe('Draft');
    });
    it('absent and null keep the template-title fallback (nothing sent for title, or null)', () => {
      expect('title' in start({})).toBe(false);
      expect(start({ title: null }).title).toBeNull();
      expect(start({ payload: { title: null } }).title).toBeNull();
    });
    it('refuses a title with no visible character at either location, per code point of the invisible set, with reason blank', () => {
      const blank = (o: Record<string, unknown>) => expect(() => start(o)).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', reason: 'blank', clientOpId: A } }));
      // One test per code point: every Zs, the Zl/Zp separators, and named Cf format characters (zero-width space
      // U+200B, ZWNJ, ZWJ, word joiner U+2060, BOM U+FEFF, soft hyphen, bidi controls). Alone, none of them is a
      // visible character; the implementation tests the whole Unicode classes Cf, Zs/Zl/Zp and Cc.
      const zs = [' ', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a', '\u202f', '\u205f', '\u3000'];
      const zlZp = ['\u2028', '\u2029'];
      const cf = ['\u00ad', '\u061c', '\u180e', '\u200b', '\u200c', '\u200d', '\u200e', '\u200f', '\u202a', '\u202e', '\u2060', '\u2061', '\u2062', '\u2063', '\u2064', '\u2066', '\u2069', '\u206a', '\u206f', '\ufeff', '\u{e0020}', '\u{e007f}'];
      for (const cp of [...zs, ...zlZp, ...cf]) {
        blank({ title: cp });
        blank({ title: cp + cp });
        blank({ payload: { title: cp } });
      }
      for (const v of ['', ' ', '   ', '\t', ' \n ', ' \u200b \u00a0 ']) { blank({ title: v }); blank({ payload: { title: v } }); }
    });
    it('bidi marks, ZWJ/ZWNJ and other format characters are kept, never stripped: valid Arabic with a leading RLM is stored intact', () => {
      expect(start({ title: '\u200fمشروع' }).title).toBe('\u200fمشروع'); // RLM kept: bidi marks are never stripped
      expect(start({ title: 'مشروع\u200f' }).title).toBe('مشروع\u200f');
      expect(start({ title: '\u200bx\u200b' }).title).toBe('\u200bx\u200b'); // zero-width spaces kept too: nothing invisible is stripped
      expect(start({ title: 'a\u200db' }).title).toBe('a\u200db'); // interior ZWJ kept
      expect(start({ title: 'ab\u200ccd' }).title).toBe('ab\u200ccd'); // interior ZWNJ kept
      expect(start({ title: ' x ' }).title).toBe('x');
      // payload parity: the same kept characters at the payload location
      expect(start({ payload: { title: '\u200fمشروع' } }).title).toBe('\u200fمشروع');
      expect(start({ payload: { title: '\u200bx\u200b' } }).title).toBe('\u200bx\u200b');
      expect(start({ payload: { title: 'a\u200db' } }).title).toBe('a\u200db');
    });
    it('a lone combining mark or blank-glyph filler counts as visible and is accepted (known residual, listed for the owner report)', () => {
      // class M (combining marks): U+034F, U+17B4, U+17B5, variation selectors U+FE00-U+FE0F
      for (const v of ['\u034f', '\u17b4', '\u17b5', '\ufe00', '\ufe0f']) {
        expect(start({ title: v }).title).toBe(v);
        expect(start({ payload: { title: v } }).title).toBe(v);
      }
      // class Lo blank-glyph fillers: Hangul fillers U+115F/U+1160/U+3164/U+FFA0; class So: Braille blank U+2800
      for (const v of ['\u115f', '\u1160', '\u3164', '\uffa0', '\u2800']) {
        expect(start({ title: v }).title).toBe(v);
        expect(start({ payload: { title: v } }).title).toBe(v);
      }
    });
    it('a non-string title at the top level is refused with the same 400 title_invalid as the payload side, on any op kind', () => {
      for (const v of [5, true, { en: 'x' }, ['x']]) {
        bad({ title: v });
        bad({ payload: { title: v } });
      }
      expect(() => toDbOp(T, { clientOpId: A, op: 'submit', inspectionId: B, title: 5, payload: {} } as never)).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', clientOpId: A } }));
      // A non-string inside a NON-start op's payload is refused the same way (before, that stray key was dropped by the per-op key filter with no error); a string title there is still dropped untouched.
      expect(() => toDbOp(T, { clientOpId: A, op: 'answers', inspectionId: B, payload: { expectedRevision: 1, answers: [], title: 1 } } as never)).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', clientOpId: A } }));
      const ans = toDbOp(T, { clientOpId: A, op: 'answers', inspectionId: B, payload: { expectedRevision: 1, answers: [], title: 'stray' } } as never);
      expect('title' in ans).toBe(false);
    });
    it('length is code points (PostgreSQL char_length), not UTF-16 units: 300 emoji pass, 301 are refused', () => {
      expect(start({ title: '😀'.repeat(151) }).title).toBe('😀'.repeat(151));
      expect(start({ payload: { title: '😀'.repeat(151) } }).title).toBe('😀'.repeat(151));
      expect(start({ title: '😀'.repeat(300) }).title).toBe('😀'.repeat(300));
      bad({ title: '😀'.repeat(301) });
      bad({ payload: { title: '😀'.repeat(301) } });
      expect(start({ title: 'a'.repeat(299) + '😀' }).title).toBe('a'.repeat(299) + '😀'); // 300 code points, 301 UTF-16 units
    });
    it('refuses over 300 after normalization (EN and AR), a kept format character counts, and object/array/boolean/number, at either location', () => {
      bad({ title: 'a'.repeat(301) });
      bad({ title: 'ش'.repeat(301) });
      bad({ title: '  ' + 'a'.repeat(301) });
      bad({ title: 'a'.repeat(300) + '\u200b' }); // 301 code points: the zero-width space is kept and counted
      bad({ payload: { title: 'a'.repeat(300) + '\u200b' } });
      bad({ title: 'ش'.repeat(300) + '\u200f' }); // 301 code points: the trailing RLM is kept and counted
      bad({ payload: { title: 'ش'.repeat(300) + '\u200f' } });
      bad({ payload: { title: 'a'.repeat(301) } });
      bad({ payload: { title: 'ش'.repeat(301) } });
      bad({ payload: { title: 1 } });
      bad({ payload: { title: true } });
      bad({ payload: { title: { en: 'x' } } });
      bad({ payload: { title: ['x'] } });
      bad({ payload: { title: 'a'.repeat(300) + ' x' } });
    });
    it('both locations carrying a value must agree after normalization; a conflict is refused with reason mismatch', () => {
      expect(start({ title: 'ok', payload: { title: 'ok' } }).title).toBe('ok');
      expect(start({ title: '  ok  ', payload: { title: 'ok' } }).title).toBe('ok'); // equal after normalization
      expect(start({ title: '\u200fمشروع', payload: { title: '\u200fمشروع' } }).title).toBe('\u200fمشروع');
      const mismatch = (o: Record<string, unknown>) => expect(() => start(o)).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', reason: 'mismatch', clientOpId: A } }));
      mismatch({ title: 'ok', payload: { title: 'different' } });
      mismatch({ title: 'ok', payload: { title: '   ' } }); // one side normalizes to nothing: still a conflict
      mismatch({ title: '   ', payload: { title: 'ok' } }); // 400 either way; the reason is mismatch, not blank (documented)
      mismatch({ title: 'ok', payload: { title: 'a'.repeat(301) } });
      bad({ title: 5, payload: { title: 'ok' } }); // a non-string among the two is refused before the comparison
      bad({ title: 'a'.repeat(301), payload: { title: 'a'.repeat(301) } }); // equal but over 300: the shared rule still refuses
    });
    it('an explicit null at one location with a value at the other is refused (reason mismatch); null alone or at both keeps the fallback', () => {
      const mismatch = (o: Record<string, unknown>) => expect(() => start(o)).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', reason: 'mismatch', clientOpId: A } }));
      mismatch({ title: null, payload: { title: 'from-payload' } });
      mismatch({ title: 'ok', payload: { title: null } });
      expect(start({ title: null, payload: { title: null } }).title).toBeNull();
      bad({ payload: { title: 'a'.repeat(301) } }); // top-level absent: payload.title is the effective title and is validated
    });
  });
  describe('payload allow-list per op type', () => {
    const F = '55555555-5555-4555-8555-555555555555';
    const S = '66666666-6666-4666-8666-666666666666';
    const base = { clientOpId: A, inspectionId: B };
    it('start keeps siteId, templateId, title (top or payload) and drops everything else, including expectedRevision', () => {
      const o = toDbOp(T, { ...base, op: 'start', payload: { siteId: S, templateId: F, title: 't', expectedRevision: 3, stray: 1 }, stray2: 2 } as never);
      expect(o).toEqual({ siteId: S, templateId: F, title: 't', clientOpId: A, op: 'start', tenantId: T, inspectionId: B });
    });
    it('answers: an array-of-strings value (evidence ids for a photo/file question) passes unchanged, in order, and the question id stays; nothing is validated by the Backend', () => {
      const ids = ['e6000000-0000-4000-8000-000000000001', 'e6000000-0000-4000-8000-000000000002'];
      const o = toDbOp(T, { ...base, op: 'answers', payload: { expectedRevision: 2, answers: [{ questionId: 'photo1', value: ids, evil: 1 }, { questionId: 'photo2', value: [] }] } } as never) as { answers: Array<{ questionId: string; value: unknown }> };
      expect(o.answers).toEqual([{ questionId: 'photo1', value: ids }, { questionId: 'photo2', value: [] }]);
    });
    it('answers keeps expectedRevision and answers; items keep only questionId and value', () => {
      const o = toDbOp(T, { ...base, op: 'answers', payload: { expectedRevision: 2, answers: [{ questionId: 'q1', value: 5, evil: 1, score: 9 }], siteId: S, stray: 1 } } as never);
      expect(o).toEqual({ expectedRevision: 2, answers: [{ questionId: 'q1', value: 5 }], clientOpId: A, op: 'answers', tenantId: T, inspectionId: B });
    });
    it('findings keeps its four keys; finding items keep only id, title, questionId, description, priority, photoRefs', () => {
      const o = toDbOp(T, { ...base, op: 'findings', expectedRevision: 1, findings: [{ id: F, title: 't', priority: 'low', evil: 1, status: 'x' }], removeFindingIds: [F], confirmHiddenQuestionIds: ['q'], stray: 1 } as never);
      expect(o).toEqual({ expectedRevision: 1, findings: [{ id: F, title: 't', priority: 'low' }], removeFindingIds: [F], confirmHiddenQuestionIds: ['q'], clientOpId: A, op: 'findings', tenantId: T, inspectionId: B });
    });
    it('submit keeps expectedRevision and confirmHiddenQuestionIds only; a non-array is passed on unchanged for the DB to refuse', () => {
      const o = toDbOp(T, { ...base, op: 'submit', payload: { expectedRevision: 4, confirmHiddenQuestionIds: 'bad', answers: [], title: 'x' } } as never);
      expect(o).toEqual({ expectedRevision: 4, confirmHiddenQuestionIds: 'bad', clientOpId: A, op: 'submit', tenantId: T, inspectionId: B });
    });
    it('submit keeps payload.reply (the written reply on an unchanged resubmit, DB 062); a non-string or over-long reply is 400 reply_invalid (whole batch, clientOpId in the body)', () => {
      expect(toDbOp(T, { ...base, op: 'submit', payload: { expectedRevision: 4, reply: 'Nothing changed, see the earlier note.', stray: 1 } } as never))
        .toEqual({ expectedRevision: 4, reply: 'Nothing changed, see the earlier note.', clientOpId: A, op: 'submit', tenantId: T, inspectionId: B });
      for (const bad of [5, true, null, {}, ['x'], 'x'.repeat(2001)]) {
        expect(() => toDbOp(T, { ...base, op: 'submit', payload: { expectedRevision: 4, reply: bad } } as never)).toThrow(BadRequestException);
      }
      expect(toDbOp(T, { ...base, op: 'submit', payload: { reply: 'x'.repeat(2000) } } as never).reply).toHaveLength(2000);
      expect(toDbOp(T, { ...base, op: 'submit', payload: { reply: '' } } as never).reply).toBe('');
      expect(() => toDbOp(T, { ...base, op: 'answers', payload: { reply: 5 } } as never)).not.toThrow();
    });
    it('attach_evidence sends only the envelope; unknown op sends only the envelope', () => {
      expect(toDbOp(T, { ...base, op: 'attach_evidence', payload: { evidenceId: F } } as never)).toEqual({ clientOpId: A, op: 'attach_evidence', tenantId: T, inspectionId: B });
    });
    it('retry stability: stray keys changed between two sends give an identical DB op', () => {
      const one = toDbOp(T, { ...base, op: 'answers', payload: { expectedRevision: 2, answers: [{ questionId: 'q1', value: 5, ts: 1 }], note: 'a' }, clientMeta: { n: 1 } } as never);
      const two = toDbOp(T, { ...base, op: 'answers', payload: { answers: [{ value: 5, questionId: 'q1', ts: 2, extra: 'b' }], note: 'zzz', expectedRevision: 2 }, clientMeta: { n: 2 } } as never);
      expect(JSON.stringify(two)).toBe(JSON.stringify(one));
    });
    it('deviceNowAtSend stays in the envelope only when given', () => {
      expect(toDbOp(T, { ...base, op: 'start', deviceNowAtSend: '2026-11-28T00:00:00Z' } as never).deviceNowAtSend).toBe('2026-11-28T00:00:00Z');
      expect('deviceNowAtSend' in toDbOp(T, { ...base, op: 'start' } as never)).toBe(false);
    });
  });
  it('findings op (DB 067 shape) is sent flat with the batch tenantId', () => {
    const F = '55555555-5555-4555-8555-555555555555';
    const o = toDbOp(T, { clientOpId: A, op: 'findings', inspectionId: B, expectedRevision: 4, findings: [{ id: F, title: 't', priority: 'high' }], removeFindingIds: [], confirmHiddenQuestionIds: ['q2'] } as never);
    expect(o).toEqual({ clientOpId: A, op: 'findings', tenantId: T, inspectionId: B, expectedRevision: 4, findings: [{ id: F, title: 't', priority: 'high' }], removeFindingIds: [], confirmHiddenQuestionIds: ['q2'] });
  });
  // Pending product confirmation: every rejected/validation_failed op is blocking (kept, shown, never retried in a loop). DB 074 draft: an op on a cancelled draft has errors[0] {op_failed, 23514}.
  it('every rejected validation_failed result is marked blocking: true; other results are untouched', async () => {
    const T = '33333333-3333-4333-8333-333333333333';
    const C = '77777777-7777-4777-8777-777777777777';
    const cancelled = { clientOpId: A, status: 'rejected', reason: 'validation_failed', errors: [{ code: 'op_failed', detail: '23514' }], inspectionId: 'e4000000-0000-0000-0000-000000000001' };
    const normal = { clientOpId: B, status: 'rejected', reason: 'validation_failed', errors: [{ code: 'finding_on_hidden_question', question_id: 'q2' }] };
    const other = { clientOpId: C, status: 'rejected', reason: 'revision_conflict' };
    const ok = { clientOpId: '88888888-8888-4888-8888-888888888888', status: 'applied', revision: 2 };
    const out = await svc(jest.fn().mockResolvedValue({ results: [cancelled, normal, other, ok] })).sync('t', { tenantId: T, ops: [{ ...op(A), type: 'findings' }, { ...op(B), type: 'findings' }, { ...op(C), type: 'findings' }, { ...op(ok.clientOpId), type: 'answers' }] } as never);
    expect(out.results).toEqual([{ ...cancelled, blocking: true }, { ...normal, blocking: true }, other, ok]);
  });
  it('a queued save for a cancelled draft: the same op sent again gets the same blocking answer each time (no flip to applied or duplicate, no dropped result)', async () => {
    const T = '33333333-3333-4333-8333-333333333333';
    const cancelled = { clientOpId: A, status: 'rejected', reason: 'validation_failed', errors: [{ code: 'op_failed', detail: '23514' }] };
    const rpc = jest.fn().mockResolvedValue({ results: [cancelled] });
    const s = svc(rpc);
    for (let i = 0; i < 3; i++) expect((await s.sync('t', { tenantId: T, ops: [{ ...op(A), type: 'answers' }] } as never)).results).toEqual([{ ...cancelled, blocking: true }]);
    expect(rpc).toHaveBeenCalledTimes(3);   // the Backend does not retry by itself: one DB call per client call
  });
  // Real samples from DE's local tests (API_CONTRACT_060_067: hse_sync_findings_067.test.sql FN21 and FN24; local PG16, not TEST).
  it('real DB samples: applied findings result and rejected finding_on_hidden_question pass through; every DB reject reason is kept', async () => {
    const TEN = '33333333-3333-4333-8333-333333333333';
    const ok = { status: 'applied', revision: 3, clientOpId: 'e5000000-0000-0000-0000-000000000126', findingIds: ['e6000000-0000-0000-0000-000000000009'], inspectionId: 'e4000000-0000-0000-0000-000000000052', removedFindingIds: [] };
    const bad = { status: 'rejected', reason: 'validation_failed', errors: [{ code: 'finding_on_hidden_question', detail: 'e6000000-0000-0000-0000-000000000010', question_id: 'q2' }], clientOpId: 'e5000000-0000-0000-0000-000000000131', inspectionId: 'e4000000-0000-0000-0000-000000000054' };
    const mk2 = (r: unknown[]) => svc(jest.fn().mockResolvedValue({ results: r }));
    const out = await mk2([ok, bad]).sync('t', { tenantId: TEN, ops: [{ ...op(ok.clientOpId), type: 'findings' }, { ...op(bad.clientOpId), type: 'findings' }] } as never);
    expect(out.results[0]).toEqual(ok);
    expect(out.results[1]).toEqual({ ...bad, blocking: true });
    for (const r of ['site_access_lost', 'assignment_revoked', 'inspection_already_submitted', 'payload_mismatch', 'revision_conflict', 'inspection_returned', 'not_permitted', 'previous_op_rejected', 'op_not_supported', 'op_malformed', 'no_independent_reviewer', 'evidence_ref_invalid', 'evidence_ref_duplicate', 'resubmit_no_real_change']) {
      const o = await mk2([{ clientOpId: A, status: 'rejected', reason: r }]).sync('t', { tenantId: TEN, ops: [op(A)] } as never);
      expect(o.results[0].reason).toBe(r);
    }
  });
  it('DB 075 draft: submit rejected with reason no_independent_reviewer passes through as is, no blocking flag, no rewrite (DE test D3/F4)', async () => {
    const r = { clientOpId: A, status: 'rejected', reason: 'no_independent_reviewer' };
    const o = await svc(jest.fn().mockResolvedValue({ results: [r] })).sync('t', { tenantId: T, ops: [{ ...op(A), type: 'submit' }] } as never);
    expect(o.results).toEqual([r]);
  });
  it('DB 076 sync results pass through untouched, errors[] included: snake_case question_id and detail exactly as the DB wrote them (v3 and v4 shapes)', async () => {
    const E1 = '11111111-aaaa-4aaa-8aaa-111111111111';
    const rs = [
      { clientOpId: A, status: 'rejected', reason: 'resubmit_no_real_change', errors: [{ code: 'resubmit_no_real_change', detail: 'q1,q3' }] },
      { clientOpId: A, status: 'rejected', reason: 'evidence_ref_invalid', errors: [{ code: 'evidence_ref_invalid', question_id: 'photo1' }] },
      { clientOpId: A, status: 'rejected', reason: 'evidence_ref_duplicate', errors: [{ code: 'evidence_ref_duplicate', question_id: 'photo2', detail: E1 }] },
    ];
    for (const r of rs) { const o = await svc(jest.fn().mockResolvedValue({ results: [r] })).sync('t', { tenantId: T, ops: [{ ...op(A), type: 'submit' }] } as never); expect(o.results).toEqual([r]); }
  });
  it('an op tenantId different from the batch tenantId is refused with 400 tenant_mismatch; equal is fine', () => {
    const other = '99999999-9999-4999-8999-999999999999';
    expect(() => toDbOp(T, { clientOpId: A, op: 'start', inspectionId: B, tenantId: other } as never)).toThrow(BadRequestException);
    expect(toDbOp(T, { clientOpId: A, op: 'start', inspectionId: B, tenantId: T } as never).tenantId).toBe(T);
  });

  describe('DB error mapping on the sync route', () => {
    const fail = (e: unknown) => svc(jest.fn().mockRejectedValue(e)).sync('t', { tenantId: T, ops: [op(A)] });
    it('P0409 (any message) is 409 inspection_revision_conflict and is never retried', async () => {
      const rpc = jest.fn().mockRejectedValue(new PostgrestError(409, 'P0409', 'inspection_revision_conflict'));
      await expect(svc(rpc).sync('t', { tenantId: T, ops: [op(A)] })).rejects.toMatchObject({ response: { code: 'inspection_revision_conflict' }, status: 409 });
      expect(rpc).toHaveBeenCalledTimes(1);
    });
    it('55P03 (lock timeout) is 503 busy_retry (BusyException)', async () => {
      await expect(fail(new PostgrestError(503, '55P03', 'canceling statement due to lock timeout'))).rejects.toBeInstanceOf(BusyException);
    });
    it('22023 with the exact message payload_too_large is 413 payload_too_large; ops_not_an_array and too_many_ops stay 502 (our bugs, logged)', async () => {
      const big = await fail(new PostgrestError(400, '22023', 'payload_too_large')).catch((x) => x);
      expect(big).toBeInstanceOf(PayloadTooLargeException);
      expect(big.getResponse()).toMatchObject({ code: 'payload_too_large' });
      for (const m of ['ops_not_an_array', 'too_many_ops']) expect(await fail(new PostgrestError(400, '22023', m)).catch((x) => x)).toBeInstanceOf(BadGatewayException);
    });
    it('a request whose p_ops text is over 900 KB gets 413 BEFORE any rpc call; just under goes through', async () => {
      const rpc = jest.fn().mockResolvedValue({ results: [] });
      const withAnswers = (n: number) => ({ clientOpId: A, type: 'answers' as const, inspectionId: T, answers: [{ questionId: 'q', value: 'x'.repeat(n) }] });
      await expect(svc(rpc).sync('t', { tenantId: T, ops: [withAnswers(950_000)] })).rejects.toBeInstanceOf(PayloadTooLargeException);
      expect(rpc).not.toHaveBeenCalled();
      await svc(rpc).sync('t', { tenantId: T, ops: [withAnswers(800_000)] });
      expect(rpc).toHaveBeenCalledTimes(1);
    });
    it('22023 (DB rule error) is NOT turned into a conflict or busy: today it is a generic 502 database_error with no DB text leaked', async () => {
      const logged: string[] = [];
      const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation((m: unknown) => { logged.push(String(m)); });
      const e = await fail(new PostgrestError(400, '22023', 'secret internal detail')).catch((x) => x);
      spy.mockRestore();
      expect(e).toBeInstanceOf(BadGatewayException);
      expect(JSON.stringify(e.getResponse())).not.toContain('secret');
      expect(logged.join(' ')).toContain('code=22023');
      expect(logged.join(' ')).not.toContain('secret');
    });
  });
  it('an op built like the ValidationPipe builds it (declared optional fields present as undefined) keeps payload.expectedRevision', () => {
    const dto = Object.assign(new SyncOpDto(), { clientOpId: A, type: 'answers', inspectionId: B, payload: { expectedRevision: 3, answers: [] } });
    for (const k of ['templateId', 'siteId', 'title', 'answers', 'expectedRevision', 'tenantId', 'clientMeta', 'deviceNowAtSend']) (dto as unknown as Record<string, unknown>)[k] = (dto as unknown as Record<string, unknown>)[k];
    const o = toDbOp(T, dto);
    expect(o).toMatchObject({ expectedRevision: 3, op: 'answers', tenantId: T });
  });
  it('a start, answers, findings, submit chain keeps each expectedRevision as sent (start has none); a DB revision_conflict result is a per-op rejection that passes through', async () => {
    const EVIDENCE_1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const ids = [A, B, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'];
    const ops = [
      { clientOpId: ids[0], op: 'start' as const, inspectionId: T, templateId: B, siteId: B, title: 't' },
      { clientOpId: ids[1], op: 'answers' as const, inspectionId: T, expectedRevision: 1, answers: [] },
      { clientOpId: ids[2], op: 'findings' as const, inspectionId: T, expectedRevision: 2, findings: [{ id: A, title: 'x', priority: 'high' as const, photoRefs: [EVIDENCE_1] }] },
      { clientOpId: ids[3], op: 'submit' as const, inspectionId: T, expectedRevision: 3 },
    ];
    const select = jest.fn(async () => [
      { id: EVIDENCE_1, workspaceId: T, status: 'confirmed', linkedRecordType: 'inspection', linkedRecordId: T },
    ]);
    const rpc: jest.Mock = jest.fn(async () => ({
      results: [
        { clientOpId: ids[0], status: 'applied', revision: 1 },
        { clientOpId: ids[1], status: 'applied', revision: 2 },
        { clientOpId: ids[2], status: 'rejected', reason: 'revision_conflict' },
        { clientOpId: ids[3], status: 'rejected', reason: 'previous_op_rejected' },
      ],
    }));
    const out = await svc(rpc, select).sync('t', { tenantId: T, ops });
    const syncCall = rpc.mock.calls.find((c) => c[0] === 'inspection_sync');
    expect(syncCall).toBeDefined();
    expect(select).toHaveBeenCalledTimes(1);
    const sent = ((syncCall as unknown[])[1] as { p_ops: Array<Record<string, unknown>> }).p_ops;
    expect(sent.map((o) => [o.op, o.expectedRevision])).toEqual([['start', undefined], ['answers', 1], ['findings', 2], ['submit', 3]]);
    expect(sent[2].findings).toEqual([expect.objectContaining({ priority: 'high', photoRefs: [EVIDENCE_1] })]);
    expect(out.results.map((r) => r.reason)).toEqual([undefined, undefined, 'revision_conflict', 'previous_op_rejected']);
  });

  describe('BE-04 Option A: finding photoRefs UUID validation and batched v_evidence ownership verification', () => {
    const EV_1 = 'e1000000-0000-4000-8000-000000000001';
    const EV_2 = 'e2000000-0000-4000-8000-000000000002';
    const FINDING_1 = 'f1000000-0000-4000-8000-000000000001';
    const INSP_1 = 'a1000000-0000-4000-8000-000000000001';

    it('rejects non-UUID photoRefs in toDbOp with 400 invalid_evidence_ref before any DB call', () => {
      for (const badRefs of [['a.jpg'], ['not-a-uuid'], [EV_1, 'photo.png'], 'not-an-array']) {
        expect(() =>
          toDbOp(T, {
            clientOpId: A,
            op: 'findings',
            inspectionId: INSP_1,
            expectedRevision: 1,
            findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: badRefs as never }],
          } as never),
        ).toThrow(expect.objectContaining({ response: { code: 'invalid_evidence_ref', field: 'photoRefs', clientOpId: A } }));
      }
    });

    it('rejects duplicate evidence UUIDs within a single finding with 422 evidence_ref_duplicate before any DB call', () => {
      expect(() =>
        toDbOp(T, {
          clientOpId: A,
          op: 'findings',
          inspectionId: INSP_1,
          expectedRevision: 1,
          findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1, EV_1.toUpperCase()] }],
        } as never),
      ).toThrow(
        expect.objectContaining({
          status: 422,
          response: {
            code: 'evidence_ref_duplicate',
            clientOpId: A,
            findingId: FINDING_1,
            evidenceId: EV_1.toUpperCase(),
          },
        }),
      );
    });

    it('verifies valid pending and confirmed evidence UUIDs in ONE batched v_evidence select before calling api.inspection_sync', async () => {
      const select = jest.fn().mockResolvedValue([
        { id: EV_1, workspaceId: T, status: 'pending', linkedRecordType: 'finding', linkedRecordId: FINDING_1 },
        { id: EV_2, workspaceId: T, status: 'confirmed', linkedRecordType: 'inspection', linkedRecordId: INSP_1 },
      ]);
      const rpc = jest.fn().mockResolvedValue({ results: [{ clientOpId: A, status: 'applied', revision: 2 }] });
      const res = await svc(rpc, select).sync('caller-tok', {
        tenantId: T,
        ops: [
          {
            clientOpId: A,
            op: 'findings',
            inspectionId: INSP_1,
            expectedRevision: 1,
            findings: [{ id: FINDING_1, title: 'Valve leak', priority: 'high', photoRefs: [EV_1, EV_2] }],
          },
        ],
      });
      expect(res.results).toEqual([{ clientOpId: A, status: 'applied', revision: 2 }]);
      expect(select).toHaveBeenCalledTimes(1);
      expect(select).toHaveBeenCalledWith(
        'v_evidence',
        {
          workspaceId: `eq.${T}`,
          id: `in.(${EV_1},${EV_2})`,
          select: 'id,workspaceId,status,linkedRecordType,linkedRecordId',
        },
        'caller-tok',
      );
      expect(rpc).toHaveBeenCalledWith('inspection_sync', expect.any(Object), 'caller-tok');
    });

    it('rejects missing/RLS-invisible or cross-tenant evidence with 422 evidence_ref_invalid without calling inspection_sync', async () => {
      const missingSelect = jest.fn().mockResolvedValue([]);
      const missingRpc = jest.fn();
      await expect(
        svc(missingRpc, missingSelect).sync('caller-tok', {
          tenantId: T,
          ops: [
            {
              clientOpId: A,
              op: 'findings',
              inspectionId: INSP_1,
              expectedRevision: 1,
              findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1] }],
            },
          ],
        }),
      ).rejects.toMatchObject({
        status: 422,
        response: { code: 'evidence_ref_invalid', clientOpId: A, findingId: FINDING_1, evidenceId: EV_1 },
      });
      expect(missingSelect).toHaveBeenCalledTimes(1);
      expect(missingRpc).not.toHaveBeenCalled();

      const crossTenantSelect = jest.fn().mockResolvedValue([
        {
          id: EV_1,
          workspaceId: '99999999-9999-4999-8999-999999999999',
          status: 'confirmed',
          linkedRecordType: 'finding',
          linkedRecordId: FINDING_1,
        },
      ]);
      await expect(
        svc(jest.fn(), crossTenantSelect).sync('caller-tok', {
          tenantId: T,
          ops: [
            {
              clientOpId: A,
              op: 'findings',
              inspectionId: INSP_1,
              expectedRevision: 1,
              findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1] }],
            },
          ],
        }),
      ).rejects.toMatchObject({
        status: 422,
        response: { code: 'evidence_ref_invalid', reason: 'tenant_mismatch', clientOpId: A, findingId: FINDING_1, evidenceId: EV_1 },
      });
    });

    it('rejects unauthorized v_evidence read (42501 / 403) with 403 evidence_ownership_denied and DB timeout with 504 without calling inspection_sync', async () => {
      const deniedSelect = jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'insufficient_privilege'));
      const deniedRpc = jest.fn();
      await expect(
        svc(deniedRpc, deniedSelect).sync('caller-tok', {
          tenantId: T,
          ops: [
            {
              clientOpId: A,
              op: 'findings',
              inspectionId: INSP_1,
              expectedRevision: 1,
              findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1] }],
            },
          ],
        }),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'evidence_ownership_denied', clientOpId: A, findingId: FINDING_1, evidenceId: EV_1 },
      });
      expect(deniedSelect).toHaveBeenCalledTimes(1);
      expect(deniedRpc).not.toHaveBeenCalled();

      const timeoutSelect = jest.fn().mockRejectedValue(new PostgrestError(504, 'timeout', 'db_call_timeout'));
      await expect(
        svc(jest.fn(), timeoutSelect).sync('caller-tok', {
          tenantId: T,
          ops: [
            {
              clientOpId: A,
              op: 'findings',
              inspectionId: INSP_1,
              expectedRevision: 1,
              findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1] }],
            },
          ],
        }),
      ).rejects.toBeInstanceOf(DatabaseTimeoutException);
    });

    it('rejects rejected/superseded evidence and wrong-inspection/wrong-finding/unsupported linkedRecordType with 422 evidence_ref_invalid', async () => {
      for (const badStatus of ['rejected', 'superseded']) {
        const select = jest.fn().mockResolvedValue([
          { id: EV_1, workspaceId: T, status: badStatus, linkedRecordType: 'finding', linkedRecordId: FINDING_1 },
        ]);
        await expect(
          svc(jest.fn(), select).sync('caller-tok', {
            tenantId: T,
            ops: [
              {
                clientOpId: A,
                op: 'findings',
                inspectionId: INSP_1,
                expectedRevision: 1,
                findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1] }],
              },
            ],
          }),
        ).rejects.toMatchObject({
          status: 422,
          response: { code: 'evidence_ref_invalid', reason: 'evidence_rejected', evidenceId: EV_1 },
        });
      }

      for (const wrongContext of [
        { id: EV_1, workspaceId: T, status: 'confirmed', linkedRecordType: 'inspection', linkedRecordId: '99999999-9999-4999-8999-999999999999' },
        { id: EV_1, workspaceId: T, status: 'confirmed', linkedRecordType: 'finding', linkedRecordId: '99999999-9999-4999-8999-999999999999' },
        { id: EV_1, workspaceId: T, status: 'confirmed', linkedRecordType: 'action', linkedRecordId: FINDING_1 },
      ]) {
        const select = jest.fn().mockResolvedValue([wrongContext]);
        await expect(
          svc(jest.fn(), select).sync('caller-tok', {
            tenantId: T,
            ops: [
              {
                clientOpId: A,
                op: 'findings',
                inspectionId: INSP_1,
                expectedRevision: 1,
                findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1] }],
              },
            ],
          }),
        ).rejects.toMatchObject({
          status: 422,
          response: { code: 'evidence_ref_invalid', reason: 'context_mismatch', evidenceId: EV_1 },
        });
      }
    });
  });
});
