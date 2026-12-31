import type { Ctx } from './http';

// The existing primary key arbitrates concurrent inserts. Scope retries to the
// authenticated actor, route (including parent), and validated create input.
export async function createId(c: Ctx, userId: string, input: unknown) {
  const key = c.req.header('Idempotency-Key');
  if (!key) return crypto.randomUUID();

  const scope = JSON.stringify([userId, c.req.path, input, key]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
  // UUIDv8 with application-defined digest bits, preserving the public ID shape.
  const bytes = new Uint8Array(digest, 0, 16);
  bytes[6] = 0x80 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
