import { Hono } from 'hono';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { SearchQuerySchema, type SearchPage } from '@tact/shared';
import { boards, boardMembers, cards, lists } from '../db/schema';
import type { AppEnv } from '../env';
import { account, validationError } from '../lib/http';

export const searchRoutes = new Hono<AppEnv>();
const pageSize = 50;

searchRoutes.get('/search', async (c) => {
  const parsed = SearchQuerySchema.safeParse(c.req.query());
  if (!parsed.success) return validationError(c, parsed.error);
  const { q, offset } = parsed.data;
  const { db, user } = await account(c);
  // Use instr(lower(...), lower(...)) instead of LIKE to avoid D1's 50-byte
  // LIKE pattern limit and treat wildcards literally without escaping.
  const rows = await db
    .select({
      id: cards.id,
      title: cards.title,
      boardId: boards.id,
      boardTitle: boards.title,
      listTitle: lists.title,
    })
    .from(boardMembers)
    .innerJoin(boards, eq(boards.id, boardMembers.boardId))
    .innerJoin(lists, eq(lists.boardId, boards.id))
    .innerJoin(cards, eq(cards.listId, lists.id))
    .where(
      and(
        eq(boardMembers.userId, user.id),
        isNull(boards.archivedAt),
        isNull(lists.archivedAt),
        isNull(cards.archivedAt),
        or(
          sql`instr(lower(${cards.title}), lower(${q})) > 0`,
          sql`instr(lower(${cards.description}), lower(${q})) > 0`,
        ),
      ),
    )
    .orderBy(
      asc(boards.title),
      asc(boards.id),
      asc(lists.position),
      asc(cards.position),
      asc(cards.id),
    )
    .limit(pageSize + 1)
    .offset(offset);
  return c.json({
    results: rows.slice(0, pageSize),
    nextOffset: rows.length > pageSize ? offset + pageSize : null,
  } satisfies SearchPage);
});
