import { readPage } from '../lib/page';
import { Hono } from 'hono';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AddMemberSchema, ChangeRoleSchema } from '@tact/shared';
import { boardMembers, users } from '../db/schema';
import { getOrCreateUser } from '../db/users';
import { visibleBoard } from '../db/access';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { account, input, missing, type Ctx } from '../lib/http';

export const memberRoutes = new Hono<AppEnv>();
const denied = (c: Ctx) =>
  c.json(apiError('FORBIDDEN', 'Only owners can manage board members.'), 403);

// Check authority again within the write, in case another owner revoked access.
function isOwner(boardId: string, userId: string) {
  return sql`EXISTS (SELECT 1 FROM board_members AS actor JOIN boards b ON actor.board_id=b.id
 WHERE actor.board_id=${boardId} AND actor.user_id=${userId} AND actor.role='owner' AND b.archived_at IS NULL)`;
}

memberRoutes.get('/boards/:boardId/members', async (c) => {
  const page = readPage(c);
  if (!page) return c.json(apiError('VALIDATION_ERROR', 'Invalid offset.'), 400);
  const { db, user } = await account(c);
  const boardId = c.req.param('boardId');
  if (!(await visibleBoard(db, boardId, user.id))) return missing(c);
  return c.json(
    page.take(await db
      .select({ id: users.id, email: users.email, role: boardMembers.role })
      .from(boardMembers)
      .innerJoin(users, eq(users.id, boardMembers.userId))
      .where(eq(boardMembers.boardId, boardId))
      .orderBy(asc(users.email)).limit(page.limit).offset(page.offset)),
  );
});

memberRoutes.post('/boards/:boardId/members', async (c) => {
  const { db, user } = await account(c);
  const boardId = c.req.param('boardId');
  const board = await visibleBoard(db, boardId, user.id);
  if (!board) return missing(c);
  if (board.role !== 'owner') return denied(c);
  const body = await input(c, AddMemberSchema);
  if (!body.ok) return body.response;
  const { email, role } = body.value;
  // A shared address may not have signed in through Access yet.
  const invitee = await getOrCreateUser(db, email);
  const added = await db.get<{ user_id: string }>(sql`
  INSERT INTO board_members (board_id,user_id,role,created_at)
  SELECT ${boardId},${invitee.id},${role},${new Date().toISOString()}
  WHERE ${isOwner(boardId, user.id)}
  ON CONFLICT(board_id,user_id) DO NOTHING RETURNING user_id`);
  if (!added)
    return c.json(
      apiError('CONFLICT', 'Membership already exists or permissions changed.'),
      409,
    );
  return c.json({ id: invitee.id, email, role }, 201);
});

memberRoutes.on(
  ['PATCH', 'DELETE'],
  '/boards/:boardId/members/:userId',
  async (c) => {
    const { db, user } = await account(c);
    const { boardId, userId } = c.req.param();
    const board = await visibleBoard(db, boardId, user.id);
    if (!board) return missing(c);
    const leaving = c.req.method === 'DELETE' && user.id === userId;
    if (!leaving && board.role !== 'owner') return denied(c);
    const membership = and(
      eq(boardMembers.boardId, boardId),
      eq(boardMembers.userId, userId),
    );
    const [existing] = await db
      .select({ role: boardMembers.role })
      .from(boardMembers)
      .where(membership);
    if (!existing) return missing(c);
    const where = and(
      membership,
      leaving ? undefined : isOwner(boardId, user.id),
    );
    let changed;
    if (c.req.method === 'DELETE') {
      [changed] = await db.delete(boardMembers).where(where).returning();
    } else {
      const body = await input(c, ChangeRoleSchema);
      if (!body.ok) return body.response;
      [changed] = await db
        .update(boardMembers)
        .set(body.value)
        .where(where)
        .returning();
    }
    if (!changed)
      return c.json(
        apiError(
          'CONFLICT',
          existing.role === 'owner'
            ? 'A board needs at least one owner.'
            : 'Board permissions changed.',
        ),
        409,
      );
    return c.body(null, 204);
  },
);
