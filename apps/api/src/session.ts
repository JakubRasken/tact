import type { Handler } from 'hono';
import { setCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { UserSchema } from '@tact/shared';
import type { AppEnv, Env } from './env';
import { apiError } from './errors';

const cookie = '__Host-tact';
const options = { path: '/', httpOnly: true, secure: true, sameSite: 'Strict' } as const;
const lifetime = 12 * 3600;
const encode = (s: string) => new TextEncoder().encode(s);
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const bytes = (s: string) => Uint8Array.from(s.match(/../g)!, pair => parseInt(pair, 16));
const now = () => Math.floor(Date.now() / 1000);

function owner(env: Env) {
  const email = UserSchema.shape.email.safeParse(env.OWNER_EMAIL?.trim().toLowerCase());
  const match = /^v1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(env.OWNER_PASSWORD_HASH ?? '');
  if (!email.success || !match) return;
  return { email: email.data, salt: match[1], verifier: match[2] };
}

// Bind sessions to the exact credential and identity so rotation invalidates them.
async function digest(env: Env, token: string) {
  const input = JSON.stringify([env.OWNER_EMAIL, env.OWNER_PASSWORD_HASH, token]);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encode(input))));
}

// Parse the session cookie with one strict parser for both auth and logout,
// rejecting duplicate __Host-tact cookies to prevent cookie-shadowing ambiguity.
function sessionToken(request: Request): string | undefined {
  const header = request.headers.get('cookie');
  if (!header) return;
  let token: string | undefined;
  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const rawName = pair.slice(0, eq);
    if (rawName.trim() !== cookie) continue;
    if (token !== undefined || rawName.trimStart() !== cookie) return;
    const value = pair.slice(eq + 1);
    if (!/^[a-f0-9]{64}$/.test(value)) return;
    token = value;
  }
  return token;
}

export async function sessionEmail(request: Request, env: Env) {
  const account = owner(env);
  const token = sessionToken(request);
  if (!account || !token) throw new Error('Missing session');
  const valid = await env.DB.prepare('SELECT 1 FROM owner_sessions WHERE digest = ? AND expires > ?')
    .bind(await digest(env, token), now()).first();
  if (!valid) throw new Error('Expired session');
  return account.email;
}

// A conditional upsert reserves each attempt atomically across Worker instances.
async function reserve(db: D1Database, bucket: string, limit: number, time: number) {
  return db.prepare(`INSERT INTO login_limits VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET attempts = attempts + 1
    WHERE attempts < ? RETURNING attempts`).bind(bucket, time + 900, limit).first();
}

export const limitLogin = bodyLimit({
  maxSize: 4096,
  onError: c => c.json(apiError('VALIDATION_ERROR', 'Request body too large.'), 413),
});

export const login: Handler<AppEnv> = async c => {
  const account = owner(c.env);
  if (!account) return c.json(apiError('INTERNAL_ERROR', 'Login unavailable.'), 503);
  if (c.req.header('Origin') !== new URL(c.req.url).origin ||
      !/^application\/json(?:;|$)/i.test(c.req.header('Content-Type') ?? '')) {
    return c.json(apiError('FORBIDDEN', 'Invalid request.'), 403);
  }
  const input = await c.req.json().catch(() => null);
  const password = input?.password;
  if (typeof password !== 'string' || !password || password.length > 512) {
    return c.json(apiError('VALIDATION_ERROR', 'Enter a password.'), 400);
  }
  const db = c.env.DB;
  const time = now();
  await db.prepare('DELETE FROM login_limits WHERE expires <= ?').bind(time).run();
  const ip = c.req.header('CF-Connecting-IP') || 'unknown';
  if (!await reserve(db, 'ip:' + ip, 5, time) || !await reserve(db, 'owner', 30, time)) {
    c.header('Retry-After', '900');
    return c.json({ error: { code: 'RATE_LIMITED', message: 'Try again later.' } }, 429);
  }

  const material = await crypto.subtle.importKey('raw', encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bytes(account.salt), iterations: 100000 },
    material, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['verify'],
  );
  if (!await crypto.subtle.verify('HMAC', key, bytes(account.verifier), encode('tact-owner-v1'))) {
    return c.json(apiError('UNAUTHORIZED', 'Invalid password.'), 401);
  }

  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await db.prepare('DELETE FROM owner_sessions WHERE expires <= ?').bind(time).run();
  await db.prepare('INSERT INTO owner_sessions VALUES (?, ?)')
    .bind(await digest(c.env, token), time + lifetime).run();
  setCookie(c, cookie, token, { ...options, maxAge: lifetime });
  return c.body(null, 204);
};

export const logout: Handler<AppEnv> = async c => {
  if (c.req.header('Origin') !== new URL(c.req.url).origin) {
    return c.json(apiError('FORBIDDEN', 'Invalid request.'), 403);
  }
  const token = sessionToken(c.req.raw);
  if (token) await c.env.DB.prepare('DELETE FROM owner_sessions WHERE digest = ?')
    .bind(await digest(c.env, token)).run();
  setCookie(c, cookie, '', { ...options, maxAge: 0 });
  return c.body(null, 204);
};
