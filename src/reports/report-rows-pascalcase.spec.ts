/**
 * The exports read api.report_rows, which answers with SPEC S22's own PascalCase column names. Every mapper in
 * journey.service.ts reads camelCase, and for a while nothing bridged the two: the download was a header row with
 * every cell blank, no finding code anywhere. These cases pin the bridge.
 */
import { JourneyReportsService } from './journey.service';

function serviceReturning(rows: Record<string, unknown>[]) {
  const pg = { rpcSingle: jest.fn().mockResolvedValue(rows) };
  return new JourneyReportsService(pg as never);
}

describe('the CSV exports read the database row shape', () => {
  it('fills a findings row that arrives in the database spelling', async () => {
    const svc = serviceReturning([
      {
        TenantCode: 'TEN-991C4017', FindingCode: 'FND-104', Title: 'Guard rail missing', Severity: 'high',
        Status: 'open', Site: 'QA Site 1', Owner: 'QA E2E Assignee', SourceInspection: 'INS-2026-1128',
        SourceQuestion: 'Q-12', RaisedDate: '2026-12-01', DueDate: '2026-12-15',
      },
    ]);
    const csv = await svc.csv('tok', 't', 'findings');
    expect(csv).toContain('FND-104');
    expect(csv).toContain('Guard rail missing');
    expect(csv).toContain('TEN-991C4017');
    expect(csv).toContain('INS-2026-1128');
    expect(csv.trim().split('\r\n')).toHaveLength(2);
  });

  it('fills an inspections row that arrives in the database spelling', async () => {
    const svc = serviceReturning([
      {
        TenantCode: 'TEN-991C4017', InspectionCode: 'INS-2026-1128', Title: 'Weekly walk', FormCode: 'FRM-103',
        FormRevision: 3, Site: 'QA Site 1', Inspector: 'QA Inspector', Status: 'submitted',
        InDueStartedCohort: true, Date: '2026-12-01',
      },
    ]);
    const csv = await svc.csv('tok', 't', 'inspections');
    expect(csv).toContain('INS-2026-1128');
    expect(csv).toContain('FRM-103');
    expect(csv).toContain('yes');
  });

  it('fills an actions row that arrives in the database spelling', async () => {
    const svc = serviceReturning([
      {
        TenantCode: 'TEN-991C4017', ActionCode: 'ACT-100', Title: 'Replace guard', Priority: 'high',
        Status: 'open', Site: 'QA Site 1', Assignee: 'QA E2E Assignee', IndependentReviewer: 'QA E2E Reviewer',
        SourceFinding: 'FND-104', SourceInspection: 'INS-2026-1128', DueDate: '2026-12-20',
      },
    ]);
    const csv = await svc.csv('tok', 't', 'actions');
    expect(csv).toContain('ACT-100');
    expect(csv).toContain('QA E2E Reviewer');
  });

  it('still reads camelCase rows, which is what the existing fixtures answer', async () => {
    const svc = serviceReturning([{ tenantCode: 'TEN-1', findingCode: 'FND-1', title: 't', status: 'open' }]);
    expect(await svc.csv('tok', 't', 'findings')).toContain('FND-1');
  });
});
