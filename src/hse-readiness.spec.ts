import { execFileSync } from 'child_process';
import { join } from 'path';
import { ConflictException, ForbiddenException, HttpException, NotFoundException, UnprocessableEntityException, ValidationPipe } from '@nestjs/common';
import { PostgrestError, PostgrestService } from './supabase/postgrest.service';
import { StorageService } from './supabase/storage.service';
import { FormsService } from './forms/forms.service';
import { EvidenceService } from './evidence/evidence.service';
import { EvidenceDownloadQuery } from './evidence/dto';
import { SchedulesService } from './schedules/schedules.service';
import { InspectionReadService } from './inspections/read.service';
import { ReviewsController } from './reviews/reviews.controller';
import { ReviewsService } from './reviews/reviews.service';

const TENANT = '11111111-1111-4111-8111-111111111111';
const SITE = '22222222-2222-4222-8222-222222222222';
const FORM_ID = '33333333-3333-4333-8333-333333333333';
const EVIDENCE_ID = '44444444-4444-4444-8444-444444444444';
const INSP_ID = '55555555-5555-4555-8555-555555555555';
const MEMBER_ID = '66666666-6666-4666-8666-666666666666';
const USER_ID = '77777777-7777-4777-8777-777777777777';

describe('HSE Readiness Remediation Regression Suite (mocked unit tests, no live DB)', () => {
  describe('Forms: published edit in place (DB 202612040001) & un-retire after in-place edit (DB 202612040002)', () => {
    it('PUT /v1/forms/:id on a published form calls api.form_save_draft and returns the incremented revision', async () => {
      const rpc = jest.fn().mockResolvedValue(4);
      const svc = new FormsService({ rpc, select: jest.fn() } as unknown as PostgrestService);
      const rev = await svc.save('tok-author', FORM_ID, {
        expectedRevision: 3,
        title: { en: 'Updated Published Form', ar: 'نموذج منشور محدث' },
        category: 'Safety',
        definition: { sections: [{ id: 's1', title: { en: 'S1' }, questionIds: ['q1'] }], questions: [] },
        languages: ['en', 'ar'],
      });
      expect(rev).toBe(4);
      expect(rpc).toHaveBeenCalledWith(
        'form_save_draft',
        {
          p_id: FORM_ID,
          p_expected_revision: 3,
          p_title: { en: 'Updated Published Form', ar: 'نموذج منشور محدث' },
          p_category: 'Safety',
          p_definition: { sections: [{ id: 's1', title: { en: 'S1' }, questionIds: ['q1'] }], questions: [] },
          p_languages: ['en', 'ar'],
        },
        'tok-author',
      );
    });

    it('PUT /v1/forms/:id on a retired form maps form_status_transition_not_allowed to 409', async () => {
      const rpc = jest.fn().mockRejectedValue(new PostgrestError(400, '23514', 'form_status_transition_not_allowed'));
      const svc = new FormsService({ rpc, select: jest.fn() } as unknown as PostgrestService);
      const err = (await svc.save('tok-author', FORM_ID, {
        expectedRevision: 3,
        title: { en: 'Retired edit attempt' },
        category: 'Safety',
        definition: {},
      }).catch((e) => e)) as ConflictException;
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toEqual({ code: 'form_status_transition_not_allowed' });
    });

    it('PUT /v1/forms/:id on an in_approval form maps form_locked_in_approval to 423 and invalid definition to 422', async () => {
      const lockedRpc = jest.fn().mockRejectedValue(new PostgrestError(400, '23514', 'form_locked_in_approval'));
      const svcLocked = new FormsService({ rpc: lockedRpc, select: jest.fn() } as unknown as PostgrestService);
      const lockedErr = (await svcLocked.save('tok', FORM_ID, {
        expectedRevision: 2,
        title: { en: 'Locked' },
        category: 'Safety',
        definition: {},
      }).catch((e) => e)) as HttpException;
      expect(lockedErr.getStatus()).toBe(423);
      expect(lockedErr.getResponse()).toEqual({ code: 'form_locked_in_approval' });

      const invalidRpc = jest.fn().mockRejectedValue(new PostgrestError(400, '22023', 'form_validation_failed'));
      const svcInvalid = new FormsService({ rpc: invalidRpc, select: jest.fn() } as unknown as PostgrestService);
      await expect(
        svcInvalid.save('tok', FORM_ID, { expectedRevision: 2, title: { en: 'Bad' }, category: 'Safety', definition: {} }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('POST /v1/forms/:id/status un-retires a form edited in place (DB 202612040002) and maps mismatch/permission errors', async () => {
      const rpc = jest.fn().mockResolvedValue(null);
      const svc = new FormsService({ rpc, select: jest.fn() } as unknown as PostgrestService);
      await svc.setStatus('tok-manager', FORM_ID, { expectedRevision: 5, status: 'published' });
      expect(rpc).toHaveBeenCalledWith(
        'form_set_status',
        { p_id: FORM_ID, p_expected_revision: 5, p_status: 'published', p_reason: null },
        'tok-manager',
      );

      const mismatchRpc = jest.fn().mockRejectedValue(new PostgrestError(400, '23514', 'form_unretire_version_mismatch'));
      const svcMismatch = new FormsService({ rpc: mismatchRpc, select: jest.fn() } as unknown as PostgrestService);
      await expect(
        svcMismatch.setStatus('tok-manager', FORM_ID, { expectedRevision: 5, status: 'published' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
    it('BE-03 full lifecycle (DB 202612040001 + 202612040002): edit published form in place -> retire -> un-retire -> verify status, revision, and active version snapshot consistency', async () => {
      let currentRevision = 2;
      let currentStatus: 'published' | 'retired' = 'published';
      let currentTitle = { en: 'Published v1' };
      const versions: Array<{ version: number; title: Record<string, string>; template_revision: number }> = [
        { version: 1, title: { en: 'Published v1' }, template_revision: 2 },
      ];

      const rpc = jest.fn(async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'form_save_draft') {
          if (currentStatus === 'retired') {
            throw new PostgrestError(400, '23514', 'form_status_transition_not_allowed');
          }
          if (args.p_expected_revision !== currentRevision) {
            throw new PostgrestError(409, 'P0409', 'form_revision_conflict');
          }
          currentRevision += 1;
          currentTitle = args.p_title as { en: string };
          versions.unshift({ version: versions.length + 1, title: currentTitle, template_revision: currentRevision });
          return currentRevision;
        }
        if (fn === 'form_set_status') {
          if (args.p_expected_revision !== currentRevision) {
            throw new PostgrestError(409, 'P0409', 'form_revision_conflict');
          }
          currentRevision += 1;
          currentStatus = args.p_status as 'published' | 'retired';
          // DB 202612040002 keeps the newest active version snapshot synced on un-retire
          if (currentStatus === 'published' && versions[0]) {
            versions[0] = { ...versions[0], template_revision: currentRevision };
          }
          return null;
        }
        if (fn === 'form_version_get') {
          return versions.find((v) => v.version === args.p_version) ?? null;
        }
        return null;
      });
      const select = jest.fn(async (view: string) => {
        if (view === 'v_forms') {
          return [{ id: FORM_ID, status: currentStatus, revision: currentRevision, title: currentTitle }];
        }
        if (view === 'v_form_versions') {
          return versions;
        }
        return [];
      });
      const svc = new FormsService({ rpc, select } as unknown as PostgrestService);

      // 1. Edit published form in place
      const editedRev = await svc.save('tok-author', FORM_ID, {
        expectedRevision: 2,
        title: { en: 'Edited In-Place v2' },
        category: 'Safety',
        definition: { sections: [], questions: [] },
        languages: ['en'],
      });
      expect(editedRev).toBe(3);

      // 2. Retire the edited published form
      await svc.setStatus('tok-manager', FORM_ID, {
        expectedRevision: 3,
        status: 'retired',
        reason: 'Retiring edited published form',
      });
      const afterRetire = await svc.get('tok-author', FORM_ID);
      expect(afterRetire).toMatchObject({ status: 'retired', revision: 4 });

      // 3. Editing while retired is refused with 409
      await expect(
        svc.save('tok-author', FORM_ID, {
          expectedRevision: 4,
          title: { en: 'Illegal edit while retired' },
          category: 'Safety',
          definition: { sections: [], questions: [] },
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      // 4. Un-retire via POST /v1/forms/:id/status -> published (DB 202612040002)
      await svc.setStatus('tok-manager', FORM_ID, {
        expectedRevision: 4,
        status: 'published',
      });

      // 5. Verify returned status, revision, and active version snapshot consistency
      const afterUnretire = await svc.get('tok-author', FORM_ID);
      expect(afterUnretire).toEqual({
        id: FORM_ID,
        status: 'published',
        revision: 5,
        title: { en: 'Edited In-Place v2' },
      });
      const versionList = await svc.versions('tok-author', FORM_ID);
      expect(versionList).toHaveLength(2);
      const activeSnap = await svc.version('tok-author', FORM_ID, 2);
      expect(activeSnap).toEqual({
        version: 2,
        title: { en: 'Edited In-Place v2' },
        template_revision: 5,
      });
    });
  });

  describe('Evidence: DB 084/090 evidence_object_changed mapping and GET /v1/evidence/:id status polling', () => {
    it('maps evidence_object_changed on confirm to 409 { code: "evidence_object_changed" } (never 502)', async () => {
      const rpc = jest.fn().mockRejectedValue(new PostgrestError(400, '22023', 'evidence_object_changed'));
      const svc = new EvidenceService({ rpc } as unknown as PostgrestService, {} as unknown as StorageService);
      const err = (await svc.confirm('tok-uploader', EVIDENCE_ID, {
        tenantId: TENANT,
        sha256: 'a'.repeat(64),
      }).catch((e) => e)) as HttpException;
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toEqual({ code: 'evidence_object_changed' });
    });

    it('GET /v1/evidence/:id calls api.evidence_get_status with caller token and maps evidence_not_found to 404', async () => {
      const statusPayload = {
        id: EVIDENCE_ID,
        status: 'pending',
        scanState: 'clean',
        fileName: 'photo.jpg',
        sizeBytes: 2048,
      };
      const rpc = jest.fn().mockResolvedValue(statusPayload);
      const svc = new EvidenceService({ rpc } as unknown as PostgrestService, {} as unknown as StorageService);
      const res = await svc.getStatus('tok-uploader', EVIDENCE_ID, TENANT);
      expect(res).toEqual(statusPayload);
      expect(rpc).toHaveBeenCalledWith(
        'evidence_get_status',
        { p_tenant_id: TENANT, p_evidence_id: EVIDENCE_ID },
        'tok-uploader',
      );

      const missingRpc = jest.fn().mockRejectedValue(new PostgrestError(400, '22023', 'evidence_not_found'));
      const svcMissing = new EvidenceService({ rpc: missingRpc } as unknown as PostgrestService, {} as unknown as StorageService);
      await expect(svcMissing.getStatus('tok-other', EVIDENCE_ID, TENANT)).rejects.toBeInstanceOf(NotFoundException);

      const deniedRpc = jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'insufficient_privilege'));
      const svcDenied = new EvidenceService({ rpc: deniedRpc } as unknown as PostgrestService, {} as unknown as StorageService);
      await expect(svcDenied.getStatus('tok-other', EVIDENCE_ID, TENANT)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('validates tenantId query parameter on EvidenceDownloadQuery used by GET /v1/evidence/:id and /:id/download', async () => {
      const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
      await expect(
        pipe.transform({ tenantId: 'not-a-uuid' }, { type: 'query', metatype: EvidenceDownloadQuery }),
      ).rejects.toThrow();
      const valid = await pipe.transform({ tenantId: TENANT }, { type: 'query', metatype: EvidenceDownloadQuery });
      expect(valid).toEqual({ tenantId: TENANT });
    });
  });

  describe('Schedules: DB 088 horizon error mappings and DB 074 non-destructive cancel', () => {
    it('maps schedule_start_too_far and schedule_end_too_far (DB 088) to 422 UnprocessableEntityException', async () => {
      for (const code of ['schedule_start_too_far', 'schedule_end_too_far'] as const) {
        const rpc = jest.fn().mockRejectedValue(new PostgrestError(400, '22023', code));
        const svc = new SchedulesService({ rpc, select: jest.fn() } as unknown as PostgrestService);
        const err = (await svc.create('tok-manager', {
          tenantId: TENANT,
          siteId: SITE,
          templateId: FORM_ID,
          title: 'Weekly Walk',
          frequency: 'weekly',
          startDate: '2029-01-01',
          timezone: 'Africa/Cairo',
          dueAfterDays: 2,
          inspectorMembershipId: MEMBER_ID,
        }).catch((e) => e)) as UnprocessableEntityException;
        expect(err).toBeInstanceOf(UnprocessableEntityException);
        expect(err.getStatus()).toBe(422);
        expect(err.getResponse()).toEqual({ code });
      }
    });

    it('forwards schedule_cancel and returns DB 074/088 cancelledDrafts summary', async () => {
      const rpc = jest.fn().mockResolvedValue({ scheduleId: FORM_ID, revision: 2, cancelledDrafts: 4 });
      const svc = new SchedulesService({ rpc, select: jest.fn() } as unknown as PostgrestService);
      const res = await svc.cancel('tok-manager', FORM_ID, { expectedRevision: 1, reason: 'Site decommissioned' });
      expect(res).toEqual({ scheduleId: FORM_ID, revision: 2, cancelledDrafts: 4 });
      expect(rpc).toHaveBeenCalledWith(
        'schedule_cancel',
        { p_id: FORM_ID, p_expected_revision: 1, p_reason: 'Site decommissioned' },
        'tok-manager',
      );
    });
  });

  describe('Inspections: mine=true membership scoping and POST /:id/reopen 501 contract', () => {
    it('mine=true derives inspectorMembershipId from api.v_memberships using verified token user.id and short-circuits when absent', async () => {
      const rpcSingle = jest.fn().mockResolvedValue(true);
      const select = jest
        .fn()
        .mockResolvedValueOnce([{ membershipId: MEMBER_ID }])
        .mockResolvedValueOnce([{ id: INSP_ID, inspectorMembershipId: MEMBER_ID, updatedAt: '2026-12-01T00:00:00Z' }]);
      const svc = new InspectionReadService({ select, rpc: jest.fn(), rpcSingle } as unknown as PostgrestService);
      const page = await svc.listPage('tok-inspector', { tenantId: TENANT, mine: true }, USER_ID);
      expect(page.rows).toHaveLength(1);
      expect(select).toHaveBeenNthCalledWith(
        1,
        'v_memberships',
        { select: 'membershipId', id: `eq.${USER_ID}`, workspaceId: `eq.${TENANT}`, limit: '1' },
        'tok-inspector',
      );
      expect(select).toHaveBeenNthCalledWith(
        2,
        'v_inspections',
        expect.objectContaining({ workspaceId: `eq.${TENANT}`, inspectorMembershipId: `eq.${MEMBER_ID}` }),
        'tok-inspector',
      );

      const selectEmpty = jest.fn().mockResolvedValueOnce([]);
      const svcEmpty = new InspectionReadService({ select: selectEmpty, rpc: jest.fn(), rpcSingle } as unknown as PostgrestService);
      const emptyPage = await svcEmpty.listPage('tok-outsider', { tenantId: TENANT, mine: true }, USER_ID);
      expect(emptyPage).toEqual({ rows: [], nextCursor: null });
      expect(selectEmpty).toHaveBeenCalledTimes(1);
    });

    it('POST /v1/inspections/:id/reopen stays 501 reopen_not_available without calling PostgREST', async () => {
      const rpc = jest.fn();
      const ctrl = new ReviewsController(new ReviewsService({ rpc } as unknown as PostgrestService));
      const err = (await Promise.resolve()
        .then(() => ctrl.reopen({ accessToken: 'tok' } as never, INSP_ID, { expectedRevision: 1, reason: 'Need fix' }))
        .catch((e) => e)) as HttpException;
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(501);
      expect(err.getResponse()).toEqual({ code: 'reopen_not_available' });
      expect(rpc).not.toHaveBeenCalled();
    });
  });

  describe('Static database contract verifier CLI (scripts/check-db-contract.mjs --static)', () => {
    it('exits 0 and confirms src/db-contract.ts and scripts/check-db-contract.sql are in sync', () => {
      const script = join(__dirname, '..', 'scripts', 'check-db-contract.mjs');
      const output = execFileSync('node', [script, '--static'], { encoding: 'utf8' });
      expect(output).toContain('PASS: all callable DB_CONTRACT objects are present in scripts/check-db-contract.sql.');
    });
  });
});
