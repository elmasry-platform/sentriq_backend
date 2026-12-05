#!/usr/bin/env node
// Runs scripts/check-db-contract.sql against DATABASE_URL (read-only pg_catalog query)
// or performs static manifest-to-SQL verification with --static.
// Exits 0 only when every expected api view and RPC is PRESENT and VERIFIED.
// Never prints DATABASE_URL.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const sqlFile = join(rootDir, 'scripts', 'check-db-contract.sql');

if (process.argv.includes('--static')) {
  const sql = readFileSync(sqlFile, 'utf8');
  const contractTs = readFileSync(join(rootDir, 'src', 'db-contract.ts'), 'utf8');
  const sqlNames = [...sql.matchAll(/\(\s*'(?:view|rpc)'\s*,\s*'(?:backend|worker)'\s*,\s*'([a-z0-9_]+)'/g)].map((m) => m[1]);
  const tsBlock = contractTs.slice(contractTs.indexOf('export const DB_CONTRACT'), contractTs.indexOf('export const pendingDbObjects'));
  const tsNames = [...tsBlock.matchAll(/^\s{2}([a-z0-9_]+):\s*\{/gm)]
    .map((m) => m[1])
    .filter((n) => n !== 'inspection_reopen');
  const missingInSql = tsNames.filter((n) => !sqlNames.includes(n));
  const extraInSql = sqlNames.filter((n) => !tsNames.includes(n));
  console.log(`Static DB contract check: ${tsNames.length} callable objects in src/db-contract.ts, ${sqlNames.length} objects in scripts/check-db-contract.sql.`);
  if (missingInSql.length || extraInSql.length) {
    console.error('Mismatch between src/db-contract.ts and scripts/check-db-contract.sql:', { missingInSql, extraInSql });
    process.exit(1);
  }
  console.log('PASS: all callable DB_CONTRACT objects are present in scripts/check-db-contract.sql.');
  process.exit(0);
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Set it to a Postgres connection string (or pass --static for offline manifest verification) and re-run.');
  process.exit(2);
}

const out = execFileSync(
  'psql',
  [process.env.DATABASE_URL, '-v', 'ON_ERROR_STOP=1', '-At', '-F', '\t', '-f', sqlFile],
  { encoding: 'utf8' },
);

const rows = out.trim().split('\n').filter(Boolean).map((line) => {
  const [kind, caller, name, migration, status, verification, signature] = line.split('\t');
  return { kind, caller, name, migration, status, verification, signature };
});

const missing = rows.filter((r) => r.status !== 'PRESENT');
const drifted = rows.filter((r) => r.status === 'PRESENT' && r.verification !== 'VERIFIED');
for (const r of rows) {
  console.log(`${r.status.padEnd(8)} ${r.verification.padEnd(11)} ${r.caller.padEnd(8)} ${r.kind.padEnd(5)} api.${r.name}${r.signature ? `(${r.signature})` : ''}  [${r.migration}]`);
}
console.log(`\n${rows.length - missing.length}/${rows.length} present, ${missing.length} missing, ${drifted.length} signature/grant drift.`);
process.exit(missing.length || drifted.length ? 1 : 0);
