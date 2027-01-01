import { Hono } from 'hono';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { SearchQuerySchema, type SearchPage } from '@tact/shared';
import { boards, boardMembers, cards, lists } from '../db/schema';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { account, validationError } from '../lib/http';

export const searchRoutes = new Hono<AppEnv>();
const pageSize = 50;

searchRoutes.get('/search', async (c) => {
  const parsed = SearchQuerySchema.safeParse(c.req.query());
  if (!parsed.success) return validationError(c, parsed.error);
  const { q, offset } = parsed.data;
  if (offset > Number.MAX_SAFE_INTEGER - pageSize)
    return c.json(apiError('VALIDATION_ERROR', 'Invalid offset.'), 400);
  const { db, user } = await account(c);
  // SQLite lower() only folds ASCII. Fold just the Czech letters present
  // in the query, keeping accents significant and SQL depth bounded.
  const letters = new Set(q.toLowerCase().match(/[áčďéěíňóřšťúůýž]/g));
  let needle = q;
  for (const letter of letters) {
    needle = needle.replaceAll(letter.toUpperCase(), letter);
  }
  function contains(column: typeof cards.title | typeof cards.description) {
    let text = sql`lower(${column})`;
    for (const letter of letters) {
      text = sql`replace(${text}, ${letter.toUpperCase()}, ${letter})`;
    }
    // instr keeps punctuation literal and avoids D1's LIKE pattern limit.
    return sql`instr(${text}, lower(${needle})) > 0`;
  }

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
        or(contains(cards.title), contains(cards.description)),
      ),
    )
    .orderBy(
      asc(boards.title),
      asc(boards.id),
      asc(lists.position),
      asc(lists.id),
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
