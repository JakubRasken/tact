import type { Context } from 'hono';
import type { ZodError, ZodType } from 'zod';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { getDb } from '../db/client';
import { getOrCreateUser } from '../db/users';

export type Ctx = Context<AppEnv>;

export async function account(c: Ctx) {
  const db = getDb(c.env);
  const user = await getOrCreateUser(db, c.get('email'));
  return { db, user };
}
export const missing = (c: Ctx) =>
  c.json(apiError('NOT_FOUND', 'Not found.'), 404);

/** Parse a JSON request body, returning a 400 response on malformed input. */
export async function readJson(
  ctx: Ctx,
  allowEmpty = false,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  if (allowEmpty && !(await ctx.req.text()).length) {
    return { ok: true, value: {} };
  }
  // Keep cross-origin simple form submissions out of JSON write endpoints.
  if (
    ctx.req.header('content-type')?.split(';')[0].trim().toLowerCase() !==
    'application/json'
  ) {
    return {
      ok: false,
      response: ctx.json(
        apiError('VALIDATION_ERROR', 'Expected application/json.'),
        415,
      ),
    };
  }
  try {
    return { ok: true, value: await ctx.req.json() };
  } catch {
    return {
      ok: false,
      response: ctx.json(
        apiError('VALIDATION_ERROR', 'Invalid JSON body.'),
        400,
      ),
    };
  }
}

/** Convert a Zod error into the shared uppercase JSON error shape. */
export function validationError(ctx: Ctx, error: ZodError): Response {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : '_';
    // Zod includes caller-supplied property names in unrecognized-key messages.
    const message = issue.code === 'unrecognized_keys' ? 'Unexpected field.' : issue.message;
    (fields[key] ??= []).push(message);
  }
  return ctx.json(apiError('VALIDATION_ERROR', 'Invalid input.', fields), 400);
}

export async function input<T>(c: Ctx, schema: ZodType<T>) {
  const body = await readJson(c);
  if (!body.ok) return body;
  const parsed = schema.safeParse(body.value);
  if (!parsed.success)
    return { ok: false, response: validationError(c, parsed.error) } as const;
  return { ok: true, value: parsed.data } as const;
}
