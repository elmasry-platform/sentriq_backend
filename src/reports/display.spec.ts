import { companyHomeView, dueBucketOf, hseOverviewView } from './display';

describe('display copy: nothing English-only reaches a screen', () => {
  it('buckets the day count the database sends, with the boundaries exact', () => {
    expect(dueBucketOf(-9)).toBe('overdue');
    expect(dueBucketOf(-1)).toBe('overdue');
    expect(dueBucketOf(0)).toBe('today');
    expect(dueBucketOf(1)).toBe('in_days');
    expect(dueBucketOf(3)).toBe('in_days');
  });

  it('answers null rather than a guess when there is no day count', () => {
    expect(dueBucketOf(null)).toBeNull();
    expect(dueBucketOf(undefined)).toBeNull();
    expect(dueBucketOf('later')).toBeNull();
  });

  it('passes dueDate and daysUntilDue through and adds the bucket, dropping any label', () => {
    const view = hseOverviewView({
      asOfDate: '2026-12-15',
      interventionQueue: [
        { type: 'action', code: 'ACT-101', dueDate: '2026-12-06', daysUntilDue: -9, route: '/hse/actions/a1' },
        { type: 'action', code: 'ACT-102', dueDate: '2026-12-15', daysUntilDue: 0, route: '/hse/actions/a2' },
        { type: 'action', code: 'ACT-103', dueDate: '2026-12-18', daysUntilDue: 3, route: '/hse/actions/a3', dueLabel: 'stale' },
      ],
    }) as { interventionQueue: Record<string, unknown>[] };
    expect(view.interventionQueue).toEqual([
      { type: 'action', code: 'ACT-101', dueDate: '2026-12-06', daysUntilDue: -9, route: '/hse/actions/a1', dueBucket: 'overdue' },
      { type: 'action', code: 'ACT-102', dueDate: '2026-12-15', daysUntilDue: 0, route: '/hse/actions/a2', dueBucket: 'today' },
      { type: 'action', code: 'ACT-103', dueDate: '2026-12-18', daysUntilDue: 3, route: '/hse/actions/a3', dueBucket: 'in_days' },
    ]);
  });

  it('carries the person the database resolved, and nulls when it resolved none', () => {
    const view = companyHomeView({
      activity: [
        { id: 'a1', timestamp: 't', actorName: 'Nour Samir', actorInitials: 'NS', actorRole: 'hse_reviewer', category: 'inspection', summaryEn: 'Inspection submitted', summaryAr: 'تم إرسال تفتيش', targetRoute: '/hse/inspections', recordCode: null },
        { id: 'a2', timestamp: 't', actorName: null, actorInitials: null, actorRole: null, category: 'site', summaryEn: 'Site created', summaryAr: 'تم إنشاء موقع', targetRoute: '/company/sites', recordCode: null },
      ],
    }) as { activity: Record<string, unknown>[] };
    expect(view.activity[0]).toEqual({
      id: 'a1', timestamp: 't', actorName: 'Nour Samir', actorInitials: 'NS', actorRole: 'hse_reviewer',
      category: 'inspection', summaryEn: 'Inspection submitted', summaryAr: 'تم إرسال تفتيش', targetRoute: '/hse/inspections',
    });
    // No person resolves: the name stays null and the action text is never borrowed as one.
    expect(view.activity[1]).toMatchObject({ actorName: null, actorInitials: null, actorRole: null, summaryEn: 'Site created' });
    expect(view.activity[0]).not.toHaveProperty('recordCode');
  });

  it('falls back to the English sentence when the database sent no Arabic, rather than inventing one', () => {
    const view = companyHomeView({ activity: [{ id: 'a2', summaryEn: 'Site created' }] }) as { activity: Record<string, unknown>[] };
    expect(view.activity[0]).toMatchObject({ summaryEn: 'Site created', summaryAr: 'Site created' });
  });

  it('leaves the readiness steps alone: they already carry both languages and a state key', () => {
    const steps = [{ key: 'sites', titleEn: 'Sites', titleAr: 'المواقع', detailEn: '3 operational sites', detailAr: '3 موقع تشغيلي', status: 'complete', ctaEn: 'Add site', ctaAr: 'إضافة موقع', route: '/company/sites' }];
    expect((companyHomeView({ readiness: { steps } }) as { readiness: unknown }).readiness).toEqual({ steps });
  });

  it('survives a payload with no lists at all', () => {
    expect((hseOverviewView({ asOfDate: '2026-12-15' }) as { interventionQueue: unknown[] }).interventionQueue).toEqual([]);
    expect((companyHomeView({}) as { activity: unknown[] }).activity).toEqual([]);
  });
});
