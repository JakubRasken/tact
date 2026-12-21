import { Hono } from 'hono';
import { and, asc, sql, notExists, eq, isNull, ne } from 'drizzle-orm';
import {
  CreateListInputSchema,
  MoveListInputSchema,
  POSITION_STEP,
  UpdateListInputSchema,
} from '@tact/shared';
import type { List } from '@tact/shared';
import { getDb } from '../db/client';
import { getOrCreateUser } from '../db/users';
import { visibleBoard, visibleList } from '../db/access';
import { lists } from '../db/schema';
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
