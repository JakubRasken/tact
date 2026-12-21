import { boardCards } from '../db/details';
import { Hono } from 'hono';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { CreateBoardInputSchema, UpdateBoardInputSchema } from '@tact/shared';
import type { Board, BoardDetail, Card } from '@tact/shared';
import { getDb } from '../db/client';
import { getOrCreateUser } from '../db/users';
import { visibleBoard } from '../db/access';
import { boardMembers, boards, lists } from '../db/schema';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { readJson, validationError } from '../lib/http';

export const boardRoutes = new Hono<AppEnv>();

boardRoutes.get('/boards', async (c) => {
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const rows = await db
    .select({ id: boards.id, title: boards.title, role: boardMembers.role })
    .from(boards)
    .innerJoin(boardMembers, eq(boardMembers.boardId, boards.id))
    .where(and(eq(boardMembers.userId, user.id), isNull(boards.archivedAt)))
    .orderBy(asc(boards.createdAt));

  const result: Board[] = rows;
  return c.json(result, 200);
});

boardRoutes.post('/boards', async (c) => {
  const body = await readJson(c);
  if (!body.ok) {
    return body.response;
  }
  const parsed = CreateBoardInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  // Board and its owner membership are created atomically.
  await db.batch([
    db.insert(boards).values({
      id,
      title: parsed.data.title,
      createdAt: now,
      updatedAt: now,
    }),
    db.insert(boardMembers).values({
      boardId: id,
      userId: user.id,
      role: 'owner',
      createdAt: now,
    }),
  ]);

  const board: Board = { id, title: parsed.data.title, role: 'owner' };
  return c.json(board, 201);
});

boardRoutes.get('/boards/:id', async (c) => {
  const boardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const board = await visibleBoard(db, boardId, user.id);
  if (!board) {
    return c.json(apiError('NOT_FOUND', 'Board not found.'), 404);
  }

  const listRows = await db
    .select()
    .from(lists)
    .where(and(eq(lists.boardId, boardId), isNull(lists.archivedAt)))
    .orderBy(asc(lists.position), asc(lists.id));

  const cardRows = await boardCards(db, boardId);
  const cardsByList = new Map<string, Card[]>();
  for (const card of cardRows) {
    const bucket = cardsByList.get(card.listId) ?? [];
    bucket.push(card);
    cardsByList.set(card.listId, bucket);
  }

  const detail: BoardDetail = {
    id: board.id,
    title: board.title,
    role: board.role,
    lists: listRows.map((list) => ({
      id: list.id,
      boardId: list.boardId,
      title: list.title,
      position: list.position,
      cards: cardsByList.get(list.id) ?? [],
    })),
  };

  return c.json(detail, 200);
});

boardRoutes.patch('/boards/:id', async (c) => {
  const boardId = c.req.param('id');
  const body = await readJson(c);
  if (!body.ok) {
    return body.response;
  }
  const parsed = UpdateBoardInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const board = await visibleBoard(db, boardId, user.id);
  if (!board) {
    return c.json(apiError('NOT_FOUND', 'Board not found.'), 404);
  }
  if (board.role !== 'owner') {
    return c.json(
      apiError('FORBIDDEN', 'Only the owner can modify this board.'),
      403,
    );
  }

  const now = new Date().toISOString();

  if (parsed.data.archived) {
    await db
      .update(boards)
      .set({ archivedAt: now, updatedAt: now })
      .where(eq(boards.id, boardId));
    return c.body(null, 204);
  }

  const title = parsed.data.title ?? board.title;
  await db
    .update(boards)
    .set({ title, updatedAt: now })
    .where(eq(boards.id, boardId));

  const updated: Board = { id: board.id, title, role: board.role };
  return c.json(updated, 200);
});
