import { readPage } from '../lib/page';
import { boardExport, boardCards, toCard } from '../db/details';
import { importBoard } from '../db/importBoard';
import { Hono } from 'hono';
import { and, asc, desc, eq, exists, isNotNull, isNull } from 'drizzle-orm';
import {
  BoardImportV1Schema,
  CreateBoardInputSchema,
  MAX_BOARD_IMPORT_ARRAY_ITEMS,
  MAX_BOARD_IMPORT_BYTES,
  MAX_BOARD_IMPORT_DEPTH,
  StarBoardSchema,
  UpdateBoardInputSchema,
} from '@tact/shared';
import type { ArchivedItems, Board, BoardDetail, Card } from '@tact/shared';
import { getDb, type Db } from '../db/client';
import { getOrCreateUser } from '../db/users';
import { visibleBoard } from '../db/access';
import { boardMembers, boards, cards, lists } from '../db/schema';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { missing, readJson, validationError } from '../lib/http';

export const boardRoutes = new Hono<AppEnv>();

boardRoutes.get('/boards', async (c) => {
  const page = readPage(c);
  if (!page) return c.json(apiError('VALIDATION_ERROR', 'Invalid offset.'), 400);
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const wantArchived = c.req.query('archived') === 'true';

  const rows = await db
    .select({
      id: boards.id,
      title: boards.title,
      description: boards.description,
      role: boardMembers.role,
      starred: boardMembers.starred,
    })
    .from(boards)
    .innerJoin(boardMembers, eq(boardMembers.boardId, boards.id))
    .where(
      and(
        eq(boardMembers.userId, user.id),
        wantArchived ? isNotNull(boards.archivedAt) : isNull(boards.archivedAt),
      ),
    )
    .orderBy(desc(boardMembers.starred), asc(boards.createdAt), asc(boards.id))
    .limit(page.limit).offset(page.offset);

  const result: Board[] = page.take(rows);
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
  const description = parsed.data.description ?? '';

  // Board and its owner membership are created atomically.
  await db.batch([
    db.insert(boards).values({
      id,
      title: parsed.data.title,
      description,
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

  const board: Board = {
    id,
    title: parsed.data.title,
    role: 'owner',
    ...(description ? { description } : {}),
  };
  return c.json(board, 201);
});

boardRoutes.post('/boards/import', async (c) => {
  const body = await readJson(c, {
    maxBytes: MAX_BOARD_IMPORT_BYTES,
    maxDepth: MAX_BOARD_IMPORT_DEPTH,
    maxArrayLength: MAX_BOARD_IMPORT_ARRAY_ITEMS,
  });
  if (!body.ok) {
    return body.response;
  }
  const parsed = BoardImportV1Schema.safeParse(body.value);
  if (!parsed.success) {
    return validationError(c, parsed.error);
  }

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const result = await importBoard(db, user, parsed.data);
  return c.json(result, 201);
});

boardRoutes.get('/boards/:id/export', async (c) => {
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const result = await boardExport(db, c.req.param('id'), user.id);
  if (!result) return c.json(apiError('NOT_FOUND', 'Board not found.'), 404);
  return c.json(result);
});

boardRoutes.get('/boards/:id', async (c) => {
  const page = readPage(c, 250);
  if (!page) return c.json(apiError('VALIDATION_ERROR', 'Invalid offset.'), 400);
  const boardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const board = await visibleBoard(db, boardId, user.id);
  if (!board) {
    return c.json(apiError('NOT_FOUND', 'Board not found.'), 404);
  }

  // One slot per active card, or one for an empty list. A list can span pages.
  const slots = await db
    .select({ list: lists, cardId: cards.id })
    .from(lists)
    .leftJoin(cards, and(eq(cards.listId, lists.id), isNull(cards.archivedAt)))
    .where(and(eq(lists.boardId, boardId), isNull(lists.archivedAt)))
    .orderBy(asc(lists.position), asc(lists.id), asc(cards.position), asc(cards.id))
    .limit(page.limit).offset(page.offset);
  const visible = page.take(slots);
  const listRows = [...new Map(visible.map(({ list }) => [list.id, list])).values()];
  const cardIds = visible.flatMap(({ cardId }) => cardId === null ? [] : [cardId]);
  const cardRows = await boardCards(db, boardId, cardIds);
  const cardsByList = new Map<string, Card[]>();
  for (const card of cardRows) {
    const bucket = cardsByList.get(card.listId) ?? [];
    bucket.push(card);
    cardsByList.set(card.listId, bucket);
  }

  const detail: BoardDetail = {
    id: board.id,
    title: board.title,
    description: board.description,
    role: board.role,
    starred: board.starred,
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

// Recheck ownership and archive state in the UPDATE itself.
function writableBoard(db: Db, boardId: string, userId: string, archived = false) {
  return and(
    eq(boards.id, boardId),
    archived ? isNotNull(boards.archivedAt) : isNull(boards.archivedAt),
    exists(
      db.select({ id: boardMembers.userId }).from(boardMembers).where(and(
        eq(boardMembers.boardId, boardId),
        eq(boardMembers.userId, userId),
        eq(boardMembers.role, 'owner'),
      )),
    ),
  );
}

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
    const [archived] = await db
      .update(boards)
      .set({ archivedAt: now, updatedAt: now })
      .where(writableBoard(db, boardId, user.id))
      .returning({ id: boards.id });
    if (!archived) return missing(c);
    return c.body(null, 204);
  }

  const { title, description } = parsed.data;
  const [changed] = await db
    .update(boards)
    .set({ title, description, updatedAt: now })
    .where(writableBoard(db, boardId, user.id))
    .returning({ title: boards.title, description: boards.description });
  if (!changed) return missing(c);

  const updated: Board = {
    id: board.id,
    title: changed.title,
    role: board.role,
    ...(changed.description ? { description: changed.description } : {}),
  };
  return c.json(updated, 200);
});

boardRoutes.patch('/boards/:id/star', async (c) => {
  const boardId = c.req.param('id');
  const body = await readJson(c);
  if (!body.ok) return body.response;
  const parsed = StarBoardSchema.safeParse(body.value);
  if (!parsed.success) return validationError(c, parsed.error);

  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  const board = await visibleBoard(db, boardId, user.id);
  if (!board) return c.json(apiError('NOT_FOUND', 'Board not found.'), 404);

  await db
    .update(boardMembers)
    .set({ starred: parsed.data.starred })
    .where(
      and(
        eq(boardMembers.boardId, boardId),
        eq(boardMembers.userId, user.id),
      ),
    );

  return c.json({ id: boardId, starred: parsed.data.starred }, 200);
});

boardRoutes.post('/boards/:id/restore', async (c) => {
  const boardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const [found] = await db
    .select({ id: boards.id, title: boards.title, role: boardMembers.role })
    .from(boards)
    .innerJoin(
      boardMembers,
      and(
        eq(boardMembers.boardId, boards.id),
        eq(boardMembers.userId, user.id),
      ),
    )
    .where(and(eq(boards.id, boardId), isNotNull(boards.archivedAt)));

  if (!found) return c.json(apiError('NOT_FOUND', 'Board not found.'), 404);
  if (found.role !== 'owner') {
    return c.json(
      apiError('FORBIDDEN', 'Only the owner can restore this board.'),
      403,
    );
  }

  const now = new Date().toISOString();
  const [restored] = await db
    .update(boards)
    .set({ archivedAt: null, updatedAt: now })
    .where(writableBoard(db, boardId, user.id, true))
    .returning({ id: boards.id });
  if (!restored) return missing(c);

  return c.json({ id: found.id, title: found.title, role: found.role }, 200);
});

boardRoutes.get('/boards/:id/archived', async (c) => {
  const page = readPage(c);
  if (!page) return c.json(apiError('VALIDATION_ERROR', 'Invalid offset.'), 400);
  const boardId = c.req.param('id');
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));

  const board = await visibleBoard(db, boardId, user.id);
  if (!board) return c.json(apiError('NOT_FOUND', 'Board not found.'), 404);

  const [archivedLists, archivedCards] = await db.batch([
    db
      .select()
      .from(lists)
      .where(and(eq(lists.boardId, boardId), isNotNull(lists.archivedAt)))
      .orderBy(desc(lists.archivedAt), desc(lists.id))
      .limit(page.limit).offset(page.offset),
    db
      .select({ card: cards, listTitle: lists.title })
      .from(cards)
      .innerJoin(lists, eq(lists.id, cards.listId))
      .where(and(eq(lists.boardId, boardId), isNotNull(cards.archivedAt)))
      .orderBy(desc(cards.archivedAt), desc(cards.id))
      .limit(page.limit).offset(page.offset),
  ]);

  const result: ArchivedItems = {
    lists: page.take(archivedLists).map((l) => ({
      id: l.id,
      boardId: l.boardId,
      title: l.title,
      position: l.position,
    })),
    cards: page.take(archivedCards).map(({ card, listTitle }) => ({
      ...toCard(card),
      listTitle,
    })),
  };
  return c.json(result, 200);
});
