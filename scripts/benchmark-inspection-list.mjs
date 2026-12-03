#!/usr/bin/env node
/**
 * Reproducible in-memory JavaScript benchmark for Inspection List pagination strategies (P0).
 *
 * IMPORTANT — EVIDENCE CLASSIFICATION:
 *   executionEnvironment: 'IN_MEMORY_JS_MODEL_ONLY_NOT_POSTGRESQL'
 *   This script runs an in-memory JavaScript array simulation of `api.v_inspections`,
 *   `api.v_memberships`, and `api.can_list_inspections`.
 *   It does NOT execute against PostgreSQL 17.6, does NOT measure PostgreSQL query plans
 *   (`EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)`), does NOT measure `can_access_hse` or
 *   PostgreSQL RLS evaluation cost, and does NOT claim any TEST or PostgreSQL latency improvement.
 *
 * Dataset scenarios evaluated (per Instinct QA Report — 3 Dec 2026):
 *   - Row counts: 300, 450, 1012, 5000, 5061, 10000 rows in Tenant 1 (+ 500 rows in Tenant 2)
 *   - Pages: Page 1, Page 2, Deep cursor pages (Page 6, Page 10, Page 20)
 *   - Page sizes: limit = 50 and limit = 100
 *   - Personas:
 *     1. authorized_tenant (superadmin / tenant-wide read grant)
 *     2. site_scoped (grant on SITE_A1 only)
 *     3. assigned_only (mine=true, inspectorMembershipId filter)
 *     4. no_grant (can_list_inspections = false -> early exit before v_inspections query)
 */

import { performance } from 'node:perf_hooks';

const TENANT_1 = '10000000-0000-4000-8000-000000000001';
const TENANT_2 = '20000000-0000-4000-8000-000000000002';
const SITE_A1 = 'a1000000-0000-4000-8000-000000000001';
const SITE_A2 = 'a2000000-0000-4000-8000-000000000002';
const SITE_B1 = 'b1000000-0000-4000-8000-000000000001';
const TEMPLATE_1 = 'c1000000-0000-4000-8000-000000000001';

const MEMBERSHIPS_T1 = [
  'd1000000-0000-4000-8000-000000000001',
  'd1000000-0000-4000-8000-000000000002',
  'd1000000-0000-4000-8000-000000000003',
  'd1000000-0000-4000-8000-000000000004',
];
const MEMBERSHIP_T2 = 'd2000000-0000-4000-8000-000000000001';
const STATUSES = ['draft', 'submitted', 'in_review', 'approved', 'returned'];

function makeUuid(prefixHex, n) {
  return `${prefixHex}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function makeTimestamp(epochSec) {
  const iso = new Date(epochSec * 1000).toISOString();
  return iso.replace('Z', '000+00:00');
}

function buildDataset(tenant1Count) {
  const rows = [];
  const baseEpoch = Math.floor(Date.UTC(2026, 10, 1, 0, 0, 0) / 1000);
  const tieStart = Math.min(340, Math.floor(tenant1Count * 0.35));
  const tieEnd = Math.min(tieStart + 120, tenant1Count);

  for (let i = 1; i <= tenant1Count; i++) {
    let offsetSec;
    if (i > tieStart && i <= tieEnd) {
      offsetSec = 48000; // deliberate tie group Spanning >1 page
    } else {
      offsetSec = 100000 - Math.floor(i / 3);
    }
    rows.push({
      id: makeUuid('11111111', i),
      workspaceId: TENANT_1,
      siteId: Math.floor(i / 4) % 2 === 0 ? SITE_A1 : SITE_A2,
      templateId: TEMPLATE_1,
      templateVersion: 1,
      title: `T1 Inspection #${i}`,
      inspectorId: `user-${(i % 4) + 1}`,
      inspectorMembershipId: i <= 5 ? null : MEMBERSHIPS_T1[i % 4],
      status: i <= 5 ? 'draft' : STATUSES[i % STATUSES.length],
      currentStage: null,
      revision: 1,
      createdAt: makeTimestamp(baseEpoch + offsetSec - 3600),
      submittedAt: null,
      updatedAt: makeTimestamp(baseEpoch + offsetSec),
    });
  }

  for (let i = 1; i <= 500; i++) {
    rows.push({
      id: makeUuid('22222222', i),
      workspaceId: TENANT_2,
      siteId: SITE_B1,
      templateId: TEMPLATE_1,
      templateVersion: 1,
      title: `T2 Inspection #${i}`,
      inspectorId: 'user-t2',
      inspectorMembershipId: MEMBERSHIP_T2,
      status: 'submitted',
      currentStage: 'reviewer_1',
      revision: 1,
      createdAt: makeTimestamp(baseEpoch + i),
      submittedAt: makeTimestamp(baseEpoch + i + 60),
      updatedAt: makeTimestamp(baseEpoch + i + 120),
    });
  }

  rows.sort((a, b) =>
    a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0,
  );
  return rows;
}

