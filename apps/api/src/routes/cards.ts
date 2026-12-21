import { Hono } from 'hono';
import { and, asc, sql, exists, notExists, eq, isNull, ne } from 'drizzle-orm';
import {
  CreateCardInputSchema,
  MoveCardInputSchema,
  POSITION_STEP,
  UpdateCardInputSchema,
} from '@tact/shared';
import { cardDetail, toCard } from '../db/details';
import { getDb } from '../db/client';
import { getOrCreateUser } from '../db/users';
import { visibleCard, visibleList } from '../db/access';
import { boardMembers, cards } from '../db/schema';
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

  const { title, description, dueDate, assigneeId, completed } = parsed.data;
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
    .set({ title, description, dueDate, assigneeId, completed, updatedAt: now })
    .where(and(eq(cards.id, cardId), member))
    .returning();
  if (!updated)
    return c.json(
      apiError('VALIDATION_ERROR', 'Choose a member of this board.'),
      400,
    );
  return c.json(toCard(updated), 200);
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
