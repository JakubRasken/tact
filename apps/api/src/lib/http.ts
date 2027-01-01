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

const maxJsonBytes = 128 * 1024;

function hasOversizedArray(value: unknown): boolean {
  // Walk iteratively so deeply nested JSON cannot exhaust the call stack.
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (Array.isArray(item) && item.length > 100) return true;
    if (item && typeof item === 'object') {
      for (const child of Object.values(item)) pending.push(child);
    }
  }
  return false;
}

/** Parse a JSON request body, returning a 400 response on malformed input. */
export async function readJson(
  ctx: Ctx,
  allowEmpty = false,
  mode: 'standard' | 'trello' = 'standard',
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  // Optional copy requests may omit both the body and its content type.
  const isJson = ctx.req.header('content-type')?.split(';')[0].trim().toLowerCase() ===
    'application/json';
  const reader = ctx.req.raw.body?.getReader();
  const unsupported = () => ({
    ok: false as const,
    response: ctx.json(apiError('VALIDATION_ERROR', 'Expected application/json.'), 415),
  });
  if (!isJson && !allowEmpty) return unsupported();
  try {
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = '';
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (!isJson && chunk.value.byteLength) return unsupported();
      bytes += chunk.value.byteLength;
      if (bytes > (mode === 'trello' ? 8 * 1024 * 1024 : maxJsonBytes)) {
        void reader.cancel().catch(() => {});
        return {
          ok: false,
          response: ctx.json(apiError('VALIDATION_ERROR', mode === 'trello' ? 'Trello export exceeds 8 MiB.' : 'JSON body exceeds 128 KiB.'), 413),
        };
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    if (allowEmpty && !bytes) return { ok: true, value: {} };
    const value: unknown = JSON.parse(text + decoder.decode());
    if (mode === 'standard' && hasOversizedArray(value)) {
      return {
        ok: false,
        response: ctx.json(apiError('VALIDATION_ERROR', 'Arrays may contain at most 100 items.'), 400),
      };
    }
    return { ok: true, value };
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
