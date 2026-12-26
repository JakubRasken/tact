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
  CopyListInputSchema,
  CreateListInputSchema,
  MoveListCardsInputSchema,
  MoveListInputSchema,
  POSITION_STEP,
  SortListInputSchema,
  UpdateListInputSchema,
} from '@tact/shared';
import type { List } from '@tact/shared';
import { getDb } from '../db/client';
import { getOrCreateUser } from '../db/users';
import { visibleBoard, visibleList } from '../db/access';
import {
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

export const listRoutes = new Hono<AppEnv>();

listRoutes.post('/boards/:boardId/lists', async (c) => {
  const boardId = c.req.param('boardId');

  const body = await readJson(c);
  if (!body.ok) {
    return body.response;
  }
  const parsed = CreateListInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const board = await visibleBoard(db, boardId, user.id);
  if (!board) return c.json(apiError('NOT_FOUND', 'Board not found.'), 404);

  // Read the tail in the INSERT so simultaneous appends cannot pick the same slot.
  const tail = db
    .select({ value: sql<number>`coalesce(max(${lists.position}), 0)` })
    .from(lists)
    .where(and(eq(lists.boardId, boardId), isNull(lists.archivedAt)));

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  const [inserted] = await db
    .insert(lists)
    .values({
      id,
      boardId,
      title: parsed.data.title,
      position: sql`(${tail}) + ${POSITION_STEP}`,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ position: lists.position });
  const { position } = inserted;

  const list: List = {
    id,
    boardId,
    title: parsed.data.title,
    position,
  };
  return c.json(list, 201);
});

listRoutes.patch('/lists/:id', async (c) => {
  const listId = c.req.param('id');

  const body = await readJson(c);
  if (!body.ok) {
    return body.response;
  }
  const parsed = UpdateListInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const list = await visibleList(db, listId, user.id);
  if (!list) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);

  const now = new Date().toISOString();

  if (parsed.data.archived) {
    await db
      .update(lists)
      .set({ archivedAt: now, updatedAt: now })
      .where(eq(lists.id, listId));
    return c.body(null, 204);
  }

  const title = parsed.data.title ?? list.title;
  await db
    .update(lists)
    .set({ title, updatedAt: now })
    .where(eq(lists.id, listId));

  const updated: List = {
    id: list.id,
    boardId: list.boardId,
    title,
    position: list.position,
  };
  return c.json(updated, 200);
});

listRoutes.patch('/lists/:id/move', async (c) => {
  const listId = c.req.param('id');

  const body = await readJson(c);
  if (!body.ok) {
    return body.response;
  }
  const parsed = MoveListInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const list = await visibleList(db, listId, user.id);
  if (!list) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);

  const siblings = await db
    .select({ id: lists.id, position: lists.position })
    .from(lists)
    .where(
      and(
        eq(lists.boardId, list.boardId),
        isNull(lists.archivedAt),
        ne(lists.id, list.id),
      ),
    )
    .orderBy(asc(lists.position), asc(lists.id));

  const plan = planInsertion(
    siblings,
    parsed.data.previousListId,
    parsed.data.nextListId,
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
    eq(lists.id, list.id),
    eq(lists.boardId, list.boardId),
    eq(lists.position, list.position),
    isNull(lists.archivedAt),
  );
  const changes = { position: placement.position, updatedAt: now };
  if (placement.rebalanced.length === 0) {
    // Reject a concurrent drop that claimed the same gap before this UPDATE.
    const occupied = db
      .select({ id: lists.id })
      .from(lists)
      .where(
        and(
          eq(lists.boardId, list.boardId),
          isNull(lists.archivedAt),
          ne(lists.id, list.id),
          eq(lists.position, placement.position),
        ),
      );
    const [moved] = await db
      .update(lists)
      .set(changes)
      .where(and(unchanged, notExists(occupied)))
      .returning({ id: lists.id });
    if (!moved)
      return c.json(
        apiError('CONFLICT', 'This board changed. Try moving again.'),
        409,
      );
  } else {
    // A single atomic D1 batch, only when there is no representable midpoint.
    await db.batch([
      db.update(lists).set(changes).where(unchanged),
      ...placement.rebalanced.map((row) =>
        db
          .update(lists)
          .set({ position: row.position, updatedAt: now })
          .where(
            and(
              eq(lists.id, row.id),
              eq(lists.boardId, list.boardId),
              isNull(lists.archivedAt),
            ),
          ),
      ),
    ]);
  }

  const updated: List = {
    id: list.id,
    boardId: list.boardId,
    title: list.title,
    position: placement.position,
  };
  return c.json(updated, 200);
});

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

