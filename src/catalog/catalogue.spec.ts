import { createHash } from 'crypto';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { authorizeKey, CAPABILITY_KEY_MAP, PLATFORM_CAPABILITY_KEY } from '../common/capability.guard';
import { MODULE_KEYS } from '../platform/dto';

/**
 * The acceptance test for capability display names: every capability key and every module key this API provides must
 * have an Arabic name in the database catalogue.
 *
 * The keys are enumerated from the code itself - the route declarations, the guard's mapping table and the module list
 * the routes validate against - never from a hand-written list, so a new capability cannot arrive without being checked.
 * They are compared against `test/fixtures/catalog_snapshot.json`, a verbatim copy of the database's own catalogue
 * artifact (`supabase/catalog/catalog_snapshot.json`, generated there from `api.catalog_snapshot()`), not against a
 * translation file. `test/fixtures/catalog_snapshot.provenance.json` records where the copy came from, and
 * `scripts/catalogue-snapshot.mjs` refreshes it.
 */

const FIXTURE = join(__dirname, '..', '..', 'test', 'fixtures', 'catalog_snapshot.json');
const PROVENANCE = join(__dirname, '..', '..', 'test', 'fixtures', 'catalog_snapshot.provenance.json');

interface CatalogueEntry {
  key: string;
  moduleKey?: string | null;
  labelEn?: string | null;
  labelAr?: string | null;
}

interface Snapshot {
  capabilities: CatalogueEntry[];
  modules: CatalogueEntry[];
  features: CatalogueEntry[];
}

interface Provenance {
  repo: string;
  ref: string | null;
  path: string;
  sha256: string;
  counts: { capabilities: number; modules: number; features: number };
}

const fixtureBytes = readFileSync(FIXTURE);
const snapshot = JSON.parse(fixtureBytes.toString('utf8')) as Snapshot;
const provenance = JSON.parse(readFileSync(PROVENANCE, 'utf8')) as Provenance;

/** Every capability key the backend asks the database about, with the files that declare it. */
function referencedCapabilityKeys(): Map<string, Set<string>> {
  const keys = new Map<string, Set<string>>();
  const add = (key: string, from: string) => {
    const files = keys.get(key) ?? new Set<string>();
    files.add(from);
    keys.set(key, files);
  };
  // The guard's table is itself a declaration: every key in it is a capability this API can send.
  for (const key of Object.values(CAPABILITY_KEY_MAP)) add(key, 'src/common/capability.guard.ts (CAPABILITY_KEY_MAP)');

  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return walk(p);
      return p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
    });

  // Walk src/ itself: the decorators live in the controllers, not in this directory.
  for (const path of walk(join(__dirname, '..'))) {
    const text = readFileSync(path, 'utf8');
    const rel = path.slice(path.indexOf('src/'));
    // The route a capability guards, so a failure names the endpoint and not only the file.
    const prefix = /@Controller\(\s*'([^']*)'/.exec(text)?.[1] ?? '';
    const routes = [...text.matchAll(/@(Get|Post|Put|Patch|Delete)\(\s*(?:'([^']*)')?/g)].map((m) => ({
      at: m.index ?? 0,
      label: `${m[1].toUpperCase()} /${[prefix, m[2] ?? ''].filter(Boolean).join('/')}`,
    }));
    const routeFor = (at: number) => {
      const before = routes.filter((r) => r.at < at).pop();
      return before ? `${before.label} (${rel})` : `${rel} (no route decorator)`;
    };
    for (const m of text.matchAll(/@RequireCapability\(\s*'([a-z_0-9]+)'/g)) add(authorizeKey(m[1]), routeFor(m.index ?? 0));
    for (const platformRoute of text.matchAll(/@RequirePlatformOperator\(/g)) {
      if (platformRoute) add(authorizeKey(PLATFORM_CAPABILITY_KEY), routeFor(platformRoute.index ?? 0));
    }
  }
  return keys;
}

const ARABIC = /[\u0600-\u06FF]/;
const capabilityKeys = referencedCapabilityKeys();
const catalogueCapabilities = new Map(snapshot.capabilities.map((c) => [c.key, c]));
const catalogueModules = new Map(snapshot.modules.map((m) => [m.key, m]));

describe('every capability and module key the API provides has an Arabic name in the catalogue', () => {
  it('the fixture is the database artifact, and it has not drifted from its provenance', () => {
    expect(provenance.repo).toBe('elmasry-platform/sentriq');
    expect(provenance.path).toBe('supabase/catalog/catalog_snapshot.json');
    expect(provenance.ref).toMatch(/^[0-9a-f]{7,40}$/);
    const actual = createHash('sha256').update(fixtureBytes).digest('hex');
    // A hand-edited fixture fails here: the recorded hash covers the exact bytes the database published.
    expect({ recorded: provenance.sha256, actual }).toEqual({ recorded: provenance.sha256, actual: provenance.sha256 });
    // A truncated fixture would otherwise pass the per-key checks by having fewer keys to check.
    expect(provenance.counts).toEqual({
      capabilities: snapshot.capabilities.length,
      modules: snapshot.modules.length,
      features: snapshot.features.length,
    });
    expect(provenance.counts).toEqual({ capabilities: 44, modules: 8, features: 1 });
  });

  it('enumerates the keys from the routes and the guard map, not from a list', () => {
    // 18 contract keys in the guard's map, one of them the platform key the operator routes declare.
    expect(capabilityKeys.size).toBe(new Set(Object.values(CAPABILITY_KEY_MAP)).size);
    expect(capabilityKeys.size).toBeGreaterThanOrEqual(18);
  });

  it('every capability key this API references has a non-empty Arabic name', () => {
    const failures: string[] = [];
    for (const [key, files] of [...capabilityKeys].sort(([a], [b]) => a.localeCompare(b))) {
      const entry = catalogueCapabilities.get(key);
      const where = [...files].sort().join(', ');
      if (!entry) failures.push(`${key} is missing from the catalogue fixture (needed by ${where})`);
      else if (!entry.labelAr || !entry.labelAr.trim()) failures.push(`${key} has no Arabic name in the catalogue (needed by ${where})`);
      else if (!ARABIC.test(entry.labelAr)) failures.push(`${key} has a Latin-only "Arabic" name "${entry.labelAr}" (needed by ${where})`);
    }
    expect(failures).toEqual([]);
  });

  it('every module key the routes validate against has a non-empty Arabic name', () => {
    const failures = MODULE_KEYS.filter((key) => {
      const entry = catalogueModules.get(key);
      return !entry || !entry.labelAr || !ARABIC.test(entry.labelAr);
    }).map((key) => `${key} has no Arabic name in the catalogue (module list in src/platform/dto.ts)`);
    expect(failures).toEqual([]);
    // Every module the catalogue carries is one this API accepts, so the two vocabularies cannot drift apart.
    expect([...catalogueModules.keys()].sort()).toEqual([...MODULE_KEYS].sort());
  });

  it('every key the guard map sends is one the catalogue knows', () => {
    for (const key of new Set(Object.values(CAPABILITY_KEY_MAP))) {
      expect({ key, known: catalogueCapabilities.has(key) }).toEqual({ key, known: true });
    }
  });
});
