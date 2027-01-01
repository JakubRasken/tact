import { createId } from '../lib/createId';
import { NEXT_CARD_TIMESTAMP_SQL, nextCardTimestamp } from '../db/cardVersion';
import { readPage } from '../lib/page';
import { chunk } from '../lib/chunk';
import { Hono } from 'hono';
import {
  and,
  asc,
  eq,
  exists,
  gt,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import {
  CopyCardInputSchema,
  CreateCardInputSchema,
  MoveCardInputSchema,
  UpdateCardInputSchema,
} from '@tact/shared';
import { cardDetail, toCard } from '../db/details';
import { getDb } from '../db/client';
import { getOrCreateUser } from '../db/users';
import { visibleCard, visibleList, visibleListQuery } from '../db/access';
import {
  attachments,
  boardMembers,
  boards,
  cardLabels,
  cardMembers,
  cards,
  checklistItems,
  checklists,
  lists,
} from '../db/schema';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { missing, readJson, validationError } from '../lib/http';
import { applyRebalance, computePlacement, nextPositionSql, planInsertion } from '../lib/order';
import { SAFE_IMAGE_TYPES } from './attachments';

export const cardRoutes = new Hono<AppEnv>();

cardRoutes.post('/lists/:listId/cards', async (c) => {
  const listId = c.req.param('listId');

  const body = await readJson(c);
  if (!body.ok) {
    return body.response;
  }
  const parsed = CreateCardInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const list = await visibleList(db, listId, user.id);
  if (!list) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);

  // Read the tail in the INSERT so simultaneous appends cannot pick the same slot.
  const nextPosition = db
    .select({ value: nextPositionSql(cards.position) })
    .from(cards)
    .where(and(eq(cards.listId, listId), isNull(cards.archivedAt)));

  const id = await createId('cards', user.id, listId, parsed.data);
  const now = new Date().toISOString();
  const description = parsed.data.description ?? '';

  let [inserted] = await db
    .insert(cards)
    .select(sql`
      SELECT ${id}, ${listId}, ${parsed.data.title}, ${description},
             NULL, NULL, 0, NULL, NULL, NULL,
             (${nextPosition}), ${now}, ${now}, NULL
      WHERE EXISTS ${visibleListQuery(db, listId, user.id)}
    `)
    .onConflictDoNothing({ target: cards.id })
    .returning();
  if (!inserted && parsed.data.requestId) {
    [inserted] = await db
      .select()
      .from(cards)
      .where(and(
        eq(cards.id, id),
        eq(cards.listId, listId),
        exists(visibleListQuery(db, listId, user.id)),
      ));
  }
  if (!inserted) return missing(c);
  return c.json(toCard(inserted), 201);
});

cardRoutes.get('/cards/:id', async (c) => {
  const page = readPage(c);
  if (!page) return c.json(apiError('VALIDATION_ERROR', 'Invalid offset.'), 400);
  const cardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const result = await visibleCard(db, cardId, user.id);
  if (!result) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);
  const { card } = result;

  return c.json(await cardDetail(db, card, result.boardId, page), 200);
});

