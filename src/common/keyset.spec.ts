import { encodeCursor, decodeCursor, keysetFilter, nextCursor, parseLimit, pageRequest } from './keyset';

describe('keyset paging (CONTRACT §0)', () => {
  it('limit defaults to 50 and is refused outside 1..100', () => {
    expect(parseLimit(undefined)).toBe(50);
    expect(parseLimit('1')).toBe(1);
    expect(parseLimit('100')).toBe(100);
    for (const bad of ['0', '101', '-1', 'abc', '1.5', '99999']) {
      expect(() => parseLimit(bad)).toThrow();
    }
  });

  it('a cursor round-trips its sort value and row id', () => {
    const c = encodeCursor('Plant "A", Riyadh', '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3');
    expect(decodeCursor(c)).toEqual({ value: 'Plant "A", Riyadh', id: '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3' });
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor('')).toBeNull();
  });

  it('a tampered cursor is refused before it can reach a query', () => {
    for (const bad of ['nope', 'x'.repeat(401), Buffer.from('{"v":1,"i":"x"}').toString('base64url'), Buffer.from(JSON.stringify({ v: 'a', i: 'not-a-uuid' })).toString('base64url')]) {
      expect(() => decodeCursor(bad)).toThrow();
    }
  });

  it('the continuation filter quotes the value so a comma or a quote cannot break the logical tree', () => {
    expect(keysetFilter('name', null)).toEqual({});
    expect(keysetFilter('name', { value: 'A"B,C', id: 'id-1' })).toEqual({ or: '(name.gt."A\\"B,C",and(name.eq."A\\"B,C",id.gt.id-1))' });
    expect(keysetFilter('start_date', { value: '2026-12-01', id: 'id-1' }, 'desc')).toEqual({ or: '(start_date.lt."2026-12-01",and(start_date.eq."2026-12-01",id.lt.id-1))' });
  });

  it('a full page carries the cursor of its last row; a short page ends the list', () => {
    const request = pageRequest('2', undefined);
    const A = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';
    const B = '2f52f0c1-90c1-4546-ad66-f51dc3a03635';
    const rows = [{ id: A, name: 'A' }, { id: B, name: 'B' }];
    const next = nextCursor(rows, request, 'name');
    expect(decodeCursor(next)).toEqual({ value: 'B', id: B });
    expect(nextCursor([rows[0]], request, 'name')).toBeNull();
  });
});