function baseFilter(allRows, { tenantId, siteId, inspectorMembershipId }, counter) {
  return allRows.filter((r) => {
    counter.rowsExaminedInJsModel++;
    if (r.workspaceId !== tenantId) return false;
    if (siteId && r.siteId !== siteId) return false;
    if (inspectorMembershipId && r.inspectorMembershipId !== inspectorMembershipId) return false;
    return true;
  });
}

function runSplitPredicatePage(allRows, { tenantId, siteId, inspectorMembershipId, limit, cursor, canList = true, isMine = false }) {
  const counter = { rowsExaminedInJsModel: 0 };
  let simulatedPostgrestCalls = 1; // 1. api.can_list_inspections RPC
  if (!canList) {
    return { rows: [], nextCursor: null, simulatedPostgrestCalls, rowsExaminedInJsModel: 0 };
  }
  if (isMine) {
    simulatedPostgrestCalls++; // 2. api.v_memberships lookup
  }

  let rows;
  if (!cursor) {
    simulatedPostgrestCalls++; // 3. Page 1 v_inspections select
    rows = baseFilter(allRows, { tenantId, siteId, inspectorMembershipId }, counter).slice(0, limit);
  } else {
    simulatedPostgrestCalls++; // 3a. Tie-group remainder select (updatedAt = cur.t AND id < cur.i)
    const tieRows = baseFilter(allRows, { tenantId, siteId, inspectorMembershipId }, counter)
      .filter((r) => r.updatedAt === cursor.t && r.id < cursor.i)
      .slice(0, limit);
    rows = tieRows;
    if (rows.length < limit) {
      simulatedPostgrestCalls++; // 3b. Older rows select (updatedAt < cur.t)
      const older = baseFilter(allRows, { tenantId, siteId, inspectorMembershipId }, counter)
        .filter((r) => r.updatedAt < cursor.t)
        .slice(0, limit - rows.length);
      rows = rows.concat(older);
    }
  }
  const last = rows[rows.length - 1];
  const nextCursor = rows.length === limit && last ? { t: last.updatedAt, i: last.id } : null;
  return { rows, nextCursor, simulatedPostgrestCalls, rowsExaminedInJsModel: counter.rowsExaminedInJsModel };
}

function runSingleOrPage(allRows, { tenantId, siteId, inspectorMembershipId, limit, cursor, canList = true, isMine = false }) {
  const counter = { rowsExaminedInJsModel: 0 };
  let simulatedPostgrestCalls = 1;
  if (!canList) return { rows: [], nextCursor: null, simulatedPostgrestCalls, rowsExaminedInJsModel: 0 };
  if (isMine) simulatedPostgrestCalls++;
  simulatedPostgrestCalls++;
  let filtered = baseFilter(allRows, { tenantId, siteId, inspectorMembershipId }, counter);
  if (cursor) {
    filtered = filtered.filter((r) => r.updatedAt < cursor.t || (r.updatedAt === cursor.t && r.id < cursor.i));
  }
  const rows = filtered.slice(0, limit);
  const last = rows[rows.length - 1];
  const nextCursor = rows.length === limit && last ? { t: last.updatedAt, i: last.id } : null;
  return { rows, nextCursor, simulatedPostgrestCalls, rowsExaminedInJsModel: counter.rowsExaminedInJsModel };
}

function runOffsetPage(allRows, { tenantId, siteId, inspectorMembershipId, limit, pageIndex, canList = true, isMine = false }) {
  const counter = { rowsExaminedInJsModel: 0 };
  let simulatedPostgrestCalls = 1;
  if (!canList) return { rows: [], nextCursor: null, simulatedPostgrestCalls, rowsExaminedInJsModel: 0 };
  if (isMine) simulatedPostgrestCalls++;
  simulatedPostgrestCalls++;
  const offset = (pageIndex - 1) * limit;
  const rows = baseFilter(allRows, { tenantId, siteId, inspectorMembershipId }, counter).slice(offset, offset + limit);
  return { rows, nextCursor: null, simulatedPostgrestCalls, rowsExaminedInJsModel: counter.rowsExaminedInJsModel };
}

function computeStats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  const mean = sorted.reduce((acc, v) => acc + v, 0) / (sorted.length || 1);
  return {
    p50Ms: Number(p50.toFixed(4)),
    p95Ms: Number(p95.toFixed(4)),
    maxMs: Number(max.toFixed(4)),
    meanMs: Number(mean.toFixed(4)),
  };
}

