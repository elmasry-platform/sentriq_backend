import { companyHomeView, dueOf, hseOverviewView } from './display';

describe('display copy: nothing English-only reaches a screen', () => {
  it('turns each of the three due sentences into a bucket, a day count and a date', () => {
    expect(dueOf('Overdue 9d', '2026-12-15')).toEqual({ dueBucket: 'overdue', dueInDays: -9, dueDate: '2026-12-06' });
    expect(dueOf('Due today', '2026-12-15')).toEqual({ dueBucket: 'today', dueInDays: 0, dueDate: '2026-12-15' });
    expect(dueOf('Due in 3d', '2026-12-15')).toEqual({ dueBucket: 'in_days', dueInDays: 3, dueDate: '2026-12-18' });
  });

  it('crosses a month boundary without drifting', () => {
    expect(dueOf('Due in 3d', '2026-12-30')).toMatchObject({ dueDate: '2027-01-02' });
  });

  it('answers nulls rather than guessing when the sentence is not one it knows', () => {
    expect(dueOf('Due whenever', '2026-12-15')).toEqual({ dueBucket: null, dueInDays: null, dueDate: null });
    expect(dueOf(undefined, '2026-12-15')).toEqual({ dueBucket: null, dueInDays: null, dueDate: null });
    expect(dueOf('Due in 3d', null)).toMatchObject({ dueBucket: 'in_days', dueInDays: 3, dueDate: null });
  });

  it('drops the queue item label and keeps every other field', () => {
    const view = hseOverviewView({
      asOfDate: '2026-12-15',
      interventionQueue: [{ type: 'action', code: 'ACT-101', dueLabel: 'Due in 3d', route: '/hse/actions/a1' }],
    }) as { interventionQueue: unknown[] };
    expect(view.interventionQueue).toEqual([{ type: 'action', code: 'ACT-101', route: '/hse/actions/a1', dueBucket: 'in_days', dueInDays: 3, dueDate: '2026-12-18' }]);
  });

  it('sends the activity action in both languages and drops the fields the database mislabels', () => {
    const view = companyHomeView({
      activity: [{ id: 'a1', timestamp: 't', actorName: 'Inspection submitted', actorInitials: 'IN', category: 'inspection', summaryEn: 'Inspection submitted', summaryAr: 'تم إرسال تفتيش', targetRoute: '/hse/inspections', recordCode: null }],
    }) as { activity: unknown[] };
    expect(view.activity).toEqual([
      { id: 'a1', timestamp: 't', category: 'inspection', summaryEn: 'Inspection submitted', summaryAr: 'تم إرسال تفتيش', actionEn: 'Inspection submitted', actionAr: 'تم إرسال تفتيش', targetRoute: '/hse/inspections' },
    ]);
  });

  it('falls back to the English sentence when the database sent no Arabic, rather than inventing one', () => {
    const view = companyHomeView({ activity: [{ id: 'a2', summaryEn: 'Site created' }] }) as { activity: Record<string, unknown>[] };
    expect(view.activity[0]).toMatchObject({ actionEn: 'Site created', actionAr: 'Site created' });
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
