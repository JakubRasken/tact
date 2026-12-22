import { describe, expect, it } from 'vitest';
import { needsRebalance, POSITION_STEP, positionBetween } from '@tact/shared';
import { computePlacement, planInsertion } from '../apps/api/src/lib/order';

type Sibling = { id: string; position: number };

const sibling = (id: string, position: number): Sibling => ({ id, position });

describe('positionBetween', () => {
  it('interpolates between surrounding positions', () => {
    expect(positionBetween(100, 300)).toBe(200);
    expect(positionBetween(-300, -100)).toBe(-200);
    expect(positionBetween(0, 1024)).toBe(512);
  });

  it('places the first item in an empty list', () => {
    expect(POSITION_STEP).toBe(1024);
    expect(positionBetween(null, null)).toBe(POSITION_STEP);
  });

  it('inserts before the first item', () => {
    expect(positionBetween(null, 1024)).toBe(512);
    expect(positionBetween(null, 512)).toBe(256);
    expect(positionBetween(null, 0)).toBe(-1024);
    expect(positionBetween(null, -1024)).toBe(-2048);
  });

  it('appends after the last item', () => {
    expect(positionBetween(1024, null)).toBe(2048);
    expect(positionBetween(0, null)).toBe(1024);
    expect(positionBetween(-1024, null)).toBe(0);
  });

  it('loses the midpoint between adjacent floats', () => {
    const lower = 1;
    const upper = 1 + Number.EPSILON;
    const midpoint = positionBetween(lower, upper);

    expect(midpoint).toBe(lower);
    expect(midpoint <= lower).toBe(true);
    expect(needsRebalance(lower, upper)).toBe(true);
  });

  it('saturates when appending beyond finite precision', () => {
    expect(positionBetween(Number.MAX_VALUE, null)).toBe(Number.MAX_VALUE);
    expect(needsRebalance(Number.MAX_VALUE, null)).toBe(true);
  });
});

describe('needsRebalance', () => {
  it('is false when the midpoint fits strictly between neighbors', () => {
    expect(needsRebalance(100, 300)).toBe(false);
    expect(needsRebalance(null, 1024)).toBe(false);
    expect(needsRebalance(1024, null)).toBe(false);
    expect(needsRebalance(null, null)).toBe(false);
    expect(needsRebalance(0, null)).toBe(false);
  });

  it('is true when the computed position cannot sit strictly inside', () => {
    expect(needsRebalance(1024, 1024)).toBe(true);
    expect(needsRebalance(0, 0)).toBe(true);
    expect(needsRebalance(300, 100)).toBe(true);
    expect(needsRebalance(1, 1 + Number.EPSILON)).toBe(true);
  });

  it('is true for non-finite destinations', () => {
    expect(needsRebalance(Number.NaN, null)).toBe(true);
    expect(needsRebalance(Number.POSITIVE_INFINITY, null)).toBe(true);
  });
});

