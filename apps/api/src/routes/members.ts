import { readPage } from '../lib/page';
import { Hono } from 'hono';
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { AddMemberSchema, ChangeRoleSchema } from '@tact/shared';
import type { Db } from '../db/client';
import {
  boardMembers,
  boards,
  cardMembers,
  cards,
  lists,
  users,
} from '../db/schema';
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

function activeBoard(db: Db, boardId: string) {
  return exists(
    db
      .select({ id: boards.id })
      .from(boards)
      .where(and(eq(boards.id, boardId), isNull(boards.archivedAt))),
  );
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
      leaving ? activeBoard(db, boardId) : isOwner(boardId, user.id),
    );
    let changed;
    if (c.req.method === 'DELETE') {
      // Guard follow-up cleanup with NOT EXISTS on membership so an ignored
      // delete (e.g. last-owner trigger or lost authority) leaves all rows intact.
      const removed = notExists(
        db
          .select({ userId: boardMembers.userId })
          .from(boardMembers)
          .where(membership),
      );
      const boardListIds = db
        .select({ id: lists.id })
        .from(lists)
        .where(eq(lists.boardId, boardId));
      const boardCardIds = db
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(lists, eq(lists.id, cards.listId))
        .where(eq(lists.boardId, boardId));
      const remainingAssignees = db
        .select({ userId: cardMembers.userId })
        .from(cardMembers)
        .innerJoin(
          boardMembers,
          and(
            eq(boardMembers.boardId, boardId),
            eq(boardMembers.userId, cardMembers.userId),
          ),
        )
        .where(eq(cardMembers.cardId, cards.id));

      const [[deleted]] = await db.batch([
        db.delete(boardMembers).where(where).returning(),
        db.delete(cardMembers).where(
          and(
            eq(cardMembers.userId, userId),
            inArray(cardMembers.cardId, boardCardIds),
            removed,
          ),
        ),
        // Keep legacy cards.assignee_id aligned with remaining card_members on
        // this board (clear_assignments clears it to NULL without promoting a
        // remaining assignee).
        db
          .update(cards)
          .set({
            assigneeId: sql`(
              SELECT cm.user_id
              FROM card_members cm
              JOIN board_members bm
                ON bm.board_id = ${boardId} AND bm.user_id = cm.user_id
              WHERE cm.card_id = ${cards.id}
              ORDER BY cm.user_id ASC
              LIMIT 1
            )`,
          })
          .where(
            and(
              inArray(cards.listId, boardListIds),
              removed,
              or(
                eq(cards.assigneeId, userId),
                and(isNull(cards.assigneeId), exists(remainingAssignees)),
              ),
            ),
          ),
      ]);
      changed = deleted;
    } else {
      const body = await input(c, ChangeRoleSchema);
      if (!body.ok) return body.response;
      [changed] = await db
        .update(boardMembers)
        .set(body.value)
        .where(where)
        .returning();
    }
    if (!changed) {
      if (leaving && !(await visibleBoard(db, boardId, user.id))) {
        return missing(c);
      }
      return c.json(
        apiError(
          'CONFLICT',
          existing.role === 'owner'
            ? 'A board needs at least one owner.'
            : 'Board permissions changed.',
        ),
        409,
      );
    }
    return c.body(null, 204);
  },
);
