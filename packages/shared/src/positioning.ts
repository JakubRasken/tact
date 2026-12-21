export const POSITION_STEP = 1024;

export function positionBetween(
  previous: number | null,
  next: number | null,
): number {
  if (next === null) return (previous ?? 0) + POSITION_STEP;
  if (previous === null) return next > 0 ? next / 2 : next - POSITION_STEP;
  return previous + (next - previous) / 2;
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
