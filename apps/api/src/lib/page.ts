import type { Ctx } from './http';

export function readPage(c: Ctx, pageSize = 100) {
  const offset = Number(c.req.query('offset') ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > Number.MAX_SAFE_INTEGER - pageSize)
    return null;

  return {
    offset,
    limit: pageSize + 1,
    take<T>(rows: T[]) {
      if (rows.length > pageSize)
        c.header('X-Next-Offset', String(offset + pageSize));
      return rows.slice(0, pageSize);
    },
  };
}

export type Page = NonNullable<ReturnType<typeof readPage>>;