cardRoutes.patch('/cards/:id', async (c) => {
  const cardId = c.req.param('id');

  const body = await readJson(c);
  if (!body.ok) {
    return body.response;
  }
  const parsed = UpdateCardInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const result = await visibleCard(db, cardId, user.id);
  if (!result) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);
  const now = new Date().toISOString();

  // Two writes can share a millisecond, including on a frozen Worker clock.
  const updatedAt = nextCardTimestamp(now);
  const { expectedUpdatedAt } = parsed.data;
  const writable = and(
    eq(cards.id, cardId),
    isNull(cards.archivedAt),
    expectedUpdatedAt ? eq(cards.updatedAt, expectedUpdatedAt) : undefined,
  );
  async function failedWrite() {
    const current = await visibleCard(db, cardId, user.id);
    if (!current) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);
    if (expectedUpdatedAt && current.card.updatedAt !== expectedUpdatedAt) {
      return c.json({
        ...apiError('CONFLICT', 'Card changed. Review the latest version.'),
        current: toCard(current.card),
      }, 409);
    }
    return c.json(apiError('VALIDATION_ERROR', 'Choose a member of this board.'), 400);
  }

  if (parsed.data.archived) {
    const [archived] = await db
      .update(cards)
      .set({ archivedAt: now, updatedAt })
      .where(writable)
      .returning({ id: cards.id });
    if (!archived) return failedWrite();
    return c.body(null, 204);
  }

  const {
    title,
    description,
    startDate,
    dueDate,
    assigneeId,
    completed,
    coverColor,
    coverAttachmentId,
  } = parsed.data;

  if (coverAttachmentId) {
    const [att] = await db
      .select({ id: attachments.id, contentType: attachments.contentType })
      .from(attachments)
      .where(
        and(
          eq(attachments.id, coverAttachmentId),
          eq(attachments.cardId, cardId),
        ),
      );
    if (!att) {
      return c.json(
        apiError('VALIDATION_ERROR', 'Choose an attachment on this card.'),
        400,
      );
    }
    if (!SAFE_IMAGE_TYPES.has(att.contentType)) {
      return c.json(
        apiError('VALIDATION_ERROR', 'Cover attachments must be images.'),
        400,
      );
    }
  }

  // Check membership in the write so a concurrent removal can't leave a stale assignee.
  const member = assigneeId
    ? exists(
        db
          .select({ id: boardMembers.userId })
          .from(boardMembers)
          .where(
            and(
              eq(boardMembers.boardId, result.boardId),
              eq(boardMembers.userId, assigneeId),
            ),
          ),
      )
    : undefined;
  const changes = {
    title,
    description,
    startDate,
    dueDate,
    assigneeId,
    completed,
    coverColor,
    coverAttachmentId,
    updatedAt,
  };

  const condition = and(writable, member);
  const update = db.update(cards).set(changes).where(condition).returning();
  let updated: typeof cards.$inferSelect | undefined;
  if (assigneeId === undefined) {
    [updated] = await update;
  } else {
    // All statements in the atomic batch must see the same pre-update version.
    const eligible = db.select({ id: cards.id }).from(cards).where(condition);
    const clear = db.delete(cardMembers).where(and(
      eq(cardMembers.cardId, cardId),
      exists(eligible),
    ));
    if (assigneeId === null) {
      const [, [row]] = await db.batch([clear, update]);
      updated = row;
    } else {
      const assign = db.insert(cardMembers).select(
        db.select({ cardId: cards.id, userId: sql<string>`${assigneeId}`.as('user_id') })
          .from(cards).where(condition),
      );
      const [, , [row]] = await db.batch([clear, assign, update]);
      updated = row;
    }
  }
  if (!updated) return failedWrite();

  return c.json(toCard(updated), 200);
});

