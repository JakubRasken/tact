import type { Context } from 'hono';
import type { ZodError } from 'zod';
import type { AppEnv } from '../env';
import { apiError } from '../errors';

export type Ctx = Context<AppEnv>;

/** Parse a JSON request body, returning a 400 response on malformed input. */
export async function readJson(
  ctx: Ctx,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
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
    (fields[key] ??= []).push(issue.message);
  }
  return ctx.json(apiError('VALIDATION_ERROR', 'Invalid input.', fields), 400);
}