function benchmarkScale(tenant1RowsCount, iterations = 60) {
  const dataset = buildDataset(tenant1RowsCount);
  const results = [];

  for (const limit of [50, 100]) {
    const maxPage = Math.max(2, Math.min(20, Math.floor(tenant1RowsCount / limit)));
    const targetPages = [...new Set([1, 2, Math.min(7, maxPage), Math.min(10, maxPage), maxPage])].sort((a, b) => a - b);

    // Pre-walk cursors for authorized_tenant
    const cursorsByPage = new Map();
    let cur = null;
    for (let p = 1; p <= maxPage; p++) {
      cursorsByPage.set(p, cur);
      const out = runSplitPredicatePage(dataset, { tenantId: TENANT_1, limit, cursor: cur });
      cur = out.nextCursor;
    }

    for (const page of targetPages) {
      const pageCursor = cursorsByPage.get(page);
      for (const [name, fn] of [
        ['split_predicate_keyset', () => runSplitPredicatePage(dataset, { tenantId: TENANT_1, limit, cursor: pageCursor })],
        ['single_or_keyset', () => runSingleOrPage(dataset, { tenantId: TENANT_1, limit, cursor: pageCursor })],
        ['offset_pagination', () => runOffsetPage(dataset, { tenantId: TENANT_1, limit, pageIndex: page })],
      ]) {
        const samples = [];
        let lastRes = null;
        for (let i = 0; i < iterations; i++) {
          const t0 = performance.now();
          lastRes = fn();
          samples.push(performance.now() - t0);
        }
        results.push({
          datasetRowsTenant1: tenant1RowsCount,
          persona: 'authorized_tenant',
          strategy: name,
          limit,
          page,
          rowsReturned: lastRes.rows.length,
          simulatedPostgrestCalls: lastRes.simulatedPostgrestCalls,
          rowsExaminedInJsModel: lastRes.rowsExaminedInJsModel,
          inMemoryJsTiming: computeStats(samples),
        });
      }
    }

    // Persona benchmarks on Page 1 and Page 2 (site_scoped, assigned_only, no_grant)
    for (const persona of [
      { name: 'site_scoped', siteId: SITE_A1, inspectorMembershipId: undefined, canList: true, isMine: false },
      { name: 'assigned_only_mine', siteId: undefined, inspectorMembershipId: MEMBERSHIPS_T1[0], canList: true, isMine: true },
      { name: 'no_grant_denied', siteId: SITE_A2, inspectorMembershipId: undefined, canList: false, isMine: false },
    ]) {
      const p1 = runSplitPredicatePage(dataset, {
        tenantId: TENANT_1,
        siteId: persona.siteId,
        inspectorMembershipId: persona.inspectorMembershipId,
        limit,
        cursor: null,
        canList: persona.canList,
        isMine: persona.isMine,
      });
      const samples = [];
      for (let i = 0; i < iterations; i++) {
        const t0 = performance.now();
        runSplitPredicatePage(dataset, {
          tenantId: TENANT_1,
          siteId: persona.siteId,
          inspectorMembershipId: persona.inspectorMembershipId,
          limit,
          cursor: null,
          canList: persona.canList,
          isMine: persona.isMine,
        });
        samples.push(performance.now() - t0);
      }
      results.push({
        datasetRowsTenant1: tenant1RowsCount,
        persona: persona.name,
        strategy: 'split_predicate_keyset',
        limit,
        page: 1,
        rowsReturned: p1.rows.length,
        simulatedPostgrestCalls: p1.simulatedPostgrestCalls,
        rowsExaminedInJsModel: p1.rowsExaminedInJsModel,
        inMemoryJsTiming: computeStats(samples),
      });
    }
  }

  return results;
}

const scales = [300, 450, 1012, 5000, 5061, 10000];
const allBenchmarks = scales.flatMap((s) => benchmarkScale(s, 50));

console.log(
  JSON.stringify(
    {
      benchmark: 'SENTRIQ Inspection List Pagination Model (IN-MEMORY JS SIMULATION ONLY — NOT POSTGRESQL)',
      executionEnvironment: 'IN_MEMORY_JS_MODEL_ONLY_NOT_POSTGRESQL',
      disclaimer:
        'Timings and rowsExaminedInJsModel reflect JavaScript array filtering and cursor mechanics only. They do NOT represent PostgreSQL EXPLAIN ANALYZE execution, shared buffer hits/reads, or RLS policy evaluation.',
      scalesEvaluated: scales,
      resultsCount: allBenchmarks.length,
      summaryByScale: scales.map((scale) => {
        const subset = allBenchmarks.filter((r) => r.datasetRowsTenant1 === scale && r.limit === 50);
        return {
          scale,
          samples: subset.map((r) => ({
            persona: r.persona,
            strategy: r.strategy,
            page: r.page,
            rowsReturned: r.rowsReturned,
            simulatedPostgrestCalls: r.simulatedPostgrestCalls,
            rowsExaminedInJsModel: r.rowsExaminedInJsModel,
            p50Ms: r.inMemoryJsTiming.p50Ms,
            p95Ms: r.inMemoryJsTiming.p95Ms,
            maxMs: r.inMemoryJsTiming.maxMs,
          })),
        };
      }),
    },
    null,
    2,
  ),
);
