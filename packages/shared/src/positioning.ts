export const POSITION_STEP = 1024;

export function positionBetween(
  previous: number | null,
  next: number | null,
): number {
  if (next === null) {
    const tail = previous ?? 0;
    const appended = tail + POSITION_STEP;
    // At 2^63 the fixed step can round away. Keep in sync with nextPositionSql.
    if (appended > tail) return appended;
    return Math.min(Number.MAX_VALUE, tail + Math.abs(tail) * Number.EPSILON);
  }
  if (previous === null) return next > 0 ? next / 2 : next - POSITION_STEP;
  const midpoint = previous + (next - previous) / 2;
  return Number.isFinite(midpoint) ? midpoint : previous / 2 + next / 2;
}

export function needsRebalance(
  previous: number | null,
  next: number | null,
): boolean {
  const value = positionBetween(previous, next);
  return (
    !Number.isFinite(value) ||
    (previous !== null && value <= previous) ||
    (next !== null && value >= next)
  );
}
