import { eq } from 'drizzle-orm';
import type { User } from '@tact/shared';
import type { Db } from './client';
import { users } from './schema';

/**
 * Resolve the account for an authenticated email, creating it on first use.
 * Safe under concurrent requests thanks to the unique email index plus
 * `onConflictDoNothing`.
 */
export async function getOrCreateUser(db: Db, email: string): Promise<User> {
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  let row = existing[0];

  if (!row) {
    const inserted = await db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email,
        createdAt: new Date().toISOString(),
      })
      .onConflictDoNothing()
      .returning();
    row =
      inserted[0] ??
      (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
  }

  if (!row) {
    throw new Error('Unable to load account.');
  }

  return { id: row.id, email: row.email, createdAt: row.createdAt };
}
