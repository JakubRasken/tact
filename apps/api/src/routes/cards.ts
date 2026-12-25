import { Hono } from 'hono';
import {
  and,
  asc,
  eq,
  exists,
  isNotNull,
  isNull,
  ne,
  notExists,
  sql,
} from 'drizzle-orm';
import {
  CopyCardInputSchema,
  CreateCardInputSchema,
  MoveCardInputSchema,
  POSITION_STEP,
  UpdateCardInputSchema,
} from '@tact/shared';
import { cardDetail, toCard } from '../db/details';
import { getDb } from '../db/client';
import { getOrCreateUser } from '../db/users';
import { visibleCard, visibleList } from '../db/access';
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
import { readJson, validationError } from '../lib/http';
import { computePlacement, planInsertion } from '../lib/order';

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
  const tail = db
    .select({ value: sql<number>`coalesce(max(${cards.position}), 0)` })
    .from(cards)
    .where(and(eq(cards.listId, listId), isNull(cards.archivedAt)));

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const description = parsed.data.description ?? '';

  const [inserted] = await db
    .insert(cards)
    .values({
      id,
      listId,
      title: parsed.data.title,
      description,
      position: sql`(${tail}) + ${POSITION_STEP}`,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return c.json(toCard(inserted), 201);
});

cardRoutes.get('/cards/:id', async (c) => {
  const cardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const result = await visibleCard(db, cardId, user.id);
  if (!result) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);
  const { card } = result;

  return c.json(await cardDetail(db, card, result.boardId), 200);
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

  if (parsed.data.archived) {
    await db
      .update(cards)
      .set({ archivedAt: now, updatedAt: now })
      .where(eq(cards.id, cardId));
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
      .select({ id: attachments.id })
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
  const [updated] = await db
    .update(cards)
    .set({
      title,
      description,
      startDate,
      dueDate,
      assigneeId,
      completed,
      coverColor,
      coverAttachmentId,
      updatedAt: now,
    })
    .where(and(eq(cards.id, cardId), member))
    .returning();
  if (!updated)
    return c.json(
      apiError('VALIDATION_ERROR', 'Choose a member of this board.'),
      400,
    );

  // Keep card_members in sync when legacy single assigneeId is updated.
  if (assigneeId !== undefined) {
    if (assigneeId === null) {
      await db.delete(cardMembers).where(eq(cardMembers.cardId, cardId));
    } else {
      await db.batch([
        db.delete(cardMembers).where(eq(cardMembers.cardId, cardId)),
        db
          .insert(cardMembers)
          .values({ cardId, userId: assigneeId })
          .onConflictDoNothing(),
      ]);
    }
  }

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

    if (c.req.method === 'PUT') {
      const [member] = await db
        .select({ userId: boardMembers.userId })
        .from(boardMembers)
        .where(
          and(
            eq(boardMembers.boardId, found.boardId),
            eq(boardMembers.userId, userId),
          ),
        );
      if (!member) {
        return c.json(
          apiError('VALIDATION_ERROR', 'Choose a member of this board.'),
          400,
        );
      }
      await db
        .insert(cardMembers)
        .values({ cardId, userId })
        .onConflictDoNothing();
    } else {
      await db
        .delete(cardMembers)
        .where(
          and(eq(cardMembers.cardId, cardId), eq(cardMembers.userId, userId)),
        );
    }

    // Keep legacy primary assigneeId synced to the first assigned member.
    const remaining = await db
      .select({ userId: cardMembers.userId })
      .from(cardMembers)
      .where(eq(cardMembers.cardId, cardId))
      .limit(1);
    const primary = remaining[0]?.userId ?? null;
    await db
      .update(cards)
      .set({ assigneeId: primary, updatedAt: new Date().toISOString() })
      .where(eq(cards.id, cardId));

    return c.body(null, 204);
  },
);

