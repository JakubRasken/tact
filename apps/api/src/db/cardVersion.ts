import { sql } from 'drizzle-orm';
import { cards } from './schema';

// Advance each card independently even when multiple writes share a millisecond.
export function nextCardTimestamp(now: string) {
  return sql`max(${now}, coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', ${cards.updatedAt}, '+0.001 seconds'), ''))`;
}
