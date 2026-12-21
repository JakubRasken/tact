import { needsRebalance, positionBetween, POSITION_STEP } from '@tact/shared';

interface Sibling {
  id: string;
  position: number;
}

// Siblings are ordered, excluding the moving row. Both neighbors must still
// meet at the requested gap, including null at either end.
export function planInsertion(
  siblings: readonly Sibling[],
  previousId: string | null,
  nextId: string | null,
) {
  const index =
    previousId === null
      ? 0
      : siblings.findIndex((item) => item.id === previousId) + 1;
  if (
    (previousId !== null && index === 0) ||
    (siblings[index]?.id ?? null) !== nextId
  )
    return { ok: false } as const;
  return { ok: true, insertIndex: index } as const;
}

export function computePlacement(siblings: readonly Sibling[], index: number) {
  const previous = siblings[index - 1]?.position ?? null;
  const next = siblings[index]?.position ?? null;
  if (!needsRebalance(previous, next)) {
    return {
      position: positionBetween(previous, next),
      rebalanced: [] as Sibling[],
    };
  }

  // At machine precision, widen just the congested stretch to the right.
  // Leave the rest of the list and every other list untouched.
  const left = previous ?? 0;
  for (let end = index + 1; end <= siblings.length; end++) {
    const right = siblings[end]?.position;
    const gap =
      right === undefined ? POSITION_STEP : (right - left) / (end - index + 2);
    if (
      gap <
      Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right ?? 0)) * 2
    )
      continue;
    return {
      position: left + gap,
      rebalanced: siblings
        .slice(index, end)
        .map((row, offset) => ({
          id: row.id,
          position: left + gap * (offset + 2),
        })),
    };
  }
  throw new RangeError('Position outside supported range');
}