listRoutes.post('/lists/:id/restore', async (c) => {
  const listId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const [found] = await db
    .select({
      id: lists.id,
      boardId: lists.boardId,
      title: lists.title,
      position: lists.position,
    })
    .from(lists)
    .innerJoin(boards, eq(boards.id, lists.boardId))
    .innerJoin(
      boardMembers,
      and(
        eq(boardMembers.boardId, boards.id),
        eq(boardMembers.userId, user.id),
        isNull(boards.archivedAt),
      ),
    )
    .where(and(eq(lists.id, listId), isNotNull(lists.archivedAt)));

  if (!found) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);

  const now = new Date().toISOString();
  const [restored] = await db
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
          SELECT coalesce(max(other.position), 0)
          FROM lists AS other
          WHERE other.board_id = ${lists.boardId}
            AND other.archived_at IS NULL
            AND other.id <> ${lists.id}
        ) + ${POSITION_STEP}
        ELSE ${lists.position}
      END`,
      updatedAt: now,
    })
    .where(and(eq(lists.id, listId), isNotNull(lists.archivedAt)))
    .returning({
      id: lists.id,
      boardId: lists.boardId,
      title: lists.title,
      position: lists.position,
    });

  if (!restored) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);
  return c.json(restored satisfies List, 200);
});

listRoutes.post('/lists/:id/copy', async (c) => {
  const listId = c.req.param('id');
  const rawBody = await c.req.text();
  let parsedTitle: string | undefined;
  if (rawBody.trim()) {
    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      return c.json(apiError('VALIDATION_ERROR', 'Invalid JSON body.'), 400);
    }
    const parsed = CopyListInputSchema.safeParse(json);
    if (!parsed.success) return validationError(c, parsed.error);
    parsedTitle = parsed.data.title;
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const source = await visibleList(db, listId, user.id);
  if (!source) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);

  // Fetch all source cards and related records via joins before writing so we
  // never exceed D1's 100 bound-parameter limit or leave a partial copy behind.
  const activeSourceCards = and(
    eq(cards.listId, source.id),
    isNull(cards.archivedAt),
  );
  const [sourceCards, srcLabels, srcMembers, srcGroups, srcItems] =
    await db.batch([
      db
        .select()
        .from(cards)
        .where(activeSourceCards)
        .orderBy(asc(cards.position), asc(cards.id)),
      db
        .select({ cardId: cardLabels.cardId, labelId: cardLabels.labelId })
        .from(cardLabels)
        .innerJoin(cards, eq(cards.id, cardLabels.cardId))
        .where(activeSourceCards),
      db
        .select({ cardId: cardMembers.cardId, userId: cardMembers.userId })
        .from(cardMembers)
        .innerJoin(cards, eq(cards.id, cardMembers.cardId))
        .innerJoin(
          boardMembers,
          and(
            eq(boardMembers.boardId, source.boardId),
            eq(boardMembers.userId, cardMembers.userId),
          ),
        )
        .where(activeSourceCards),
      db
        .select({
          id: checklists.id,
          cardId: checklists.cardId,
          title: checklists.title,
          position: checklists.position,
        })
        .from(checklists)
        .innerJoin(cards, eq(cards.id, checklists.cardId))
        .where(activeSourceCards)
        .orderBy(asc(checklists.position)),
      db
        .select({
          cardId: checklistItems.cardId,
          checklistId: checklistItems.checklistId,
          title: checklistItems.title,
          completed: checklistItems.completed,
          position: checklistItems.position,
        })
        .from(checklistItems)
        .innerJoin(cards, eq(cards.id, checklistItems.cardId))
        .where(activeSourceCards)
        .orderBy(asc(checklistItems.position)),
    ]);

  const tail = db
    .select({ value: sql<number>`coalesce(max(${lists.position}), 0)` })
    .from(lists)
    .where(and(eq(lists.boardId, source.boardId), isNull(lists.archivedAt)));

  const newListId = crypto.randomUUID();
  const title = parsedTitle ?? `${source.title} (Copy)`.slice(0, 200);
  const now = new Date().toISOString();

  type BatchOp = Parameters<typeof db.batch>[0][number];
  const writes: BatchOp[] = [
    db
      .insert(lists)
      .values({
        id: newListId,
        boardId: source.boardId,
        title,
        position: sql`(${tail}) + ${POSITION_STEP}`,
        createdAt: now,
        updatedAt: now,
      })
      .returning(),
  ];

  if (sourceCards.length > 0) {
    const cardIdMap = new Map<string, string>();
    const groupIdMap = new Map<string, string>();

    const cardRows = sourceCards.map((card, index) => {
      const nextCardId = crypto.randomUUID();
      cardIdMap.set(card.id, nextCardId);
      return {
        id: nextCardId,
        listId: newListId,
        title: card.title,
        description: card.description,
        startDate: card.startDate,
        dueDate: card.dueDate,
        completed: card.completed,
        assigneeId: card.assigneeId,
        coverColor: card.coverColor,
        coverAttachmentId: null,
        position: (index + 1) * POSITION_STEP,
        createdAt: now,
        updatedAt: now,
      };
    });

    // Keep each multi-row INSERT well below D1's 100 bound-parameter limit.
    for (const batch of chunk(cardRows, 7)) {
      writes.push(db.insert(cards).values(batch));
    }

    const labelRows: Array<{ cardId: string; labelId: string }> = [];
    for (const lbl of srcLabels) {
      const nextCardId = cardIdMap.get(lbl.cardId);
      if (nextCardId) labelRows.push({ cardId: nextCardId, labelId: lbl.labelId });
    }
    for (const batch of chunk(labelRows, 45)) {
      writes.push(db.insert(cardLabels).values(batch));
    }

    const memberRows: Array<{ cardId: string; userId: string }> = [];
    for (const mem of srcMembers) {
      const nextCardId = cardIdMap.get(mem.cardId);
      if (nextCardId) memberRows.push({ cardId: nextCardId, userId: mem.userId });
    }
    for (const batch of chunk(memberRows, 45)) {
      writes.push(db.insert(cardMembers).values(batch));
    }

    const groupRows: Array<{
      id: string;
      cardId: string;
      title: string;
      position: number;
    }> = [];
    for (const grp of srcGroups) {
      const nextCardId = cardIdMap.get(grp.cardId);
      if (nextCardId) {
        const nextGroupId = crypto.randomUUID();
        groupIdMap.set(grp.id, nextGroupId);
        groupRows.push({
          id: nextGroupId,
          cardId: nextCardId,
          title: grp.title,
          position: grp.position,
        });
      }
    }
    for (const batch of chunk(groupRows, 24)) {
      writes.push(db.insert(checklists).values(batch));
    }

    const itemRows: Array<{
      id: string;
      cardId: string;
      checklistId: string | null;
      title: string;
      completed: boolean;
      position: number;
    }> = [];
    for (const item of srcItems) {
      const nextCardId = cardIdMap.get(item.cardId);
      if (nextCardId) {
        itemRows.push({
          id: crypto.randomUUID(),
          cardId: nextCardId,
          checklistId: item.checklistId
            ? (groupIdMap.get(item.checklistId) ?? null)
            : null,
          title: item.title,
          completed: item.completed,
          position: item.position,
        });
      }
    }
    for (const batch of chunk(itemRows, 16)) {
      writes.push(db.insert(checklistItems).values(batch));
    }

    const hasAssignees =
      memberRows.length > 0 || sourceCards.some((card) => card.assigneeId);
    if (hasAssignees) {
      writes.push(
        db.delete(cardMembers).where(
          and(
            exists(
              db
                .select({ id: cards.id })
                .from(cards)
                .where(
                  and(
                    eq(cards.id, cardMembers.cardId),
                    eq(cards.listId, newListId),
                  ),
                ),
            ),
            notExists(
              db
                .select({ id: boardMembers.userId })
                .from(boardMembers)
                .where(
                  and(
                    eq(boardMembers.boardId, source.boardId),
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
              eq(cards.listId, newListId),
              isNotNull(cards.assigneeId),
              notExists(
                db
                  .select({ id: boardMembers.userId })
                  .from(boardMembers)
                  .where(
                    and(
                      eq(boardMembers.boardId, source.boardId),
                      eq(boardMembers.userId, cards.assigneeId),
                    ),
                  ),
              ),
            ),
          ),
      );
    }
  }

  const batchResults = await db.batch(writes as [BatchOp, ...BatchOp[]]);
  const [insertedList] = batchResults[0] as Array<typeof lists.$inferSelect>;

  return c.json(
    {
      id: insertedList.id,
      boardId: insertedList.boardId,
      title: insertedList.title,
      position: insertedList.position,
    } satisfies List,
    201,
  );
});

listRoutes.post('/lists/:id/sort', async (c) => {
  const listId = c.req.param('id');
  const body = await readJson(c);
  if (!body.ok) return body.response;
  const parsed = SortListInputSchema.safeParse(body.value);
  if (!parsed.success) return validationError(c, parsed.error);

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const list = await visibleList(db, listId, user.id);
  if (!list) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);

  const activeCards = await db
    .select()
    .from(cards)
    .where(and(eq(cards.listId, listId), isNull(cards.archivedAt)))
    .orderBy(asc(cards.position), asc(cards.id));

  if (activeCards.length > 1) {
    const sorted = [...activeCards].sort((a, b) => {
      if (parsed.data.by === 'title') {
        return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      }
      if (parsed.data.by === 'newest') {
        return b.createdAt.localeCompare(a.createdAt);
      }
      if (parsed.data.by === 'oldest') {
        return a.createdAt.localeCompare(b.createdAt);
      }
      // dueDate: soonest first, cards without due dates last
      if (!a.dueDate && !b.dueDate) return a.position - b.position;
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate.localeCompare(b.dueDate);
    });

    const now = new Date().toISOString();
    type BatchOp = Parameters<typeof db.batch>[0][number];
    const writes: BatchOp[] = sorted.map((card, index) =>
      db
        .update(cards)
        .set({ position: (index + 1) * POSITION_STEP, updatedAt: now })
        .where(eq(cards.id, card.id)),
    );
    await db.batch(writes as [BatchOp, ...BatchOp[]]);
  }

  return c.body(null, 204);
});

listRoutes.post('/lists/:id/move-cards', async (c) => {
  const listId = c.req.param('id');
  const body = await readJson(c);
  if (!body.ok) return body.response;
  const parsed = MoveListCardsInputSchema.safeParse(body.value);
  if (!parsed.success) return validationError(c, parsed.error);

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const source = await visibleList(db, listId, user.id);
  if (!source) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);
  const target = await visibleList(db, parsed.data.targetListId, user.id);
  if (!target)
    return c.json(apiError('NOT_FOUND', 'Target list not found.'), 404);
  if (target.boardId !== source.boardId) {
    return c.json(
      apiError('CONFLICT', 'Cards cannot be moved across boards.'),
      409,
    );
  }
  if (target.id === source.id) return c.body(null, 204);

  const [sourceCards, tailRow] = await db.batch([
    db
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.listId, source.id), isNull(cards.archivedAt)))
      .orderBy(asc(cards.position), asc(cards.id)),
    db
      .select({ value: sql<number>`coalesce(max(${cards.position}), 0)` })
      .from(cards)
      .where(and(eq(cards.listId, target.id), isNull(cards.archivedAt))),
  ]);

  if (sourceCards.length > 0) {
    const base = tailRow[0]?.value ?? 0;
    const now = new Date().toISOString();
    type BatchOp = Parameters<typeof db.batch>[0][number];
    const writes: BatchOp[] = sourceCards.map((card, index) =>
      db
        .update(cards)
        .set({
          listId: target.id,
          position: base + (index + 1) * POSITION_STEP,
          updatedAt: now,
        })
        .where(eq(cards.id, card.id)),
    );
    await db.batch(writes as [BatchOp, ...BatchOp[]]);
  }

  return c.body(null, 204);
});

listRoutes.post('/lists/:id/archive-cards', async (c) => {
  const listId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const list = await visibleList(db, listId, user.id);
  if (!list) return c.json(apiError('NOT_FOUND', 'List not found.'), 404);

  const now = new Date().toISOString();
  await db
    .update(cards)
    .set({ archivedAt: now, updatedAt: now })
    .where(and(eq(cards.listId, listId), isNull(cards.archivedAt)));

  return c.body(null, 204);
});
