import { inspectionStatus, withInspectionStatus, withInspectionStatuses } from './inspection-status';

describe('the inspection status on the wire (CONTRACT §5.2, the database superset ruling)', () => {
  it('submitted and approved serialise as completed', () => {
    expect(inspectionStatus('submitted')).toBe('completed');
    expect(inspectionStatus('approved')).toBe('completed');
  });

  it('the journey values pass through unchanged', () => {
    for (const v of ['queued', 'in_progress', 'completed']) expect(inspectionStatus(v)).toBe(v);
  });

  it('an unknown value is not rewritten into a lie', () => {
    expect(inspectionStatus('returned')).toBe('returned');
    expect(inspectionStatus(undefined)).toBeUndefined();
  });

  it('a row keeps every other field and only its status changes', () => {
    const row = { id: 'i1', status: 'submitted', title: 'Bay 4 walkthrough', revision: 2 };
    expect(withInspectionStatus(row)).toEqual({ id: 'i1', status: 'completed', title: 'Bay 4 walkthrough', revision: 2 });
    expect(row.status).toBe('submitted');
    expect(withInspectionStatus({ id: 'i2' })).toEqual({ id: 'i2' });
    expect(withInspectionStatuses([{ status: 'approved' }, { status: 'queued' }])).toEqual([{ status: 'completed' }, { status: 'queued' }]);
  });
});
