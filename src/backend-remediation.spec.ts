import 'reflect-metadata';
import { createHash } from 'crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  INestApplication,
  NotFoundException,
  NotImplementedException,
  UnprocessableEntityException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CapabilitiesController } from './capabilities/capabilities.controller';
import { CapabilitiesService } from './capabilities/capabilities.service';
import { APP_CONFIG } from './config/env';
import { configuredOrigins, enablePortalCors, isAllowedOrigin } from './cors';
import { DB_CONTRACT } from './db-contract';
import { EvidenceController } from './evidence/evidence.controller';
import { EvidenceService } from './evidence/evidence.service';
import { mapFormError } from './forms/form-errors';
import { FormsController } from './forms/forms.controller';
import { FormsService } from './forms/forms.service';
import { applyHardening } from './hardening';
import { IdentityService } from './identity/identity.service';
import { SupabaseAuthGuard } from './identity/supabase-auth.guard';
import { InspectionReadService } from './inspections/read.service';
import { InspectionSyncService, toDbOp } from './inspections/sync.service';
import { ReviewsController } from './reviews/reviews.controller';
import { ReviewsService } from './reviews/reviews.service';
import { SchedulesService } from './schedules/schedules.service';
import {
  DatabaseTimeoutException,
  DB_CALL_TIMEOUT_MS,
  isTimeoutOrAbortError,
  isTransportError,
  normalizePostgrestError,
  PostgrestError,
  PostgrestService,
} from './supabase/postgrest.service';
import { StorageService } from './supabase/storage.service';

/**
 * SENTRIQ Backend Remediation Regression Suite (Instinct QA Report — 3 December 2026).
 *
 * EVIDENCE CLASSIFICATION:
 *   All tests in this file run against real NestJS controllers, services, DTO validation pipes,
 *   and PostgrestService transport layers using deterministic in-memory models or mocked PostgREST /
 *   Storage responses. They do NOT connect to TEST, Production, or live PostgreSQL.
 */

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const TENANT_B = '20000000-0000-4000-8000-000000000002';
const SITE_A1 = 'a1000000-0000-4000-8000-000000000001';
const SITE_A2 = 'a2000000-0000-4000-8000-000000000002';
const SITE_B1 = 'b1000000-0000-4000-8000-000000000001';
const TEMPLATE_1 = 'c1000000-0000-4000-8000-000000000001';

const USER_INSP_1 = 'u1000000-0000-4000-8000-000000000001';
const USER_INSP_2 = 'u2000000-0000-4000-8000-000000000002';
const USER_MGR_A = 'u3000000-0000-4000-8000-000000000003';

const MEM_INSP_1 = 'd1000000-0000-4000-8000-000000000001';
const MEM_INSP_2 = 'd1000000-0000-4000-8000-000000000002';
const MEM_MGR_A = 'd1000000-0000-4000-8000-000000000003';
const MEM_ADMIN_B = 'd2000000-0000-4000-8000-000000000001';