cardRoutes.on(
  ['PUT', 'DELETE'],
  '/cards/:cardId/members/:userId',
  async (c) => {
    const { cardId, userId } = c.req.param();
    const db = getDb(c.env);
    const user = await getOrCreateUser(db, c.get('email'));
    const found = await visibleCard(db, cardId, user.id);
    if (!found) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);

    const now = new Date().toISOString();
    if (c.req.method === 'PUT') {
      // Check board membership atomically inside the write transaction so a
      // concurrent member removal cannot leave a non-member assigned.
      const [, check] = await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO card_members (card_id, user_id)
           SELECT ?, bm.user_id
           FROM board_members bm
           JOIN cards c ON c.id = ?
           JOIN lists l ON l.id = c.list_id AND l.board_id = bm.board_id
           JOIN boards b ON b.id = bm.board_id
           WHERE bm.board_id = ?
             AND bm.user_id = ?
             AND c.archived_at IS NULL
             AND l.archived_at IS NULL
             AND b.archived_at IS NULL
           ON CONFLICT(card_id, user_id) DO NOTHING`,
        ).bind(cardId, cardId, found.boardId, userId),
        c.env.DB.prepare(
          `SELECT 1 AS ok
           FROM card_members cm
           JOIN board_members bm
             ON bm.board_id = ? AND bm.user_id = cm.user_id
           WHERE cm.card_id = ? AND cm.user_id = ?`,
        ).bind(found.boardId, cardId, userId),
        c.env.DB.prepare(
          `UPDATE cards
           SET assignee_id = (
             SELECT cm.user_id
             FROM card_members cm
             JOIN board_members bm
               ON bm.board_id = ? AND bm.user_id = cm.user_id
             WHERE cm.card_id = ?
             LIMIT 1
           ),
           updated_at = ${NEXT_CARD_TIMESTAMP_SQL}
           WHERE id = ?
             AND EXISTS (
               SELECT 1 FROM board_members bm
               WHERE bm.board_id = ? AND bm.user_id = ?
             )`,
        ).bind(found.boardId, cardId, now, cardId, found.boardId, userId),
      ]);
      if (!check.results.length) {
        return c.json(
          apiError('VALIDATION_ERROR', 'Choose a member of this board.'),
          400,
        );
      }
    } else {
      await c.env.DB.batch([
        c.env.DB.prepare(
          `DELETE FROM card_members WHERE card_id = ? AND user_id = ?`,
        ).bind(cardId, userId),
        c.env.DB.prepare(
          `UPDATE cards
           SET assignee_id = (
             SELECT cm.user_id
             FROM card_members cm
             JOIN board_members bm
               ON bm.board_id = ? AND bm.user_id = cm.user_id
             WHERE cm.card_id = ?
             LIMIT 1
           ),
           updated_at = ${NEXT_CARD_TIMESTAMP_SQL}
           WHERE id = ?`,
        ).bind(found.boardId, cardId, now, cardId),
      ]);
    }

    return c.body(null, 204);
  },
);

cardRoutes.post('/cards/:id/restore', async (c) => {
  const cardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const [found] = await db
    .select({
      card: cards,
      boardId: lists.boardId,
    })
    .from(cards)
    .innerJoin(lists, eq(lists.id, cards.listId))
    .innerJoin(boards, eq(boards.id, lists.boardId))
    .innerJoin(
      boardMembers,
      and(
        eq(boardMembers.boardId, boards.id),
        eq(boardMembers.userId, user.id),
        isNull(boards.archivedAt),
      ),
    )
    .where(and(eq(cards.id, cardId), isNotNull(cards.archivedAt)));

  if (!found) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);

  const now = new Date().toISOString();
  const [[restored]] = await db.batch([
    db
      .update(cards)
      .set({
        archivedAt: null,
        position: sql`CASE
          WHEN EXISTS (
            SELECT 1 FROM cards AS other
            WHERE other.list_id = ${cards.listId}
              AND other.archived_at IS NULL
              AND other.id <> ${cards.id}
              AND other.position = ${cards.position}
          )
          THEN (
            SELECT ${nextPositionSql(sql.raw('other.position'))}
            FROM cards AS other
            WHERE other.list_id = ${cards.listId}
              AND other.archived_at IS NULL
              AND other.id <> ${cards.id}
          )
          ELSE ${cards.position}
        END`,
        updatedAt: nextCardTimestamp(now),
      })
      .where(and(eq(cards.id, cardId), isNotNull(cards.archivedAt)))
      .returning(),
    db
      .update(lists)
      .set({
        archivedAt: null,
        position: sql`CASE
          WHEN EXISTS (
            SELECT 1 FROM lists AS other
            WHERE other.board_id = ${lists.boardId}
              AND other.archived_at IS NULL
              AND other.id <> ${lists.id}
              AND other.position = ${lists.position}
          )
          THEN (
            SELECT ${nextPositionSql(sql.raw('other.position'))}
            FROM lists AS other
            WHERE other.board_id = ${lists.boardId}
              AND other.archived_at IS NULL
              AND other.id <> ${lists.id}
          )
          ELSE ${lists.position}
        END`,
        updatedAt: now,
      })
      .where(and(eq(lists.id, found.card.listId), isNotNull(lists.archivedAt))),
  ]);

  if (!restored) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);
  return c.json(toCard(restored), 200);
});

cardRoutes.post('/cards/:id/copy', async (c) => {
  const cardId = c.req.param('id');
  const body = await readJson(c, true);
  if (!body.ok) return body.response;
  const parsed = CopyCardInputSchema.safeParse(body.value);
  if (!parsed.success) return validationError(c, parsed.error);

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const found = await visibleCard(db, cardId, user.id);
  if (!found) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);

  const targetListId = parsed.data.listId ?? found.card.listId;
  const targetList = await visibleList(db, targetListId, user.id);
  if (!targetList)
    return c.json(apiError('NOT_FOUND', 'Target list not found.'), 404);
  if (targetList.boardId !== found.boardId) {
    return c.json(
      apiError('CONFLICT', 'Cards cannot be copied across boards.'),
      409,
    );
  }

  const [srcLabels, srcMembers, srcGroups, srcItems] = await db.batch([
    db.select().from(cardLabels).where(eq(cardLabels.cardId, cardId)),
    db.select().from(cardMembers).where(eq(cardMembers.cardId, cardId)),
    db
      .select()
      .from(checklists)
      .where(eq(checklists.cardId, cardId))
      .orderBy(asc(checklists.position), asc(checklists.id)),
    db
      .select()
      .from(checklistItems)
      .where(eq(checklistItems.cardId, cardId))
      .orderBy(asc(checklistItems.position), asc(checklistItems.id)),
  ]);

  const nextPosition = db
    .select({ value: nextPositionSql(cards.position) })
    .from(cards)
    .where(and(eq(cards.listId, targetListId), isNull(cards.archivedAt)));

  const newCardId = crypto.randomUUID();
  const title = parsed.data.title ?? `${found.card.title} (Copy)`.slice(0, 200);
  const now = new Date().toISOString();

  const groupIdMap = new Map<string, string>();
  type BatchOp = Parameters<typeof db.batch>[0][number];
  const writes: BatchOp[] = [
    db
      .insert(cards)
      .values({
        id: newCardId,
        listId: targetListId,
        title,
        description: found.card.description,
        startDate: found.card.startDate,
        dueDate: found.card.dueDate,
        completed: false,
        assigneeId: found.card.assigneeId,
        coverColor: found.card.coverColor,
        coverAttachmentId: null,
        position: sql`(${nextPosition})`,
        createdAt: now,
        updatedAt: now,
      })
      .returning(),
  ];

  // Keep each multi-row insert under D1's 100 bound parameters.
  for (const batch of chunk(srcLabels, 45)) {
    writes.push(db.insert(cardLabels).values(
      batch.map(({ labelId }) => ({ cardId: newCardId, labelId })),
    ));
  }
  for (const batch of chunk(srcMembers, 45)) {
    writes.push(db.insert(cardMembers).values(
      batch.map(({ userId }) => ({ cardId: newCardId, userId })),
    ));
  }
  for (const batch of chunk(srcGroups, 24)) {
    const groups = batch.map(({ id, title, position }) => {
      const nextId = crypto.randomUUID();
      groupIdMap.set(id, nextId);
      return { id: nextId, cardId: newCardId, title, position };
    });
    writes.push(db.insert(checklists).values(groups));
  }
  for (const batch of chunk(srcItems, 16)) {
    const items = batch.map((item) => ({
      id: crypto.randomUUID(),
      cardId: newCardId,
      checklistId: item.checklistId
        ? (groupIdMap.get(item.checklistId) ?? null)
        : null,
      title: item.title,
      completed: item.completed,
      position: item.position,
    }));
    writes.push(db.insert(checklistItems).values(items));
  }

  if (srcMembers.length > 0 || found.card.assigneeId) {
    writes.push(
      db.delete(cardMembers).where(
        and(
          eq(cardMembers.cardId, newCardId),
          notExists(
            db
              .select({ id: boardMembers.userId })
              .from(boardMembers)
              .where(
                and(
                  eq(boardMembers.boardId, found.boardId),
                  eq(boardMembers.userId, cardMembers.userId),
                ),
              ),
          ),
        ),
      ),
      db
        .update(cards)
        .set({
          assigneeId: sql`(SELECT cm.user_id FROM card_members cm WHERE cm.card_id = ${cards.id} LIMIT 1)`,
        })
        .where(
          and(
            eq(cards.id, newCardId),
            isNotNull(cards.assigneeId),
            notExists(
              db
                .select({ id: boardMembers.userId })
                .from(boardMembers)
                .where(
                  and(
                    eq(boardMembers.boardId, found.boardId),
                    eq(boardMembers.userId, cards.assigneeId),
                  ),
                ),
            ),
          ),
        ),
    );
  }

  const batchResults = await db.batch(writes as [BatchOp, ...BatchOp[]]);
  const [inserted] = batchResults[0] as Array<typeof cards.$inferSelect>;
  const [copied] = await db.select().from(cards).where(eq(cards.id, newCardId));

  return c.json(toCard(copied ?? inserted), 201);
});

cardRoutes.patch('/cards/:id/move', async (c) => {
  const cardId = c.req.param('id');

  const body = await readJson(c);
  if (!body.ok) {
    return body.response;
  }
  const parsed = MoveCardInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const result = await visibleCard(db, cardId, user.id);
  if (!result) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);
  const { card } = result;

  const targetList = await visibleList(db, parsed.data.listId, user.id);
  if (!targetList) {
    return c.json(apiError('NOT_FOUND', 'Target list not found.'), 404);
  }
  if (targetList.boardId !== result.boardId) {
    return c.json(
      apiError('CONFLICT', 'Cards cannot be moved across boards.'),
      409,
    );
  }

  const siblings = await db
    .select({ id: cards.id, position: cards.position })
    .from(cards)
    .where(
      and(
        eq(cards.listId, targetList.id),
        isNull(cards.archivedAt),
        ne(cards.id, card.id),
      ),
    )
    .orderBy(asc(cards.position), asc(cards.id));

  const plan = planInsertion(
    siblings,
    parsed.data.previousCardId,
    parsed.data.nextCardId,
  );
  if (!plan.ok) {
    return c.json(
      apiError('CONFLICT', 'This board changed. Try moving again.'),
      409,
    );
  }

  const previous = siblings[plan.insertIndex - 1];
  const next = siblings[plan.insertIndex];
  const placement = computePlacement(siblings, plan.insertIndex);
  const now = new Date().toISOString();

  const unchanged = and(
    eq(cards.id, card.id),
    eq(cards.listId, card.listId),
    eq(cards.position, card.position),
    isNull(cards.archivedAt),
  );
  const changes = {
    listId: targetList.id,
    position: placement.position,
    updatedAt: nextCardTimestamp(now),
  };
  if (placement.rebalanced.length === 0) {
    // Reject if either list or board was archived, either neighbor moved, or
    // any active sibling entered the requested gap before this UPDATE.
    const activeTarget = db
      .select({ id: lists.id })
      .from(lists)
      .innerJoin(boards, eq(boards.id, lists.boardId))
      .where(
        and(
          eq(lists.id, targetList.id),
          eq(lists.boardId, result.boardId),
          isNull(lists.archivedAt),
          isNull(boards.archivedAt),
        ),
      );
    const activeSource =
      card.listId === targetList.id
        ? undefined
        : exists(
            db
              .select({ id: lists.id })
              .from(lists)
              .where(
                and(
                  eq(lists.id, card.listId),
                  eq(lists.boardId, result.boardId),
                  isNull(lists.archivedAt),
                ),
              ),
          );
    const hasPrevious = previous
      ? exists(
          db
            .select({ id: cards.id })
            .from(cards)
            .where(
              and(
                eq(cards.id, previous.id),
                eq(cards.listId, targetList.id),
                eq(cards.position, previous.position),
                isNull(cards.archivedAt),
              ),
            ),
        )
      : undefined;
    const hasNext = next
      ? exists(
          db
            .select({ id: cards.id })
            .from(cards)
            .where(
              and(
                eq(cards.id, next.id),
                eq(cards.listId, targetList.id),
                eq(cards.position, next.position),
                isNull(cards.archivedAt),
              ),
            ),
        )
      : undefined;
    const occupied = db
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.listId, targetList.id),
          isNull(cards.archivedAt),
          ne(cards.id, card.id),
          previous
            ? or(
                gt(cards.position, previous.position),
                and(
                  eq(cards.position, previous.position),
                  gt(cards.id, previous.id),
                ),
              )
            : undefined,
          next
            ? or(
                lt(cards.position, next.position),
                and(
                  eq(cards.position, next.position),
                  lt(cards.id, next.id),
                ),
              )
            : undefined,
        ),
      );
    const [moved] = await db
      .update(cards)
      .set(changes)
      .where(
        and(
          unchanged,
          exists(activeTarget),
          activeSource,
          hasPrevious,
          hasNext,
          notExists(occupied),
        ),
      )
      .returning();
    if (!moved)
      return c.json(
        apiError('CONFLICT', 'This board changed. Try moving again.'),
        409,
      );
    return c.json(toCard(moved), 200);
  } else {
    const moved = await applyRebalance(
      c.env.DB, 'cards', card, card.listId, targetList.id, siblings, placement, now,
    );
    if (!moved)
      return c.json(
        apiError('CONFLICT', 'This board changed. Try moving again.'),
        409,
      );
  }

  // Never attach a fresh version to the pre-move snapshot of editable fields.
  const current = await visibleCard(db, cardId, user.id);
  if (!current) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);
  return c.json(toCard(current.card), 200);
});
