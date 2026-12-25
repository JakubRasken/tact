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
  // Escape the escape character too. Drizzle binds the entire pattern as a parameter.
  const pattern = '%' + q.replace(/[\\%_]/g, (char) => '\\' + char) + '%';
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
          sql`${cards.title} LIKE ${pattern} ESCAPE char(92)`,
          sql`${cards.description} LIKE ${pattern} ESCAPE char(92)`,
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