cardRoutes.post('/cards/:id/restore', async (c) => {
  const cardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const [found] = await db
    .select({ card: cards, listArchivedAt: lists.archivedAt })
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
  type BatchOp = Parameters<typeof db.batch>[0][number];
  const writes: BatchOp[] = [
    db
      .update(cards)
      .set({ archivedAt: null, updatedAt: now })
      .where(eq(cards.id, cardId)),
  ];
  if (found.listArchivedAt) {
    writes.push(
      db
        .update(lists)
        .set({ archivedAt: null, updatedAt: now })
        .where(eq(lists.id, found.card.listId)),
    );
  }
  await db.batch(writes as [BatchOp, ...BatchOp[]]);

  return c.json(toCard({ ...found.card, archivedAt: null }), 200);
});

cardRoutes.post('/cards/:id/copy', async (c) => {
  const cardId = c.req.param('id');
  const rawBody = await c.req.text();
  let parsedData: { title?: string; listId?: string } = {};
  if (rawBody.trim()) {
    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      return c.json(apiError('VALIDATION_ERROR', 'Invalid JSON body.'), 400);
    }
    const parsed = CopyCardInputSchema.safeParse(json);
    if (!parsed.success) return validationError(c, parsed.error);
    parsedData = parsed.data;
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const found = await visibleCard(db, cardId, user.id);
  if (!found) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);

  const targetListId = parsedData.listId ?? found.card.listId;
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
      .orderBy(asc(checklists.position)),
    db
      .select()
      .from(checklistItems)
      .where(eq(checklistItems.cardId, cardId))
      .orderBy(asc(checklistItems.position)),
  ]);

  const tail = db
    .select({ value: sql<number>`coalesce(max(${cards.position}), 0)` })
    .from(cards)
    .where(and(eq(cards.listId, targetListId), isNull(cards.archivedAt)));

  const newCardId = crypto.randomUUID();
  const title = parsedData.title ?? `${found.card.title} (Copy)`.slice(0, 200);
  const now = new Date().toISOString();

  const [inserted] = await db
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
      position: sql`(${tail}) + ${POSITION_STEP}`,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const groupIdMap = new Map<string, string>();
  type BatchOp = Parameters<typeof db.batch>[0][number];
  const writes: BatchOp[] = [];

  for (const lbl of srcLabels) {
    writes.push(
      db.insert(cardLabels).values({ cardId: newCardId, labelId: lbl.labelId }),
    );
  }
  for (const mem of srcMembers) {
    writes.push(
      db.insert(cardMembers).values({ cardId: newCardId, userId: mem.userId }),
    );
  }
  for (const grp of srcGroups) {
    const nextGroupId = crypto.randomUUID();
    groupIdMap.set(grp.id, nextGroupId);
    writes.push(
      db.insert(checklists).values({
        id: nextGroupId,
        cardId: newCardId,
        title: grp.title,
        position: grp.position,
      }),
    );
  }
  for (const item of srcItems) {
    writes.push(
      db.insert(checklistItems).values({
        id: crypto.randomUUID(),
        cardId: newCardId,
        checklistId: item.checklistId
          ? (groupIdMap.get(item.checklistId) ?? null)
          : null,
        title: item.title,
        completed: item.completed,
        position: item.position,
      }),
    );
  }

  if (writes.length > 0) {
    await db.batch(writes as [BatchOp, ...BatchOp[]]);
  }

  return c.json(toCard(inserted), 201);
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
    updatedAt: now,
  };
  if (placement.rebalanced.length === 0) {
    // Reject a concurrent drop that claimed the same gap before this UPDATE.
    const occupied = db
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.listId, targetList.id),
          isNull(cards.archivedAt),
          ne(cards.id, card.id),
          eq(cards.position, placement.position),
        ),
      );
    const [moved] = await db
      .update(cards)
      .set(changes)
      .where(and(unchanged, notExists(occupied)))
      .returning({ id: cards.id });
    if (!moved)
      return c.json(
        apiError('CONFLICT', 'This board changed. Try moving again.'),
        409,
      );
  } else {
    // A single atomic D1 batch, only when there is no representable midpoint.
    await db.batch([
      db.update(cards).set(changes).where(unchanged),
      ...placement.rebalanced.map((row) =>
        db
          .update(cards)
          .set({ position: row.position, updatedAt: now })
          .where(
            and(
              eq(cards.id, row.id),
              eq(cards.listId, targetList.id),
              isNull(cards.archivedAt),
            ),
          ),
      ),
    ]);
  }

  return c.json(toCard({ ...card, ...changes }), 200);
});