describe('planInsertion', () => {
  it('prepends to an empty list', () => {
    expect(planInsertion([], null, null)).toEqual({ ok: true, insertIndex: 0 });
  });

  it('inserts between matching neighbors', () => {
    const list = [sibling('a', 0), sibling('b', 1000), sibling('c', 2000)];

    expect(planInsertion(list, 'a', 'b')).toEqual({ ok: true, insertIndex: 1 });
    expect(planInsertion(list, 'b', 'c')).toEqual({ ok: true, insertIndex: 2 });
  });

  it('prepends before the current first sibling', () => {
    const list = [sibling('a', 0), sibling('b', 1000)];

    expect(planInsertion(list, null, 'a')).toEqual({
      ok: true,
      insertIndex: 0,
    });
  });

  it('appends after the current last sibling', () => {
    const list = [sibling('a', 0), sibling('b', 1000)];

    expect(planInsertion(list, 'b', null)).toEqual({
      ok: true,
      insertIndex: 2,
    });
    expect(planInsertion([sibling('a', 0)], 'a', null)).toEqual({
      ok: true,
      insertIndex: 1,
    });
  });

  it('rejects stale previous neighbors', () => {
    const list = [sibling('a', 0), sibling('b', 1000)];

    expect(planInsertion(list, 'missing', null)).toEqual({ ok: false });
    expect(planInsertion(list, 'missing', 'b')).toEqual({ ok: false });
    expect(planInsertion(list, 'missing', 'a')).toEqual({ ok: false });
    expect(planInsertion([], 'a', null)).toEqual({ ok: false });
  });

  it('rejects stale next neighbors', () => {
    const list = [sibling('a', 0), sibling('b', 1000), sibling('c', 2000)];

    expect(planInsertion(list, 'a', 'c')).toEqual({ ok: false });
    expect(planInsertion(list, 'b', null)).toEqual({ ok: false });
    expect(planInsertion(list, null, 'b')).toEqual({ ok: false });
    expect(planInsertion(list, null, null)).toEqual({ ok: false });
    expect(planInsertion(list, 'b', 'missing')).toEqual({ ok: false });
  });
});

describe('computePlacement', () => {
  it('places between neighbors without rebalancing', () => {
    expect(computePlacement([sibling('a', 100), sibling('b', 300)], 1)).toEqual(
      {
        position: 200,
        rebalanced: [],
      },
    );
  });

  it('handles prepend, append, and empty lists', () => {
    expect(computePlacement([sibling('b', 1024)], 0)).toEqual({
      position: 512,
      rebalanced: [],
    });
    expect(computePlacement([sibling('a', 1024)], 1)).toEqual({
      position: 2048,
      rebalanced: [],
    });
    expect(computePlacement([], 0)).toEqual({
      position: 1024,
      rebalanced: [],
    });
  });

  it('treats zero as a concrete neighbor rather than null', () => {
    expect(computePlacement([sibling('b', 0)], 0)).toEqual({
      position: -1024,
      rebalanced: [],
    });
  });

  it('rebalances only the congested stretch to the right', () => {
    expect(
      computePlacement(
        [
          sibling('a', 0),
          sibling('b', 0),
          sibling('c', 9000),
          sibling('d', 20000),
        ],
        1,
      ),
    ).toEqual({
      position: 3000,
      rebalanced: [{ id: 'b', position: 6000 }],
    });
  });

  it('treats zero as a neighbor when the next position is also zero', () => {
    expect(computePlacement([sibling('a', 0), sibling('b', 0)], 1)).toEqual({
      position: 1024,
      rebalanced: [{ id: 'b', position: 2048 }],
    });
  });

  it('widens the trailing sibling when there is no right anchor', () => {
    expect(
      computePlacement([sibling('a', 1024), sibling('b', 1024)], 1),
    ).toEqual({
      position: 2048,
      rebalanced: [{ id: 'b', position: 3072 }],
    });
  });

  it('rebalances neighbors closer than machine precision', () => {
    expect(
      computePlacement(
        [sibling('a', 1), sibling('b', 1 + Number.EPSILON), sibling('c', 3001)],
        1,
      ),
    ).toEqual({
      position: 1001,
      rebalanced: [{ id: 'b', position: 2001 }],
    });
  });

  it('extends the rebalance stretch when the next anchor is also too dense', () => {
    expect(
      computePlacement(
        [
          sibling('a', 1),
          sibling('b', 1 + Number.EPSILON),
          sibling('c', 1 + 2 * Number.EPSILON),
        ],
        1,
      ),
    ).toEqual({
      position: 1025,
      rebalanced: [
        { id: 'b', position: 2049 },
        { id: 'c', position: 3073 },
      ],
    });
  });

  it('throws when precision leaves no room at the end of the list', () => {
    expect(() => computePlacement([sibling('a', Number.MAX_VALUE)], 1)).toThrow(
      RangeError,
    );
  });
});
