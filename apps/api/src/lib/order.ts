import { sql, type SQLWrapper } from 'drizzle-orm';
import { needsRebalance, positionBetween, POSITION_STEP } from '@tact/shared';

// Mirror positionBetween(tail, null) without reading the tail outside INSERT.
export function nextPositionSql(column: SQLWrapper) {
  const tail = sql`coalesce(max(${column}), 0)`;
  return sql<number>`CASE WHEN ${tail} + ${POSITION_STEP} > ${tail}
    THEN ${tail} + ${POSITION_STEP}
    ELSE min(${Number.MAX_VALUE}, ${tail} + abs(${tail}) * ${Number.EPSILON}) END`;
}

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
    const minGap =
      Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right ?? 0)) * 2;
    const slots = end - index + 2;
    const gap =
      right === undefined
        ? Math.max(POSITION_STEP, minGap)
        : Number.isFinite(right - left)
          ? (right - left) / slots
          : right / slots - left / slots;
    if (!Number.isFinite(gap) || gap < minGap) continue;
    const position = left + gap;
    const rebalanced = siblings.slice(index, end).map((row, offset) => ({
      id: row.id,
      position: left + gap * (offset + 2),
    }));
    const ordered = [position, ...rebalanced.map((row) => row.position)];
    const valid =
      ordered.every(Number.isFinite) &&
      (previous === null || ordered[0] > previous) &&
      ordered.every((value, i) => i === 0 || value > ordered[i - 1]) &&
      (right === undefined || ordered[ordered.length - 1] < right);
    if (!valid) continue;
    return { position, rebalanced };
  }
  throw new RangeError('Position outside supported range');
}

// A batch of independent UPDATEs can shift siblings even when the moving row
// no longer matches. UPDATE FROM selects the entire write set before writing.
// Bind the snapshots as JSON to stay below D1's parameter limit.
export async function applyRebalance(
  db: D1Database,
  table: 'cards' | 'lists',
  source: Sibling,
  sourceParent: string,
  targetParent: string,
  siblings: readonly Sibling[],
  placement: ReturnType<typeof computePlacement>,
  now: string,
) {
  const parent = table === 'cards' ? 'list_id' : 'board_id';
  const updatedAt =
    table === 'cards'
      ? `max(?, coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', cards.updated_at, '+0.001 seconds'), ''))`
      : '?';
  const activeTarget =
    table === 'cards'
      ? `EXISTS (
           SELECT 1 FROM lists AS target_list
           JOIN lists AS source_list
             ON source_list.id = ?
            AND source_list.board_id = target_list.board_id
           JOIN boards AS target_board ON target_board.id = target_list.board_id
           WHERE target_list.id = ?
             AND source_list.archived_at IS NULL
             AND target_list.archived_at IS NULL
             AND target_board.archived_at IS NULL
         )`
      : `EXISTS (
           SELECT 1 FROM boards AS target_board
           WHERE target_board.id = ?
             AND target_board.archived_at IS NULL
         )`;
  const writes = [{ id: source.id, position: placement.position }, ...placement.rebalanced];
  const result = await db.prepare(`
    UPDATE ${table}
    SET ${parent} = ?, position = json_extract(plan.value, '$.position'), updated_at = ${updatedAt}
    FROM json_each(?) AS plan
    WHERE ${table}.id = json_extract(plan.value, '$.id')
      AND ${activeTarget}
      AND EXISTS (
        SELECT 1 FROM ${table} AS moving
        WHERE moving.id = ? AND moving.${parent} = ?
          AND moving.position = ? AND moving.archived_at IS NULL
      )
      AND (SELECT count(*) FROM ${table} AS current
           WHERE current.${parent} = ? AND current.archived_at IS NULL AND current.id <> ?) = ?
      AND NOT EXISTS (
        SELECT 1 FROM json_each(?) AS expected
        LEFT JOIN ${table} AS actual ON actual.id = json_extract(expected.value, '$.id')
          AND actual.position = json_extract(expected.value, '$.position')
          AND actual.${parent} = ? AND actual.archived_at IS NULL
        WHERE actual.id IS NULL
      )
  `).bind(
    targetParent, now, JSON.stringify(writes),
    ...(table === 'cards' ? [sourceParent, targetParent] : [targetParent]),
    source.id, sourceParent, source.position,
    targetParent, source.id, siblings.length,
    JSON.stringify(siblings), targetParent,
  ).run();
  return result.meta.changes === writes.length;
}
