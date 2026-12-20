import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findingDto } from './findings/findings.service';
import { actionSummaryDto } from './actions/actions.service';
import { inspectionSummaryDto } from './inspections/read.service';
import { formDto } from './forms/forms.service';

/**
 * CONTRACT §0: a response field carries the database's value or null. It is never filled from a different column,
 * because that invents a fact nobody stored (a severity from a priority, a raised date from a created timestamp).
 *
 * The only fallbacks allowed are two names for the SAME value:
 *  - the same field spelled snake_case or camelCase, which `field`/`pick` already accept for every column, and
 *  - the aliases listed below, each named here on purpose.
 * Adding a fallback between two different columns makes this test fail, which is the point: the rule is enforced
 * rather than remembered.
 */
const ALLOWED_ALIASES: Record<string, string[]> = {
  // The company id is the same value under the view's name and the contract's name.
  companyId: ['workspaceId', 'workspace_id', 'tenant_id', 'companyId'],
  // `title` / `description` are the English columns the portal-era views call them; the journey key is the same text.
  titleEn: ['title', 'title_en', 'titleEn'],
  descriptionEn: ['description', 'description_en', 'descriptionEn'],
  // An action's English work scope: api.hse_action_create writes it into hse.corrective_actions.description, so
  // `description` and `scope_description_en` are the same text, not a neighbour column.
  scopeDescriptionEn: ['description', 'scope_description_en', 'scopeDescriptionEn'],
};

/** snake_case, kebab and camelCase spellings of one column collapse to one key. */
const spelling = (key: string): string => key.toLowerCase().replace(/[_-]/g, '');

const MAPPER_FILES = [
  'findings/findings.service.ts',
  'actions/actions.service.ts',
  'inspections/read.service.ts',
  'forms/forms.service.ts',
];

/** Every `field(row, ...)` / `pick(row, ...)` call in the mapper files, with the keys it reads. */
function mapperReads(): Array<{ file: string; keys: string[] }> {
  const reads: Array<{ file: string; keys: string[] }> = [];
  for (const file of MAPPER_FILES) {
    const source = readFileSync(join(__dirname, file), 'utf8');
    const calls = source.matchAll(/\b(?:field|pick)(?:<[^>]*>)?\(\s*row\s*,([^)]*)\)/g);
    for (const call of calls) {
      const keys = Array.from(call[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
      if (keys.length > 0) reads.push({ file, keys });
    }
  }
  return reads;
}

describe('response mappers never fill one column from another', () => {
  it('finds the mapper reads at all, so the scan cannot pass by finding nothing', () => {
    const reads = mapperReads();
    expect(reads.length).toBeGreaterThan(40);
  });

  it('every multi-key read is one value under different spellings, or a named alias', () => {
    const offenders: string[] = [];
    for (const { file, keys } of mapperReads()) {
      if (keys.length < 2) continue;
      const sameSpelling = new Set(keys.map(spelling)).size === 1;
      const namedAlias = Object.values(ALLOWED_ALIASES).some((group) => keys.every((k) => group.includes(k)));
      if (!sameSpelling && !namedAlias) offenders.push(`${file}: ${keys.join(', ')}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the alias list is the whole list, and every entry is one value under several names', () => {
    expect(ALLOWED_ALIASES).toEqual({
      // the company id: the api views call it workspaceId, the tables call it tenant_id, the contract calls it companyId
      companyId: ['workspaceId', 'workspace_id', 'tenant_id', 'companyId'],
      // the English title and description: `title` / `description` are the columns the portal-era views use
      titleEn: ['title', 'title_en', 'titleEn'],
      descriptionEn: ['description', 'description_en', 'descriptionEn'],
      // an action's English work scope, which api.hse_action_create stores in `description`
      scopeDescriptionEn: ['description', 'scope_description_en', 'scopeDescriptionEn'],
    });
  });

  it('a column that is absent stays null instead of borrowing a neighbour', () => {
    // Each row carries only the column the old code fell back FROM; the mapped field must be null, not that value.
    const finding = findingDto({ id: 'f', priority: 'high', createdAt: '2026-12-01T00:00:00Z', inspectionId: 'i', questionId: 'q', photoRefs: ['p1'] });
    expect({ severity: finding.severity, raisedDate: finding.raisedDate, sourceInspectionId: finding.sourceInspectionId, sourceQuestionEn: finding.sourceQuestionEn, evidence: finding.evidence })
      .toEqual({ severity: null, raisedDate: null, sourceInspectionId: null, sourceQuestionEn: null, evidence: [] });
    const action = actionSummaryDto({ id: 'a', ownerId: 'u1', closureDueAt: '2026-12-20' });
    expect({ assigneeId: action.assigneeId, dueDate: action.dueDate }).toEqual({ assigneeId: null, dueDate: null });
    const inspection = inspectionSummaryDto({ id: 'i', templateVersion: 4 });
    expect(inspection.formRevision).toBeNull();
  });

  it('the two allowed aliases still resolve, because they are the same value', () => {
    expect(findingDto({ title: 'Guard missing', description: 'No guard', workspaceId: 't1' }))
      .toMatchObject({ titleEn: 'Guard missing', descriptionEn: 'No guard', companyId: 't1' });
    expect(findingDto({ titleEn: 'Guard missing', workspace_id: 't1' })).toMatchObject({ titleEn: 'Guard missing', companyId: 't1' });
    expect(formDto({ title: { en: 'Excavation', ar: 'حفر' }, workspaceId: 't1' })).toMatchObject({ titleEn: 'Excavation', titleAr: 'حفر', companyId: 't1' });
  });
});
