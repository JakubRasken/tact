import { sql } from 'drizzle-orm';
import { cards } from './schema';

// Raw SQL expression for monotonic card timestamp advancement in D1 statements
// that do not use Drizzle's query builder. coalesce(..., '') prevents SQLite's
// scalar max() from yielding NULL if a legacy row has a non-ISO timestamp.
export const NEXT_CARD_TIMESTAMP_SQL =
  "max(?, coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', cards.updated_at, '+0.001 seconds'), ''))";

// Advance each card independently even when multiple writes share a millisecond.
export function nextCardTimestamp(now: string) {
  return sql`max(${now}, coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', ${cards.updatedAt}, '+0.001 seconds'), ''))`;
}
