import { Hono } from 'hono';
import { and, asc, sql, notExists, eq, isNull, ne } from 'drizzle-orm';
import {
  CreateCardInputSchema,
  MoveCardInputSchema,
  POSITION_STEP,
  UpdateCardInputSchema,
} from '@tact/shared';
import type { Card } from '@tact/shared';
import { getDb } from '../db/client';
import { getOrCreateUser } from '../db/users';
import { visibleCard, visibleList } from '../db/access';
import { cards } from '../db/schema';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { readJson, validationError } from '../lib/http';
import { computePlacement, planInsertion } from '../lib/order';

export const cardRoutes = new Hono<AppEnv>();

function toCard(row: {
  id: string;
  listId: string;
  title: string;
  description: string;
  position: number;
}): Card {
  return {
    id: row.id,
    listId: row.listId,
    title: row.title,
    description: row.description,
    position: row.position,
  };
}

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
    .returning({ position: cards.position });
  const { position } = inserted;

  const card: Card = {
    id,
    listId,
    title: parsed.data.title,
    description,
    position,
  };
  return c.json(card, 201);
});

cardRoutes.get('/cards/:id', async (c) => {
  const cardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const result = await visibleCard(db, cardId, user.id);
  if (!result) return c.json(apiError('NOT_FOUND', 'Card not found.'), 404);
  const { card } = result;

  return c.json(toCard(card), 200);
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
  const { card } = result;

  const now = new Date().toISOString();

  if (parsed.data.archived) {
    await db
      .update(cards)
      .set({ archivedAt: now, updatedAt: now })
      .where(eq(cards.id, cardId));
    return c.body(null, 204);
  }

  const title = parsed.data.title ?? card.title;
  const description = parsed.data.description ?? card.description;
  await db
    .update(cards)
    .set({
      title: parsed.data.title,
      description: parsed.data.description,
      updatedAt: now,
    })
    .where(eq(cards.id, cardId));

  const updated = toCard({
    id: card.id,
    listId: card.listId,
    title,
    description,
    position: card.position,
  });
  return c.json(updated, 200);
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

  const updated = toCard({
    id: card.id,
    listId: targetList.id,
    title: card.title,
    description: card.description,
    position: placement.position,
  });
  return c.json(updated, 200);
});