describe('SENTRIQ Backend Remediation Sprint (P0 / P1 / P2)', () => {
  // =========================================================================
  // 1. P0 — Inspection List Performance Scales (300, 450, 1012, 5000, 10000)
  // =========================================================================
  describe('P0 — Inspection List Pagination Scales (300, 450, 1012, 5000, 10000 rows, in-memory model)', () => {
    function buildScaleRows(count: number) {
      const baseEpoch = Math.floor(Date.UTC(2026, 10, 1, 0, 0, 0) / 1000);
      const tieStart = Math.min(100, Math.floor(count * 0.3));
      const tieEnd = Math.min(tieStart + 80, count);
      const rows = Array.from({ length: count }, (_, idx) => {
        const i = idx + 1;
        const offsetSec = i > tieStart && i <= tieEnd ? 48000 : 100000 - Math.floor(i / 3);
        const iso = new Date((baseEpoch + offsetSec) * 1000).toISOString().replace('Z', '000+00:00');
        return {
          id: `11111111-0000-4000-8000-${String(i).padStart(12, '0')}`,
          workspaceId: TENANT_A,
          siteId: i % 2 === 0 ? SITE_A1 : SITE_A2,
          templateId: TEMPLATE_1,
          templateVersion: 1,
          title: `Inspection #${i}`,
          inspectorId: i % 2 === 0 ? USER_INSP_1 : USER_INSP_2,
          inspectorMembershipId: i <= 5 ? null : i % 2 === 0 ? MEM_INSP_1 : MEM_INSP_2,
          status: i <= 5 ? 'draft' : 'submitted',
          currentStage: null,
          revision: 1,
          createdAt: iso,
          submittedAt: null,
          updatedAt: iso,
        };
      });
      rows.sort((a, b) =>
        a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0,
      );
      return rows;
    }

    it.each([300, 450, 1012, 5000, 10000])(
      'scale=%i rows: Page 1, Page 2, and Deep cursor page match exact ordering with bounded PostgREST operations',
      async (scale) => {
        const dataset = buildScaleRows(scale);
        const calls: Array<{ kind: 'rpc' | 'select'; target: string; query: Record<string, unknown> }> = [];
        const pg = {
          rpcSingle: jest.fn(async (fn: string, args: Record<string, unknown>) => {
            calls.push({ kind: 'rpc', target: fn, query: args });
            return true;
          }),
          select: jest.fn(async (resource: string, query: Record<string, string>) => {
            calls.push({ kind: 'select', target: resource, query });
            if (resource === 'v_memberships') return [{ membershipId: MEM_INSP_1 }];
            let filtered = dataset.filter((r) => r.workspaceId === query.workspaceId?.replace(/^eq\./, ''));
            if (query.siteId) filtered = filtered.filter((r) => r.siteId === query.siteId.replace(/^eq\./, ''));
            if (query.inspectorMembershipId) {
              filtered = filtered.filter(
                (r) => r.inspectorMembershipId === query.inspectorMembershipId.replace(/^eq\./, ''),
              );
            }
            if (query.updatedAt?.startsWith('eq.')) {
              const t = query.updatedAt.slice(3);
              filtered = filtered.filter((r) => r.updatedAt === t);
            } else if (query.updatedAt?.startsWith('lt.')) {
              const t = query.updatedAt.slice(3);
              filtered = filtered.filter((r) => r.updatedAt < t);
            }
            if (query.id?.startsWith('lt.')) {
              const id = query.id.slice(3);
              filtered = filtered.filter((r) => r.id < id);
            }
            const offset = Number(query.offset ?? '0');
            const limit = Number(query.limit ?? '50');
            return filtered.slice(offset, offset + limit);
          }),
        } as unknown as PostgrestService;

        const svc = new InspectionReadService(pg);

        // Page 1 (limit=50)
        calls.length = 0;
        const p1 = await svc.listPage('tok', { tenantId: TENANT_A, limit: 50 }, USER_MGR_A);
        expect(p1.rows).toHaveLength(50);
        expect(p1.nextCursor).toBeTruthy();
        expect(calls.map((c) => `${c.kind}:${c.target}`)).toEqual(['rpc:can_list_inspections', 'select:v_inspections']);

        // Page 2 (limit=50, cursor from Page 1)
        calls.length = 0;
        const p2 = await svc.listPage('tok', { tenantId: TENANT_A, limit: 50, cursor: p1.nextCursor! }, USER_MGR_A);
        expect(p2.rows).toHaveLength(50);
        expect((p2.rows as Array<{ id: string }>).map((r) => r.id)).toEqual(dataset.slice(50, 100).map((r) => r.id));
        expect(calls.length).toBeGreaterThanOrEqual(2);
        expect(calls.length).toBeLessThanOrEqual(3); // 1 can_list_inspections + 1 or 2 split-predicate selects

        // Deep cursor page (Page 6 at limit=50 -> rows 250..299)
        let cursor = p2.nextCursor;
        let pageRows: unknown[] = [];
        for (let page = 3; page <= 6; page++) {
          const out = await svc.listPage('tok', { tenantId: TENANT_A, limit: 50, cursor: cursor! }, USER_MGR_A);
          pageRows = out.rows;
          cursor = out.nextCursor;
        }
        expect((pageRows as Array<{ id: string }>).map((r) => r.id)).toEqual(dataset.slice(250, 300).map((r) => r.id));
      },
    );
  });

  // =========================================================================
  // 2. P0 — Unassigned Draft Visibility (All 6 Required Owner Cases)
  // =========================================================================
  describe('P0 — Unassigned Draft Visibility (6 Required Owner Cases)', () => {
    /**
     * Synthetic dataset containing:
     * - 5 unassigned Drafts in Tenant A / Site A1 (inspectorMembershipId = null, createdBy = null / schedule)
     * - 2 Drafts created by Inspector 1 (createdByMembershipId = MEM_INSP_1, inspectorMembershipId = MEM_INSP_1)
     * - 2 Drafts assigned to Inspector 1 (createdByMembershipId = MEM_MGR_A, inspectorMembershipId = MEM_INSP_1)
     * - 2 Drafts assigned to Inspector 2 (createdByMembershipId = MEM_MGR_A, inspectorMembershipId = MEM_INSP_2)
     * - 2 Submitted inspections at Site A1 (inspectorMembershipId = MEM_INSP_2)
     * - 2 Drafts in Tenant B (Company B)
     */
    const draftDataset = [
      // 5 unassigned drafts at Site A1
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `d0000000-0000-4000-8000-00000000000${i + 1}`,
        workspaceId: TENANT_A,
        siteId: SITE_A1,
        status: 'draft',
        inspectorMembershipId: null as string | null,
        createdByMembershipId: null as string | null,
        updatedAt: '2026-12-01T10:00:00.000000+00:00',
      })),
      // Inspector 1's own created Drafts
      {
        id: 'd1111111-0000-4000-8000-000000000001',
        workspaceId: TENANT_A,
        siteId: SITE_A1,
        status: 'draft',
        inspectorMembershipId: MEM_INSP_1,
        createdByMembershipId: MEM_INSP_1,
        updatedAt: '2026-12-01T11:00:00.000000+00:00',
      },
      // Draft created by Manager A and assigned to Inspector 1
      {
        id: 'd1111111-0000-4000-8000-000000000002',
        workspaceId: TENANT_A,
        siteId: SITE_A1,
        status: 'draft',
        inspectorMembershipId: MEM_INSP_1,
        createdByMembershipId: MEM_MGR_A,
        updatedAt: '2026-12-01T11:05:00.000000+00:00',
      },
      // Draft assigned to Inspector 2
      {
        id: 'd2222222-0000-4000-8000-000000000001',
        workspaceId: TENANT_A,
        siteId: SITE_A1,
        status: 'draft',
        inspectorMembershipId: MEM_INSP_2,
        createdByMembershipId: MEM_INSP_2,
        updatedAt: '2026-12-01T11:10:00.000000+00:00',
      },
      // Submitted inspection by Inspector 2 at Site A1
      {
        id: 'd2222222-0000-4000-8000-000000000002',
        workspaceId: TENANT_A,
        siteId: SITE_A1,
        status: 'submitted',
        inspectorMembershipId: MEM_INSP_2,
        createdByMembershipId: MEM_INSP_2,
        updatedAt: '2026-12-01T11:15:00.000000+00:00',
      },
      // Company B Draft
      {
        id: 'dbbbbbbb-0000-4000-8000-000000000001',
        workspaceId: TENANT_B,
        siteId: SITE_B1,
        status: 'draft',
        inspectorMembershipId: MEM_ADMIN_B,
        createdByMembershipId: MEM_ADMIN_B,
        updatedAt: '2026-12-01T12:00:00.000000+00:00',
      },
    ];

    function createDraftVisibilityHarness(caller: {
      userId: string;
      tenantId: string;
      membershipId: string;
      hasBroaderManageRole: boolean;
    }) {
      const pg = {
        rpcSingle: jest.fn(async (_fn: string, args: { p_tenant_id: string }) => args.p_tenant_id === caller.tenantId),
        select: jest.fn(async (resource: string, query: Record<string, string>) => {
          if (resource === 'v_memberships') {
            if (query.id === `eq.${caller.userId}` && query.workspaceId === `eq.${caller.tenantId}`) {
              return [{ membershipId: caller.membershipId }];
            }
            return [];
          }
          // Model the owner's Draft visibility RLS rule on api.v_inspections:
          // 1. Strict tenant isolation (workspaceId === caller.tenantId)
          // 2. If status === 'draft' and caller does NOT hold broader management role:
          //    row is visible ONLY if createdByMembershipId === caller.membershipId OR inspectorMembershipId === caller.membershipId
          let rows = draftDataset.filter((r) => {
            if (r.workspaceId !== caller.tenantId) return false;
            if (r.status === 'draft' && !caller.hasBroaderManageRole) {
              const isCreator = r.createdByMembershipId !== null && r.createdByMembershipId === caller.membershipId;
              const isAssignee = r.inspectorMembershipId !== null && r.inspectorMembershipId === caller.membershipId;
              if (!isCreator && !isAssignee) return false;
            }
            return true;
          });
          if (query.workspaceId) rows = rows.filter((r) => r.workspaceId === query.workspaceId.replace(/^eq\./, ''));
          if (query.id) rows = rows.filter((r) => r.id === query.id.replace(/^eq\./, ''));
          if (query.inspectorMembershipId) {
            rows = rows.filter((r) => r.inspectorMembershipId === query.inspectorMembershipId.replace(/^eq\./, ''));
          }
          return rows;
        }),
      } as unknown as PostgrestService;
      return new InspectionReadService(pg);
    }

    it('Case 1 & Case 2: Inspector sees their own created Draft and a Draft assigned to them (both with and without mine=true)', async () => {
      const svc = createDraftVisibilityHarness({
        userId: USER_INSP_1,
        tenantId: TENANT_A,
        membershipId: MEM_INSP_1,
        hasBroaderManageRole: false,
      });

      const mineRows = (await svc.list('tok-insp1', { tenantId: TENANT_A, mine: true }, USER_INSP_1)) as Array<{
        id: string;
      }>;
      expect(mineRows.map((r) => r.id).sort()).toEqual([
        'd1111111-0000-4000-8000-000000000001',
        'd1111111-0000-4000-8000-000000000002',
      ]);

      const siteRows = (await svc.list('tok-insp1', { tenantId: TENANT_A }, USER_INSP_1)) as Array<{
        id: string;
        status: string;
      }>;
      const visibleDraftIds = siteRows.filter((r) => r.status === 'draft').map((r) => r.id).sort();
      expect(visibleDraftIds).toEqual([
        'd1111111-0000-4000-8000-000000000001',
        'd1111111-0000-4000-8000-000000000002',
      ]);
    });

    it('Case 3: Inspector does NOT see the 5 unassigned Drafts (inspectorMembershipId = null) on list or detail', async () => {
      const svc = createDraftVisibilityHarness({
        userId: USER_INSP_1,
        tenantId: TENANT_A,
        membershipId: MEM_INSP_1,
        hasBroaderManageRole: false,
      });

      const rows = (await svc.list('tok-insp1', { tenantId: TENANT_A }, USER_INSP_1)) as Array<{ id: string }>;
      for (let i = 1; i <= 5; i++) {
        const unassignedId = `d0000000-0000-4000-8000-00000000000${i}`;
        expect(rows.some((r) => r.id === unassignedId)).toBe(false);
        await expect(svc.get('tok-insp1', unassignedId)).rejects.toThrow(NotFoundException);
      }
    });

    it('Case 4: Inspector does NOT see another user assigned Draft on list or detail', async () => {
      const svc = createDraftVisibilityHarness({
        userId: USER_INSP_1,
        tenantId: TENANT_A,
        membershipId: MEM_INSP_1,
        hasBroaderManageRole: false,
      });

      const rows = (await svc.list('tok-insp1', { tenantId: TENANT_A }, USER_INSP_1)) as Array<{ id: string }>;
      expect(rows.some((r) => r.id === 'd2222222-0000-4000-8000-000000000001')).toBe(false);
      await expect(svc.get('tok-insp1', 'd2222222-0000-4000-8000-000000000001')).rejects.toThrow(NotFoundException);
    });

    it('Case 5: A user with an explicitly broader authorized role (tenant manager / admin) retains visibility of site Drafts including unassigned Drafts', async () => {
      const svc = createDraftVisibilityHarness({
        userId: USER_MGR_A,
        tenantId: TENANT_A,
        membershipId: MEM_MGR_A,
        hasBroaderManageRole: true,
      });

      const rows = (await svc.list('tok-mgr', { tenantId: TENANT_A }, USER_MGR_A)) as Array<{
        id: string;
        status: string;
      }>;
      const draftIds = rows.filter((r) => r.status === 'draft').map((r) => r.id);
      // Manager sees all 5 unassigned drafts + Inspector 1's 2 drafts + Inspector 2's draft = 8 drafts in Tenant A
      expect(draftIds).toHaveLength(8);
    });

    it('Case 6: Company A never sees Company B records (even for a user with broader manager/superadmin role in Company A)', async () => {
      const svc = createDraftVisibilityHarness({
        userId: USER_MGR_A,
        tenantId: TENANT_A,
        membershipId: MEM_MGR_A,
        hasBroaderManageRole: true,
      });

      const rowsA = (await svc.list('tok-mgr', { tenantId: TENANT_A }, USER_MGR_A)) as Array<{ workspaceId: string }>;
      expect(rowsA.every((r) => r.workspaceId === TENANT_A)).toBe(true);

      const rowsCrossTenant = await svc.list('tok-mgr', { tenantId: TENANT_B }, USER_MGR_A);
      expect(rowsCrossTenant).toEqual([]);
      await expect(svc.get('tok-mgr', 'dbbbbbbb-0000-4000-8000-000000000001')).rejects.toThrow(NotFoundException);
    });
  });

  // =========================================================================
  // 3. P1 — Site-aware Authorization Contract
  // =========================================================================
  describe('P1 — Site-aware Authorization Contract (POST /v1/authorize & GET /v1/me/capabilities)', () => {
    let app: INestApplication;
    const rpc = jest.fn();
    const select = jest.fn();

    beforeAll(async () => {
      const mod = await Test.createTestingModule({
        controllers: [CapabilitiesController],
        providers: [CapabilitiesService, { provide: PostgrestService, useValue: { rpc, select } }],
      })
        .overrideGuard(SupabaseAuthGuard)
        .useValue({
          canActivate: (ctx: {
            switchToHttp: () => { getRequest: () => { accessToken?: string; authUser?: { id: string; email: string } } };
          }) => {
            const req = ctx.switchToHttp().getRequest();
            req.accessToken = 'site-inspector-token';
            req.authUser = { id: USER_INSP_1, email: 'insp1@sentriq.test' };
            return true;
          },
        })
        .compile();

      app = mod.createNestApplication();
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    beforeEach(() => {
      rpc.mockReset();
      select.mockReset();
    });

    it('returns allowed=true when authorized siteId is supplied, and allowed=false when siteId is omitted or unauthorized (never falls back to global)', async () => {
      // Simulate DB api.authorize for a site-scoped inspector granted hse.inspections.read ONLY at SITE_A1
      rpc.mockImplementation(
        async (
          fn: string,
          args: { p_tenant_id: string; p_permission_key: string; p_action: string; p_site_id: string | null },
        ) => {
          if (fn !== 'authorize') return false;
          return (
            args.p_tenant_id === TENANT_A &&
            args.p_permission_key === 'hse.inspections' &&
            args.p_action === 'read' &&
            args.p_site_id === SITE_A1
          );
        },
      );

      // 1. Authorized siteId supplied -> allowed: true
      const withAuthorizedSite = await request(app.getHttpServer()).post('/v1/authorize').send({
        tenantId: TENANT_A,
        permissionKey: 'hse.inspections',
        action: 'read',
        siteId: SITE_A1,
      });
      expect(withAuthorizedSite.status).toBe(200);
      expect(withAuthorizedSite.body).toEqual({ allowed: true });
      expect(rpc).toHaveBeenLastCalledWith(
        'authorize',
        {
          p_tenant_id: TENANT_A,
          p_permission_key: 'hse.inspections',
          p_action: 'read',
          p_site_id: SITE_A1,
          p_org_unit_id: null,
          p_task_kind: null,
          p_task_id: null,
        },
        'site-inspector-token',
      );

      // 2. No siteId supplied -> p_site_id is null -> allowed: false (no global fallback)
      const withoutSite = await request(app.getHttpServer()).post('/v1/authorize').send({
        tenantId: TENANT_A,
        permissionKey: 'hse.inspections',
        action: 'read',
      });
      expect(withoutSite.status).toBe(200);
      expect(withoutSite.body).toEqual({ allowed: false });
      expect(rpc).toHaveBeenLastCalledWith(
        'authorize',
        expect.objectContaining({ p_site_id: null }),
        'site-inspector-token',
      );

      // 3. Unauthorized siteId (SITE_A2) supplied -> allowed: false
      const withOtherSite = await request(app.getHttpServer()).post('/v1/authorize').send({
        tenantId: TENANT_A,
        permissionKey: 'hse.inspections',
        action: 'read',
        siteId: SITE_A2,
      });
      expect(withOtherSite.status).toBe(200);
      expect(withOtherSite.body).toEqual({ allowed: false });

      // 4. Cross-tenant tenantId (TENANT_B) supplied with SITE_A1 -> allowed: false
      const crossTenant = await request(app.getHttpServer()).post('/v1/authorize').send({
        tenantId: TENANT_B,
        permissionKey: 'hse.inspections',
        action: 'read',
        siteId: SITE_A1,
      });
      expect(crossTenant.status).toBe(200);
      expect(crossTenant.body).toEqual({ allowed: false });
    });

    it('rejects non-UUID siteId or unknown fields on POST /v1/authorize with 400 before calling PostgREST', async () => {
      const badSite = await request(app.getHttpServer()).post('/v1/authorize').send({
        tenantId: TENANT_A,
        permissionKey: 'hse.inspections',
        action: 'read',
        siteId: 'not-a-uuid',
      });
      expect(badSite.status).toBe(400);

      const unknownProp = await request(app.getHttpServer()).post('/v1/authorize').send({
        tenantId: TENANT_A,
        permissionKey: 'hse.inspections',
        action: 'read',
        globalFallback: true,
      });
      expect(unknownProp.status).toBe(400);
      expect(rpc).not.toHaveBeenCalled();
    });

    it('GET /v1/me/capabilities returns membership.siteIds so the frontend can pass siteId to POST /v1/authorize', async () => {
      select.mockResolvedValueOnce([
        {
          id: USER_INSP_1,
          membershipId: MEM_INSP_1,
          workspaceId: TENANT_A,
          displayName: 'Inspector One',
          email: 'insp1@sentriq.test',
          role: 'employee',
          status: 'active',
          siteIds: [SITE_A1],
          membershipLevel: 'employee',
          functionalRoles: ['hse_inspector'],
        },
      ]);

      const res = await request(app.getHttpServer()).get(`/v1/me/capabilities?tenantId=${TENANT_A}`);
      expect(res.status).toBe(200);
      expect(res.body.membership).toMatchObject({
        id: MEM_INSP_1,
        level: 'employee',
        siteIds: [SITE_A1],
        functionalRoles: ['hse_inspector'],
      });
    });
  });

  // =========================================================================
  // 4. P1 — Backend Error Mapping: BE-F-02
  // =========================================================================
  describe('P1 — Backend Error Mapping: BE-F-02 (Transport, DNS, Connection, Timeout, Abort, Programming Errors)', () => {
    const postgrest = () =>
      new PostgrestService({
        port: 3000,
        nodeEnv: 'test',
        supabaseUrl: 'https://ref.supabase.co',
        supabaseAnonKey: 'anon-key',
      });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('keeps DB_CALL_TIMEOUT_MS at 3000 ms (never increases timeouts)', () => {
      expect(DB_CALL_TIMEOUT_MS).toBe(3000);
    });

    it.each([
      ['TypeError: fetch failed (Undici default)', new TypeError('fetch failed')],
      [
        'TypeError: fetch failed with ECONNREFUSED cause',
        Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:54321'), { code: 'ECONNREFUSED' }),
        }),
      ],
      [
        'DNS lookup failure ENOTFOUND',
        Object.assign(new Error('getaddrinfo ENOTFOUND ref.supabase.co'), { code: 'ENOTFOUND' }),
      ],
      [
        'DNS temporary failure EAI_AGAIN',
        Object.assign(new Error('getaddrinfo EAI_AGAIN ref.supabase.co'), { code: 'EAI_AGAIN' }),
      ],
      [
        'Socket reset ECONNRESET',
        Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      ],
      [
        'Undici socket closed UND_ERR_SOCKET',
        Object.assign(new Error('SocketError: other side closed'), { code: 'UND_ERR_SOCKET' }),
      ],
      [
        'Network unreachable ENETUNREACH',
        Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' }),
      ],
    ])('PostgrestService maps transport failure [%s] to PostgrestError(502, "transport_error") -> HTTP 502 database_error', async (_label, rawErr) => {
      expect(isTransportError(rawErr)).toBe(true);
      jest.spyOn(globalThis, 'fetch').mockRejectedValue(rawErr);

      const pg = postgrest();
      await expect(pg.select('v_forms', { select: '*' }, 'tok')).rejects.toMatchObject({
        name: 'PostgrestError',
        status: 502,
        code: 'transport_error',
      });
      await expect(pg.rpc('form_create_draft', {}, 'tok')).rejects.toMatchObject({
        name: 'PostgrestError',
        status: 502,
        code: 'transport_error',
      });

      // Verify all service mappers turn this into 502 database_error (never HTTP 500)
      const formsSvc = new FormsService(pg);
      const capSvc = new CapabilitiesService(pg);
      const readSvc = new InspectionReadService(pg);
      const reviewsSvc = new ReviewsService(pg);
      const evidenceSvc = new EvidenceService(pg, {} as StorageService);
      const schedSvc = new SchedulesService(pg);
      const syncSvc = new InspectionSyncService(pg);

      await expect(formsSvc.list('tok', { tenantId: TENANT_A })).rejects.toThrow(BadGatewayException);
      await expect(capSvc.getCapabilities({ id: USER_INSP_1 }, 'tok', TENANT_A)).rejects.toThrow(BadGatewayException);
      await expect(capSvc.authorize('tok', { tenantId: TENANT_A, permissionKey: 'k', action: 'a' })).rejects.toThrow(
        BadGatewayException,
      );
      await expect(readSvc.get('tok', TEMPLATE_1)).rejects.toThrow(BadGatewayException);
      await expect(
        reviewsSvc.decide('tok', TEMPLATE_1, { expectedRevision: 1, decision: 'approve' } as never),
      ).rejects.toThrow(BadGatewayException);
      await expect(evidenceSvc.discard('tok', TEMPLATE_1, { tenantId: TENANT_A })).rejects.toThrow(
        BadGatewayException,
      );
      await expect(
        schedSvc.cancel('tok', TEMPLATE_1, { expectedRevision: 1, reason: 'closed' }),
      ).rejects.toThrow(BadGatewayException);
      await expect(syncSvc.sync('tok', { tenantId: TENANT_A, ops: [] })).rejects.toThrow(BadGatewayException);
    });

    it.each([
      ['DOMException TimeoutError', new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
      ['DOMException AbortError', new DOMException('The operation was aborted', 'AbortError')],
      [
        'Undici connect timeout UND_ERR_CONNECT_TIMEOUT',
        Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
        }),
      ],
      [
        'Undici headers timeout UND_ERR_HEADERS_TIMEOUT',
        Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
        }),
      ],
      ['Socket ETIMEDOUT', Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' })],
      ['Node ABORT_ERR', Object.assign(new Error('The operation was aborted'), { code: 'ABORT_ERR' })],
    ])('PostgrestService maps timeout/abort [%s] to PostgrestError(504, "timeout") -> HTTP 504 database_timeout', async (_label, rawErr) => {
      expect(isTimeoutOrAbortError(rawErr)).toBe(true);
      jest.spyOn(globalThis, 'fetch').mockRejectedValue(rawErr);

      const pg = postgrest();
      await expect(pg.select('v_forms', { select: '*' }, 'tok')).rejects.toMatchObject({
        name: 'PostgrestError',
        status: 504,
        code: 'timeout',
      });

      const readSvc = new InspectionReadService(pg);
      const capSvc = new CapabilitiesService(pg);
      const formsSvc = new FormsService(pg);
      const reviewsSvc = new ReviewsService(pg);

      // Read routes -> 504 database_timeout without outcomeUnknown
      await expect(readSvc.get('tok', TEMPLATE_1)).rejects.toThrow(DatabaseTimeoutException);
      await expect(capSvc.authorize('tok', { tenantId: TENANT_A, permissionKey: 'k', action: 'a' })).rejects.toThrow(
        DatabaseTimeoutException,
      );

      // Write routes -> 504 database_timeout with outcomeUnknown: true
      await expect(
        formsSvc.create('tok', { tenantId: TENANT_A, title: { en: 't' }, category: 'c', definition: {} } as never),
      ).rejects.toThrow(GatewayTimeoutException);
      const revErr = (await reviewsSvc
        .decide('tok', TEMPLATE_1, { expectedRevision: 1, decision: 'approve' } as never)
        .catch((e) => e)) as DatabaseTimeoutException;
      expect(revErr.getStatus()).toBe(504);
      expect(revErr.getResponse()).toEqual({ code: 'database_timeout', outcomeUnknown: true });
    });

    it('maps malformed non-JSON 200 response on select() to PostgrestError(502, "invalid_response") -> 502 database_error', async () => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON at position 0')),
      } as unknown as Response);

      const pg = postgrest();
      await expect(pg.select('v_inspections', { select: '*' }, 'tok')).rejects.toMatchObject({
        name: 'PostgrestError',
        status: 502,
        message: 'invalid_response',
      });
    });

    it('does NOT convert unrelated programming errors into 502 database_error', async () => {
      const bug = new TypeError("Cannot read properties of undefined (reading 'foo')");
      expect(isTransportError(bug)).toBe(false);
      expect(isTimeoutOrAbortError(bug)).toBe(false);
      expect(normalizePostgrestError(bug)).toBe(bug);
      expect(mapFormError(bug)).toBe(bug);

      const buggyPg = {
        select: jest.fn().mockRejectedValue(bug),
        rpc: jest.fn().mockRejectedValue(bug),
        rpcSingle: jest.fn().mockRejectedValue(bug),
      } as unknown as PostgrestService;

      await expect(new InspectionReadService(buggyPg).get('tok', TEMPLATE_1)).rejects.toBe(bug);
      await expect(
        new CapabilitiesService(buggyPg).getCapabilities({ id: USER_INSP_1 }, 'tok', TENANT_A),
      ).rejects.toBe(bug);
      await expect(new FormsService(buggyPg).list('tok', { tenantId: TENANT_A })).rejects.toBe(bug);
      await expect(
        new ReviewsService(buggyPg).decide('tok', TEMPLATE_1, { expectedRevision: 1, decision: 'approve' } as never),
      ).rejects.toBe(bug);
      await expect(
        new EvidenceService(buggyPg, {} as StorageService).discard('tok', TEMPLATE_1, { tenantId: TENANT_A }),
      ).rejects.toBe(bug);
      await expect(
        new SchedulesService(buggyPg).cancel('tok', TEMPLATE_1, { expectedRevision: 1, reason: 'closed' }),
      ).rejects.toBe(bug);
      await expect(new InspectionSyncService(buggyPg).sync('tok', { tenantId: TENANT_A, ops: [] })).rejects.toBe(bug);
    });
  });

  // =========================================================================
  // 5. P1 — Forms, Reviews, and Evidence Contract & State Transitions (Mocked)
  // =========================================================================
  describe('P1 — Forms, Reviews, and Evidence Write/Download Contracts (Mocked PostgREST & Storage)', () => {
    let app: INestApplication;
    const rpc = jest.fn();
    const select = jest.fn();
    const signedDownloadUrl = jest.fn();

    beforeAll(async () => {
      const mod = await Test.createTestingModule({
        controllers: [FormsController, ReviewsController, EvidenceController],
        providers: [
          FormsService,
          ReviewsService,
          EvidenceService,
          { provide: PostgrestService, useValue: { rpc, rpcSingle: rpc, select } },
          { provide: StorageService, useValue: { signedDownloadUrl } },
        ],
      })
        .overrideGuard(SupabaseAuthGuard)
        .useValue({
          canActivate: (ctx: {
            switchToHttp: () => { getRequest: () => { accessToken?: string; authUser?: { id: string } } };
          }) => {
            const req = ctx.switchToHttp().getRequest();
            req.accessToken = 'actor-jwt';
            req.authUser = { id: USER_MGR_A };
            return true;
          },
        })
        .compile();

      app = mod.createNestApplication();
      applyHardening(app);
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    beforeEach(() => {
      rpc.mockReset();
      select.mockReset();
      signedDownloadUrl.mockReset();
    });

    it('Forms lifecycle: create -> save -> submit -> return -> approve -> status transition -> clone (plus invalid state transitions)', async () => {
      // 1. Create
      rpc.mockResolvedValueOnce(TEMPLATE_1);
      const createRes = await request(app.getHttpServer())
        .post('/v1/forms')
        .send({ tenantId: TENANT_A, title: { en: 'Fire Safety', ar: 'السلامة' }, category: 'fire', definition: {} });
      expect(createRes.status).toBe(201);
      expect(rpc).toHaveBeenLastCalledWith(
        'form_create_draft',
        {
          p_tenant_id: TENANT_A,
          p_title: { en: 'Fire Safety', ar: 'السلامة' },
          p_category: 'fire',
          p_definition: {},
          p_languages: ['en', 'ar'],
        },
        'actor-jwt',
      );

      // 2. Save draft
      rpc.mockResolvedValueOnce({ id: TEMPLATE_1, revision: 2 });
      const saveRes = await request(app.getHttpServer())
        .put(`/v1/forms/${TEMPLATE_1}`)
        .send({ expectedRevision: 1, title: { en: 'Fire Safety v2', ar: 'السلامة' }, category: 'fire', definition: {} });
      expect(saveRes.status).toBe(200);

      // 3. Submit for approval -> 204 No Content
      rpc.mockResolvedValueOnce({ id: TEMPLATE_1, status: 'in_approval', revision: 3 });
      const submitRes = await request(app.getHttpServer())
        .post(`/v1/forms/${TEMPLATE_1}/submit`)
        .send({ expectedRevision: 2, changeNote: 'Ready for review' });
      expect(submitRes.status).toBe(204);

      // 4. Invalid save while locked in approval -> 423 form_locked_in_approval
      rpc.mockRejectedValueOnce(new PostgrestError(423, '23514', 'form_locked_in_approval'));
      const lockedSave = await request(app.getHttpServer())
        .put(`/v1/forms/${TEMPLATE_1}`)
        .send({ expectedRevision: 3, title: { en: 'Edit' }, category: 'fire', definition: {} });
      expect(lockedSave.status).toBe(423);
      expect(lockedSave.body).toEqual({ code: 'form_locked_in_approval' });

      // 5. Return to draft -> 204 No Content
      rpc.mockResolvedValueOnce({ id: TEMPLATE_1, status: 'draft', revision: 4 });
      const returnRes = await request(app.getHttpServer())
        .post(`/v1/forms/${TEMPLATE_1}/return`)
        .send({ expectedRevision: 3, reason: 'Add extinguisher check' });
      expect(returnRes.status).toBe(204);

      // 6. Approve & publish (after re-submit) -> 200 { version }
      rpc.mockResolvedValueOnce(1);
      const approveRes = await request(app.getHttpServer())
        .post(`/v1/forms/${TEMPLATE_1}/approve`)
        .send({ expectedRevision: 5 });
      expect(approveRes.status).toBe(200);
      expect(approveRes.body).toEqual({ version: 1 });

      // 7. Status transition (retire) -> 204 No Content
      rpc.mockResolvedValueOnce({ id: TEMPLATE_1, status: 'retired', revision: 6 });
      const statusRes = await request(app.getHttpServer())
        .post(`/v1/forms/${TEMPLATE_1}/status`)
        .send({ expectedRevision: 5, status: 'retired', reason: 'Superseded by 2027 standard' });
      expect(statusRes.status).toBe(204);

      // 8. Clone
      const clonedId = 'c2000000-0000-4000-8000-000000000002';
      rpc.mockResolvedValueOnce(clonedId);
      const cloneRes = await request(app.getHttpServer())
        .post(`/v1/forms/${TEMPLATE_1}/clone`)
        .send({ title: { en: 'Fire Safety Copy', ar: 'نسخة' } });
      expect(cloneRes.status).toBe(201);
      expect(cloneRes.body).toEqual({ id: clonedId });
    });

    it('Reviews lifecycle: review (approve/return), reassign, resubmit, and reopen (501 without DB call)', async () => {
      // 1. Review return with deduplicated flaggedQuestionIds
      rpc.mockResolvedValueOnce({ status: 'returned', revision: 3 });
      const revReturn = await request(app.getHttpServer())
        .post(`/v1/inspections/${TEMPLATE_1}/review`)
        .send({
          expectedRevision: 2,
          decision: 'return',
          reason: 'Photo blurry on Q1',
          flaggedQuestionIds: ['q1', 'q1', 'q2'],
        });
      expect(revReturn.status).toBe(200);
      expect(rpc).toHaveBeenLastCalledWith(
        'inspection_review_decide',
        {
          p_id: TEMPLATE_1,
          p_expected_revision: 2,
          p_decision: 'returned',
          p_reason: 'Photo blurry on Q1',
          p_flagged_question_ids: ['q1', 'q2'],
        },
        'actor-jwt',
      );

      // 2. Review approve with flaggedQuestionIds -> 422 flags_only_on_return before any DB call
      rpc.mockClear();
      const badApprove = await request(app.getHttpServer())
        .post(`/v1/inspections/${TEMPLATE_1}/review`)
        .send({ expectedRevision: 2, decision: 'approve', flaggedQuestionIds: ['q1'] });
      expect(badApprove.status).toBe(422);
      expect(badApprove.body).toEqual({ code: 'flags_only_on_return' });
      expect(rpc).not.toHaveBeenCalled();

      // 3. Resubmit
      rpc.mockResolvedValueOnce({ status: 'in_review', revision: 4 });
      const resub = await request(app.getHttpServer())
        .post(`/v1/inspections/${TEMPLATE_1}/resubmit`)
        .send({ expectedRevision: 3, reply: 'Replaced photo on Q1 with high-res version' });
      expect(resub.status).toBe(200);

      // 4. Reassign
      rpc.mockResolvedValueOnce({ inspectionId: TEMPLATE_1, inspectorMembershipId: MEM_INSP_2, revision: 5 });
      const reassign = await request(app.getHttpServer())
        .post(`/v1/inspections/${TEMPLATE_1}/reassign`)
        .send({ expectedRevision: 4, membershipId: MEM_INSP_2 });
      expect(reassign.status).toBe(200);

      // 5. Reopen -> 501 reopen_not_available without calling DB
      rpc.mockClear();
      const reopen = await request(app.getHttpServer())
        .post(`/v1/inspections/${TEMPLATE_1}/reopen`)
        .send({ expectedRevision: 5, reason: 'Audit finding follow-up required' });
      expect(reopen.status).toBe(501);
      expect(reopen.body).toEqual({ code: 'reopen_not_available' });
      expect(rpc).not.toHaveBeenCalled();
    });

    it('Evidence lifecycle: intent creation -> confirm -> download (never leaks storageKey) -> discard (204)', async () => {
      const evidenceId = 'e1000000-0000-4000-8000-000000000001';
      const clientEvidenceId = 'e2000000-0000-4000-8000-000000000002';
      const sha = 'a'.repeat(64);

      // 1. Create intent -> 200 OK
      rpc.mockResolvedValueOnce({ evidenceId, uploadUrl: 'https://ref.supabase.co/storage/v1/upload/sign/...' });
      const intentRes = await request(app.getHttpServer()).post('/v1/evidence/intents').send({
        tenantId: TENANT_A,
        clientEvidenceId,
        linkedType: 'inspection',
        linkedId: TEMPLATE_1,
        fileName: 'site-photo.jpg',
        mimeType: 'image/jpeg',
        bytes: 45_000,
        originalSha256: sha,
      });
      expect(intentRes.status).toBe(200);
      expect(rpc).toHaveBeenLastCalledWith(
        'evidence_create_intent',
        expect.objectContaining({
          p_tenant_id: TENANT_A,
          p_client_request_id: clientEvidenceId,
          p_file_name: 'site-photo.jpg',
          p_mime_type: 'image/jpeg',
          p_size_bytes: 45_000,
        }),
        'actor-jwt',
      );

      // 2. Confirm
      rpc.mockResolvedValueOnce({ evidenceId, status: 'confirmed' });
      const confirmRes = await request(app.getHttpServer())
        .post(`/v1/evidence/${evidenceId}/confirm`)
        .send({ tenantId: TENANT_A, sha256: sha });
      expect(confirmRes.status).toBe(200);

      // 3. Download (signs storageKey and strips storageKey from response)
      rpc.mockResolvedValueOnce({
        evidenceId,
        storageKey: `${TENANT_A}/${TEMPLATE_1}/${evidenceId}.jpg`,
        fileName: 'site-photo.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 45_000,
        sha256: sha,
        scanStatus: 'clean',
      });
      signedDownloadUrl.mockResolvedValueOnce('https://ref.supabase.co/storage/v1/object/sign/sentriq-hse-evidence/signed');
      const dlRes = await request(app.getHttpServer()).get(
        `/v1/evidence/${evidenceId}/download?tenantId=${TENANT_A}`,
      );
      expect(dlRes.status).toBe(200);
      expect(dlRes.body.url).toContain('https://ref.supabase.co/storage/v1/object/sign/');
      expect(dlRes.body.storageKey).toBeUndefined();

      // 4. Discard -> 204 No Content
      rpc.mockResolvedValueOnce(null);
      const discardRes = await request(app.getHttpServer())
        .post(`/v1/evidence/${evidenceId}/discard`)
        .send({ tenantId: TENANT_A });
      expect(discardRes.status).toBe(204);
    });
  });

  // =========================================================================
  // 6. P1 — Sync Operations Accounting (+14 vs +15)
  // =========================================================================
  describe('P1 — Sync Operations Mismatch Analysis (+14 vs +15 sync_ops accounting)', () => {
    /**
     * Simulates the DB `hse.sync_operations` table unique key `(tenant_id, client_op_id)`
     * and payload hash check inside `api.inspection_sync`.
     */
    function createSyncDbSimulator() {
      const syncOpsTable = new Map<string, { payloadHash: string; result: Record<string, unknown> }>();
      let currentRevision = 0;

      const hashOp = (op: Record<string, unknown>) => {
        const { deviceNowAtSend: _d, ...hashable } = op;
        void _d;
        return createHash('sha256').update(JSON.stringify(hashable)).digest('hex');
      };

      const rpc = jest.fn(async (_fn: string, args: { p_ops: Array<Record<string, unknown>> }) => {
        const results: Array<Record<string, unknown>> = [];
        let batchAbortedByReject = false;

        for (const op of args.p_ops) {
          const clientOpId = String(op.clientOpId).toLowerCase();
          const key = `${String(op.tenantId).toLowerCase()}:${clientOpId}`;
          const h = hashOp(op);

          const existing = syncOpsTable.get(key);
          if (existing) {
            // Replayed clientOpId: NO new row inserted into hse.sync_operations!
            if (existing.payloadHash === h) {
              results.push({ ...existing.result, clientOpId, status: 'duplicate' });
            } else {
              results.push({ clientOpId, status: 'rejected', reason: 'payload_mismatch' });
              batchAbortedByReject = true;
            }
            continue;
          }

          if (batchAbortedByReject) {
            const rej = { clientOpId, status: 'rejected', reason: 'previous_op_rejected' };
            syncOpsTable.set(key, { payloadHash: h, result: rej });
            results.push(rej);
            continue;
          }

          if (op.op === 'start') {
            currentRevision = 1;
          } else {
            if (op.expectedRevision !== currentRevision) {
              const rej = { clientOpId, status: 'rejected', reason: 'revision_conflict' };
              syncOpsTable.set(key, { payloadHash: h, result: rej });
              results.push(rej);
              batchAbortedByReject = true;
              continue;
            }
            currentRevision++;
          }

          const applied = { clientOpId, status: 'applied', revision: currentRevision };
          syncOpsTable.set(key, { payloadHash: h, result: applied });
          results.push(applied);
        }
        return { results };
      });

      return { syncOpsTable, rpc, svc: new InspectionSyncService({ rpc } as unknown as PostgrestService) };
    }

    it('explains +14 vs +15: 15 submitted sync operations where 1 op is an idempotent replay (or payload_mismatch on an existing clientOpId) inserts +14 rows in hse.sync_operations while returning 15 results', async () => {
      const sim = createSyncDbSimulator();
      const inspectionId = '11111111-2222-4333-8444-555555555555';
      const makeOpId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

      // Batch 1: 14 distinct operations (1 start + 13 answers updates) -> +14 rows in sync_ops
      const ops14 = [
        {
          clientOpId: makeOpId(1),
          op: 'start' as const,
          inspectionId,
          siteId: SITE_A1,
          templateId: TEMPLATE_1,
          title: 'Compressor Inspection',
        },
        ...Array.from({ length: 13 }, (_, idx) => ({
          clientOpId: makeOpId(idx + 2),
          op: 'answers' as const,
          inspectionId,
          expectedRevision: idx + 1,
          answers: [{ questionId: `q${idx + 1}`, value: 'yes' }],
        })),
      ];

      const res1 = await sim.svc.sync('tok', { tenantId: TENANT_A, ops: ops14 });
      expect(res1.results).toHaveLength(14);
      expect(res1.results.every((r) => r.status === 'applied')).toBe(true);
      expect(sim.syncOpsTable.size).toBe(14);

      // Operation #15: Idempotent replay of clientOpId #14 (e.g. network retry or deduplication test)
      const replayRes = await sim.svc.sync('tok', { tenantId: TENANT_A, ops: [ops14[13]] });
      expect(replayRes.results).toEqual([expect.objectContaining({ clientOpId: makeOpId(14), status: 'duplicate' })]);
      // Total operations executed = 15, but unique rows in hse.sync_operations = +14!
      expect(sim.syncOpsTable.size).toBe(14);
    });

    it('15 distinct clientOpIds with valid revision progression insert +15 rows in hse.sync_operations', async () => {
      const sim = createSyncDbSimulator();
      const inspectionId = '11111111-2222-4333-8444-666666666666';
      const makeOpId = (n: number) => `00000000-0000-4000-8000-${String(n + 100).padStart(12, '0')}`;

      const ops15 = [
        {
          clientOpId: makeOpId(1),
          op: 'start' as const,
          inspectionId,
          siteId: SITE_A1,
          templateId: TEMPLATE_1,
          title: 'Full 15-Op Run',
        },
        ...Array.from({ length: 13 }, (_, idx) => ({
          clientOpId: makeOpId(idx + 2),
          op: 'answers' as const,
          inspectionId,
          expectedRevision: idx + 1,
          answers: [{ questionId: `q${idx + 1}`, value: 'ok' }],
        })),
        {
          clientOpId: makeOpId(15),
          op: 'submit' as const,
          inspectionId,
          expectedRevision: 14,
        },
      ];

      const res = await sim.svc.sync('tok', { tenantId: TENANT_A, ops: ops15 });
      expect(res.results).toHaveLength(15);
      expect(res.results.every((r) => r.status === 'applied')).toBe(true);
      expect(sim.syncOpsTable.size).toBe(15);
    });
  });

  // =========================================================================
  // 7. P1 — Authentication Audit Logging Contract
  // =========================================================================
  describe('P1 — Authentication Audit Logging Contract (IdentityService)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('verifies tokens solely via read-only GET /auth/v1/user with the anon key and user Bearer token (never writes to auth.audit_log_entries)', async () => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ id: USER_INSP_1, email: 'insp1@sentriq.test' }),
      } as unknown as Response);

      const idSvc = new IdentityService({
        port: 3000,
        nodeEnv: 'test',
        supabaseUrl: 'https://ref.supabase.co',
        supabaseAnonKey: 'public-anon-key',
        authCacheSeconds: 0,
      });

      const user = await idSvc.verifyAccessToken('user-jwt-token');
      expect(user).toEqual({ id: USER_INSP_1, email: 'insp1@sentriq.test' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][0]).toBe('https://ref.supabase.co/auth/v1/user');
      expect(fetchSpy.mock.calls[0][1]).toMatchObject({
        headers: {
          apikey: 'public-anon-key',
          authorization: 'Bearer user-jwt-token',
        },
      });
    });
  });

  // =========================================================================
  // 8. P2 — Scheduling & Migration 069 Contract
  // =========================================================================
  describe('P2 — Scheduling Operations & Migration 069 Dependency Contract', () => {
    it('tracks all 6 scheduling database objects as migration 069 in DB_CONTRACT, applied on TEST', () => {
      const scheduleObjects = [
        'v_schedules',
        'v_occurrences',
        'schedule_create',
        'schedule_cancel',
        'schedule_reassign',
        'schedule_upgrade',
      ];
      for (const obj of scheduleObjects) {
        expect(DB_CONTRACT[obj]).toEqual(
          expect.objectContaining({
            migration: '069 (local draft)',
            status: 'on_test',
          }),
        );
      }
    });

    it('executes list, occurrences (with dueFrom/dueTo range), create, cancel, reassign, and upgrade with caller JWT', async () => {
      const select = jest.fn().mockResolvedValue([]);
      const rpc = jest.fn().mockResolvedValue({ ok: true });
      const svc = new SchedulesService({ select, rpc } as unknown as PostgrestService);

      await svc.list('tok', { tenantId: TENANT_A, siteId: SITE_A1, status: 'active', limit: 25, offset: 0 });
      expect(select).toHaveBeenLastCalledWith(
        'v_schedules',
        {
          select: '*',
          workspaceId: `eq.${TENANT_A}`,
          siteId: `eq.${SITE_A1}`,
          status: 'eq.active',
          order: 'createdAt.desc,id.desc',
          limit: '25',
          offset: '0',
        },
        'tok',
      );

      await svc.occurrences('tok', {
        tenantId: TENANT_A,
        scheduleId: TEMPLATE_1,
        overdue: true,
        dueFrom: '2026-12-01',
        dueTo: '2026-12-31',
      });
      expect(select).toHaveBeenLastCalledWith(
        'v_occurrences',
        expect.objectContaining({
          workspaceId: `eq.${TENANT_A}`,
          scheduleId: `eq.${TEMPLATE_1}`,
          overdue: 'eq.true',
          and: '(dueDate.gte.2026-12-01,dueDate.lte.2026-12-31)',
        }),
        'tok',
      );

      await svc.create('tok', {
        tenantId: TENANT_A,
        siteId: SITE_A1,
        templateId: TEMPLATE_1,
        title: 'Weekly Crane Check',
        frequency: 'weekly',
        interval: 2,
        startDate: '2026-12-10',
        timezone: 'Africa/Cairo',
        dueAfterDays: 3,
        inspectorMembershipId: MEM_INSP_1,
      });
      expect(rpc).toHaveBeenLastCalledWith(
        'schedule_create',
        expect.objectContaining({
          p_tenant_id: TENANT_A,
          p_site_id: SITE_A1,
          p_frequency: 'weekly',
          p_interval: 2,
          p_inspector_membership_id: MEM_INSP_1,
        }),
        'tok',
      );

      await svc.cancel('tok', TEMPLATE_1, { expectedRevision: 1, reason: 'Crane decommissioned' });
      expect(rpc).toHaveBeenLastCalledWith(
        'schedule_cancel',
        { p_id: TEMPLATE_1, p_expected_revision: 1, p_reason: 'Crane decommissioned' },
        'tok',
      );

      await svc.reassign('tok', TEMPLATE_1, { expectedRevision: 2, membershipId: MEM_INSP_2 });
      expect(rpc).toHaveBeenLastCalledWith(
        'schedule_reassign',
        { p_id: TEMPLATE_1, p_expected_revision: 2, p_membership_id: MEM_INSP_2 },
        'tok',
      );

      await svc.upgrade('tok', TEMPLATE_1, { expectedRevision: 3 });
      expect(rpc).toHaveBeenLastCalledWith(
        'schedule_upgrade',
        { p_id: TEMPLATE_1, p_expected_revision: 3 },
        'tok',
      );
    });
  });

  // =========================================================================
  // 9. P2 — CORS Origin Matching & Staging Environment Contract
  // =========================================================================
  describe('P2 — CORS Origin Matching & Staging Environment Contract', () => {
    it('explains why https://sentriq-landing.pages.dev is blocked on Staging when omitted from CORS_ALLOWED_ORIGINS, and verifies the exact proposed env value', () => {
      // Current Staging state: CORS_ALLOWED_ORIGINS only lists the staging UI subdomain
      const currentStagingEnv = {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        CORS_ALLOWED_ORIGINS: 'https://staging.sentriq-landing.pages.dev',
      } as unknown as NodeJS.ProcessEnv;

      expect(isAllowedOrigin('https://staging.sentriq-landing.pages.dev', currentStagingEnv)).toBe(true);
      expect(isAllowedOrigin('https://sentriq-landing.pages.dev', currentStagingEnv)).toBe(false);

      // Proposed Staging environment variable configuration: include both exact origins in CORS_ALLOWED_ORIGINS
      const proposedStagingEnv = {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        CORS_ALLOWED_ORIGINS: 'https://staging.sentriq-landing.pages.dev,https://sentriq-landing.pages.dev',
      } as unknown as NodeJS.ProcessEnv;

      expect(configuredOrigins(proposedStagingEnv)).toEqual([
        'https://staging.sentriq-landing.pages.dev',
        'https://sentriq-landing.pages.dev',
      ]);
      expect(isAllowedOrigin('https://staging.sentriq-landing.pages.dev', proposedStagingEnv)).toBe(true);
      expect(isAllowedOrigin('https://sentriq-landing.pages.dev', proposedStagingEnv)).toBe(true);

      // Verify other origins, wildcards, lookalikes, http, null, and localhost remain strictly rejected
      for (const forbidden of [
        'https://other.sentriq-landing.pages.dev',
        'https://sentriq-landing.pages.dev.evil.example',
        'http://sentriq-landing.pages.dev',
        'http://localhost:3000',
        'null',
        undefined,
      ]) {
        expect(isAllowedOrigin(forbidden, proposedStagingEnv)).toBe(false);
      }
    });
  });

  // =========================================================================
  // 10. App Config Provider Smoke Check
  // =========================================================================
  it('exports APP_CONFIG and toDbOp as expected by module consumers', () => {
    expect(APP_CONFIG).toBe('APP_CONFIG');
    expect(typeof toDbOp).toBe('function');
    expect(typeof enablePortalCors).toBe('function');
    expect(typeof ConflictException).toBe('function');
    expect(typeof ForbiddenException).toBe('function');
    expect(typeof UnprocessableEntityException).toBe('function');
    expect(typeof NotImplementedException).toBe('function');
    expect(typeof BadRequestException).toBe('function');
  });
});
