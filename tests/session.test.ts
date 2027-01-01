import { createHmac, pbkdf2Sync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../apps/api/src/db/schema';
import type { Env } from '../apps/api/src/env';
import app from '../apps/api/src/index';

type SqlValue = string | number | bigint | null | Uint8Array;
type Row = Record<string, unknown>;

function normalizeBind(value: unknown): SqlValue {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === null || value === undefined) return null;
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  throw new TypeError(`Unsupported SQLite bind value: ${typeof value}`);
}

function returnsRows(sql: string): boolean {
  return (
    /^\s*(select|with|pragma|explain)\b/i.test(sql) ||
    /\breturning\b/i.test(sql)
  );
}

class TestD1Statement {
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly sql: string,
    private readonly params: readonly SqlValue[] = [],
  ) {}

  bind(...values: unknown[]): TestD1Statement {
    return new TestD1Statement(this.sqlite, this.sql, values.map(normalizeBind));
  }

  async first<T = Row>(columnName?: string): Promise<T | null> {
    const row = this.sqlite.prepare(this.sql).get(...this.params) as Row | undefined;
    if (!row) return null;
    if (columnName !== undefined) return (row[columnName] as T | null) ?? null;
    return row as unknown as T;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const statement = this.sqlite.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement.all(...this.params) as unknown as T[];
  }

  async all<T = Row>() {
    return this.executeAll<T>();
  }

  async run<T = Row>() {
    const { changes, lastInsertRowid } = this.sqlite
      .prepare(this.sql)
      .run(...this.params);
    return {
      results: [] as T[],
      success: true as const,
      meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) },
    };
  }

  executeAll<T = Row>() {
    const statement = this.sqlite.prepare(this.sql);
    if (!returnsRows(this.sql)) {
      const { changes, lastInsertRowid } = statement.run(...this.params);
      return {
        results: [] as T[],
        success: true as const,
        meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) },
      };
    }
    return {
      results: statement.all(...this.params) as unknown as T[],
      success: true as const,
      meta: { changes: 0, last_row_id: 0 },
    };
  }
}

class TestD1Database {
  constructor(private readonly sqlite: DatabaseSync) {}

  prepare(query: string): TestD1Statement {
    return new TestD1Statement(this.sqlite, query);
  }

  async batch(statements: TestD1Statement[]) {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map((statement) => statement.executeAll());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const migrationsDirectory = join(repositoryRoot, 'apps', 'api', 'migrations');
const migrationSql = readdirSync(migrationsDirectory)
  .filter((file) => file.endsWith('.sql'))
  .sort()
  .map((file) => readFileSync(join(migrationsDirectory, file), 'utf8'));

function createSqlite(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const sql of migrationSql) {
    db.exec(sql);
  }
  return db;
}

const origin = 'https://tact.example';
const ownerEmail = 'Owner@Example.com';
const ownerPassword = 'test-only-owner-password-fixture';

function makePasswordHash(password: string, saltByte = 7): string {
  const salt = Buffer.alloc(16, saltByte);
  const key = pbkdf2Sync(password, salt, 100000, 32, 'sha256');
  const verifier = createHmac('sha256', key).update('tact-owner-v1').digest('hex');
  return `v1:${salt.toString('hex')}:${verifier}`;
}

const ownerHash = makePasswordHash(ownerPassword);

function flipHexChar(hex: string, index: number): string {
  const replacement = hex[index] === 'a' ? 'b' : 'a';
  return hex.slice(0, index) + replacement + hex.slice(index + 1);
}

function parseSetCookieAttributes(header: string): {
  name: string;
  value: string;
  attrs: Map<string, string | true>;
} {
  const parts = header.split(';').map((part) => part.trim());
  const [nameValue, ...rest] = parts;
  const eq = nameValue.indexOf('=');
  const attrs = new Map<string, string | true>();
  for (const attr of rest) {
    const idx = attr.indexOf('=');
    if (idx === -1) {
      attrs.set(attr.toLowerCase(), true);
    } else {
      attrs.set(attr.slice(0, idx).trim().toLowerCase(), attr.slice(idx + 1).trim());
    }
  }
  return {
    name: nameValue.slice(0, eq),
    value: nameValue.slice(eq + 1),
    attrs,
  };
}

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
} as const;

describe('owner session lifecycle security', () => {
  let sqlite: DatabaseSync;
  let database: Env['DB'];
  let bucket: {
    get: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
    bucket = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    sqlite.close();
  });

  function env(overrides: Partial<Env> = {}): Env {
    return {
      APP_ENV: 'production',
      OWNER_EMAIL: ownerEmail,
      OWNER_PASSWORD_HASH: ownerHash,
      HELICON_OWNER_EMAIL: ownerEmail,
      HELICON_TOKEN: 'fixture-token',
      DB: database,
      ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'],
      ...overrides,
    };
  }

  async function login(
    options: {
      password?: unknown;
      originHeader?: string | null;
      contentType?: string | null;
      ip?: string;
      envOverrides?: Partial<Env>;
      rawBody?: string;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (options.originHeader !== null) {
      headers.Origin = options.originHeader ?? origin;
    }
    if (options.contentType !== null) {
      headers['Content-Type'] = options.contentType ?? 'application/json';
    }
    if (options.ip) {
      headers['CF-Connecting-IP'] = options.ip;
    }
    const body =
      options.rawBody !== undefined
        ? options.rawBody
        : JSON.stringify({
            password: options.password === undefined ? ownerPassword : options.password,
          });
    return app.request(
      `${origin}/api/auth/login`,
      { method: 'POST', headers, body },
      env(options.envOverrides),
    );
  }

  async function loginCookie(ip = '198.51.100.1'): Promise<{
    cookieHeader: string;
    token: string;
    setCookie: string;
  }> {
    const res = await login({ ip });
    expect(res.status).toBe(204);
    const setCookie = res.headers.get('Set-Cookie');
    expect(setCookie).toBeTruthy();
    const parsed = parseSetCookieAttributes(setCookie!);
    return {
      cookieHeader: `${parsed.name}=${parsed.value}`,
      token: parsed.value,
      setCookie: setCookie!,
    };
  }

  async function logout(
    cookieHeader: string,
    options: { originHeader?: string | null; envOverrides?: Partial<Env> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { Cookie: cookieHeader };
    if (options.originHeader !== null) {
      headers.Origin = options.originHeader ?? origin;
    }
    return app.request(
      `${origin}/api/auth/logout`,
      { method: 'POST', headers },
      env(options.envOverrides),
    );
  }

  async function expectUnauthorized(response: Response): Promise<void> {
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.has('Set-Cookie')).toBe(false);
    for (const [name, value] of Object.entries(securityHeaders)) {
      expect(response.headers.get(name)).toBe(value);
    }
    expect(await response.json()).toEqual({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
    });
  }

  describe('cookie flags and response headers', () => {
    it('sets strict __Host- cookie flags and no-store headers on login and logout', async () => {
      const loginRes = await login();
      expect(loginRes.status).toBe(204);
      expect(loginRes.headers.get('Cache-Control')).toBe('private, no-store');
      for (const [name, value] of Object.entries(securityHeaders)) {
        expect(loginRes.headers.get(name)).toBe(value);
      }

      const setCookie = loginRes.headers.get('Set-Cookie');
      expect(setCookie).toBeTruthy();
      const created = parseSetCookieAttributes(setCookie!);
      expect(created.name).toBe('__Host-tact');
      expect(created.value).toMatch(/^[a-f0-9]{64}$/);
      expect(created.attrs.get('httponly')).toBe(true);
      expect(created.attrs.get('secure')).toBe(true);
      expect(created.attrs.get('samesite')).toBe('Strict');
      expect(created.attrs.get('path')).toBe('/');
      expect(created.attrs.get('max-age')).toBe('43200');
      expect(created.attrs.has('domain')).toBe(false);

      const logoutRes = await logout(`__Host-tact=${created.value}`);
      expect(logoutRes.status).toBe(204);
      expect(logoutRes.headers.get('Cache-Control')).toBe('private, no-store');
      for (const [name, value] of Object.entries(securityHeaders)) {
        expect(logoutRes.headers.get(name)).toBe(value);
      }

      const clearCookie = logoutRes.headers.get('Set-Cookie');
      expect(clearCookie).toBeTruthy();
      const cleared = parseSetCookieAttributes(clearCookie!);
      expect(cleared.name).toBe('__Host-tact');
      expect(cleared.value).toBe('');
      expect(cleared.attrs.get('httponly')).toBe(true);
      expect(cleared.attrs.get('secure')).toBe(true);
      expect(cleared.attrs.get('samesite')).toBe('Strict');
      expect(cleared.attrs.get('path')).toBe('/');
      expect(cleared.attrs.get('max-age')).toBe('0');
      expect(cleared.attrs.has('domain')).toBe(false);
    });

    it('never emits Set-Cookie on rejected login requests', async () => {
      const cases: Array<[string, Promise<Response>, number]> = [
        ['unconfigured', login({ envOverrides: { OWNER_PASSWORD_HASH: '' } }), 503],
        ['missing origin', login({ originHeader: null }), 403],
        ['cross-origin', login({ originHeader: 'https://evil.example' }), 403],
        ['wrong content-type', login({ contentType: 'text/plain' }), 403],
        ['invalid json', login({ rawBody: '{' }), 400],
        ['empty password', login({ password: '' }), 400],
        ['oversized password', login({ password: 'a'.repeat(513) }), 400],
        ['oversized body', login({ rawBody: JSON.stringify({ password: 'x', pad: 'a'.repeat(4200) }) }), 413],
        ['wrong password', login({ password: 'wrong-password' }), 401],
      ];

      for (const [label, promise, expectedStatus] of cases) {
        const res = await promise;
        expect(res.status, label).toBe(expectedStatus);
        expect(res.headers.has('Set-Cookie'), label).toBe(false);
        expect(res.headers.get('Cache-Control'), label).toBe('private, no-store');
      }
    });
  });

  describe('token storage, rotation, and timing-safe verification', () => {
    it('stores only a SHA-256 digest bound to credentials, rotates tokens on login, and invalidates on rotation', async () => {
      const first = await loginCookie('198.51.100.1');
      const second = await loginCookie('198.51.100.2');
      expect(second.token).not.toBe(first.token);

      const rows = sqlite
        .prepare('SELECT digest, expires FROM owner_sessions')
        .all() as Array<{ digest: string; expires: number }>;
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.digest).toMatch(/^[a-f0-9]{64}$/);
        expect(row.digest).not.toBe(first.token);
        expect(row.digest).not.toBe(second.token);
      }

      // Valid alongside unrelated cookies (with or without space after semicolon).
      for (const header of [
        `CF_Authorization=abc.def; ${first.cookieHeader}; theme=dark`,
        `a=1;${first.cookieHeader}`,
        `${first.cookieHeader};`,
      ]) {
        const ok = await app.request(`${origin}/api/me`, { headers: { Cookie: header } }, env());
        expect(ok.status, header).toBe(200);
      }

      // Rotating OWNER_PASSWORD_HASH or OWNER_EMAIL immediately invalidates active sessions.
      const rotatedHash = makePasswordHash('brand-new-owner-password-12345', 9);
      await expectUnauthorized(
        await app.request(
          `${origin}/api/me`,
          { headers: { Cookie: first.cookieHeader } },
          env({ OWNER_PASSWORD_HASH: rotatedHash }),
        ),
      );
      await expectUnauthorized(
        await app.request(
          `${origin}/api/me`,
          { headers: { Cookie: first.cookieHeader } },
          env({ OWNER_EMAIL: 'other@example.com' }),
        ),
      );
      await expectUnauthorized(
        await app.request(
          `${origin}/api/me`,
          { headers: { Cookie: first.cookieHeader } },
          env({ OWNER_PASSWORD_HASH: 'malformed-hash' }),
        ),
      );
    });

    it('uses Web Crypto HMAC verification for constant-time password checks', async () => {
      const verifySpy = vi.spyOn(crypto.subtle, 'verify');

      const invalid = await login({ password: 'wrong-password-attempt', ip: '198.51.100.10' });
      expect(invalid.status).toBe(401);
      const valid = await login({ password: ownerPassword, ip: '198.51.100.11' });
      expect(valid.status).toBe(204);

      expect(verifySpy).toHaveBeenCalledTimes(2);
      for (const call of verifySpy.mock.calls) {
        expect(call[0]).toBe('HMAC');
      }
    });
  });

  describe('session expiry', () => {
    it('enforces the exact 12-hour TTL boundary and prunes expired sessions on subsequent login', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const baseMs = Date.UTC(2027, 0, 1, 12, 0, 0);
      vi.setSystemTime(baseMs);

      const first = await loginCookie('198.51.100.20');

      // 1 second before expiry: still valid.
      vi.setSystemTime(baseMs + 43199 * 1000);
      expect(
        (await app.request(`${origin}/api/me`, { headers: { Cookie: first.cookieHeader } }, env()))
          .status,
      ).toBe(200);

      // Issue a second session 1 second before the first expires.
      const second = await loginCookie('198.51.100.21');

      // Exact expiry boundary of first session (expires === now): rejected.
      vi.setSystemTime(baseMs + 43200 * 1000);
      await expectUnauthorized(
        await app.request(`${origin}/api/me`, { headers: { Cookie: first.cookieHeader } }, env()),
      );
      // Second session is still valid.
      expect(
        (await app.request(`${origin}/api/me`, { headers: { Cookie: second.cookieHeader } }, env()))
          .status,
      ).toBe(200);

      // A new login prunes the expired first session while preserving the valid second session.
      const third = await loginCookie('198.51.100.22');
      const remaining = sqlite.prepare('SELECT count(*) AS n FROM owner_sessions').get() as { n: number };
      expect(remaining.n).toBe(2);

      // Even if clock moved backwards, the pruned first session stays gone.
      vi.setSystemTime(baseMs + 1000);
      await expectUnauthorized(
        await app.request(`${origin}/api/me`, { headers: { Cookie: first.cookieHeader } }, env()),
      );
      expect(
        (await app.request(`${origin}/api/me`, { headers: { Cookie: third.cookieHeader } }, env()))
          .status,
      ).toBe(200);
    });
  });

  describe('logout server-side invalidation', () => {
    it('deletes the session from D1 so replaying the old cookie fails while preserving other sessions', async () => {
      const sessionA = await loginCookie('198.51.100.30');
      const sessionB = await loginCookie('198.51.100.31');
      expect((sqlite.prepare('SELECT count(*) AS n FROM owner_sessions').get() as { n: number }).n).toBe(2);

      // Cross-origin and missing-Origin logout are rejected without revoking or clearing cookie.
      for (const badOrigin of [null, 'https://evil.example', 'null', 'http://tact.example']) {
        const res = await logout(sessionA.cookieHeader, { originHeader: badOrigin });
        expect(res.status).toBe(403);
        expect(res.headers.has('Set-Cookie')).toBe(false);
      }
      expect((sqlite.prepare('SELECT count(*) AS n FROM owner_sessions').get() as { n: number }).n).toBe(2);
      expect(
        (await app.request(`${origin}/api/me`, { headers: { Cookie: sessionA.cookieHeader } }, env()))
          .status,
      ).toBe(200);

      // Valid same-origin logout deletes sessionA from D1.
      const out = await logout(sessionA.cookieHeader);
      expect(out.status).toBe(204);
      expect((sqlite.prepare('SELECT count(*) AS n FROM owner_sessions').get() as { n: number }).n).toBe(1);

      // Replaying sessionA on /api/me or /api/auth/logout now fails with 401.
      await expectUnauthorized(
        await app.request(`${origin}/api/me`, { headers: { Cookie: sessionA.cookieHeader } }, env()),
      );
      await expectUnauthorized(await logout(sessionA.cookieHeader));

      // Concurrent sessionB remains valid.
      expect(
        (await app.request(`${origin}/api/me`, { headers: { Cookie: sessionB.cookieHeader } }, env()))
          .status,
      ).toBe(200);
    });

    it('rejects duplicate __Host-tact cookies on auth and logout (no cookie-shadowing bypass)', async () => {
      const sessionA = await loginCookie('198.51.100.40');
      const sessionB = await loginCookie('198.51.100.41');

      const duplicateHeaders = [
        `__Host-tact=junk; ${sessionA.cookieHeader}`,
        `${sessionA.cookieHeader}; __Host-tact=junk`,
        `${sessionA.cookieHeader}; ${sessionB.cookieHeader}`,
      ];

      for (const header of duplicateHeaders) {
        await expectUnauthorized(
          await app.request(`${origin}/api/me`, { headers: { Cookie: header } }, env()),
        );
        await expectUnauthorized(await logout(header));
      }

      // Both original sessions are still intact because invalid logout requests failed closed.
      expect((sqlite.prepare('SELECT count(*) AS n FROM owner_sessions').get() as { n: number }).n).toBe(2);
      // Normal single-cookie logout still revokes cleanly.
      expect((await logout(sessionA.cookieHeader)).status).toBe(204);
      await expectUnauthorized(
        await app.request(`${origin}/api/me`, { headers: { Cookie: sessionA.cookieHeader } }, env()),
      );
    });
  });

  describe('malformed, tampered, and bypassed session attempts', () => {
    it('rejects every malformed and tampered cookie variant and ignores spoofed Access headers', async () => {
      const { token } = await loginCookie('198.51.100.50');

      const badCookies: Array<[string, string]> = [
        ['empty header', ''],
        ['empty value', '__Host-tact='],
        ['63 hex chars', `__Host-tact=${token.slice(0, 63)}`],
        ['65 hex chars', `__Host-tact=${token}a`],
        ['non-hex char', `__Host-tact=${token.slice(0, 63)}g`],
        ['uppercase hex', `__Host-tact=${token.toUpperCase()}`],
        ['quoted token', `__Host-tact="${token}"`],
        ['percent-encoded', `__Host-tact=%${token.charCodeAt(0).toString(16)}${token.slice(1)}`],
        ['leading space in value', `__Host-tact= ${token}`],
        ['trailing space in value', `__Host-tact=${token} ; other=1`],
        ['space before equals', `__Host-tact =${token}`],
        ['missing __Host- prefix', `tact=${token}`],
        ['__Secure- prefix', `__Secure-tact=${token}`],
        ['prefixed name', `x__Host-tact=${token}`],
        ['suffixed name', `__Host-tact2=${token}`],
        ['embedded inside another value', `note=__Host-tact=${token}`],
        ['tampered first char', `__Host-tact=${flipHexChar(token, 0)}`],
        ['tampered middle char', `__Host-tact=${flipHexChar(token, 31)}`],
        ['tampered last char', `__Host-tact=${flipHexChar(token, 63)}`],
        ['unknown random 64-hex', `__Host-tact=${'0'.repeat(64)}`],
      ];

      for (const [label, cookieHeader] of badCookies) {
        const res = await app.request(
          `${origin}/api/me`,
          {
            headers: {
              Cookie: cookieHeader,
              'Cf-Access-Authenticated-User-Email': ownerEmail,
              'Cf-Access-Jwt-Assertion': 'forged.jwt.value',
            },
          },
          env(),
        );
        expect(res.status, label).toBe(401);
        await expectUnauthorized(res);
      }

      // Dev bypass must never activate on a non-loopback host, and never in production on localhost.
      await expectUnauthorized(
        await app.request(
          `${origin}/api/me`,
          {},
          env({ APP_ENV: 'development', DEV_USER_EMAIL: ownerEmail }),
        ),
      );
      await expectUnauthorized(
        await app.request(
          'http://localhost/api/me',
          {},
          env({ APP_ENV: 'production', DEV_USER_EMAIL: ownerEmail }),
        ),
      );
      await expectUnauthorized(
        await app.request(
          'http://localhost/api/me',
          {},
          env({ APP_ENV: undefined, DEV_USER_EMAIL: ownerEmail }),
        ),
      );
    });
  });

  describe('every protected route fails closed', () => {
    it('rejects missing, malformed, duplicate, tampered, expired, and revoked sessions across all protected routes', async () => {
      // Seed real data so every route ID points to an existing resource.
      const nowIso = '2027-01-01T00:00:00.000Z';
      sqlite.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
        'u1',
        ownerEmail.toLowerCase(),
        nowIso,
      );
      sqlite.prepare('INSERT INTO boards (id, title, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
        'b1',
        'Board',
        '',
        nowIso,
        nowIso,
      );
      sqlite
        .prepare('INSERT INTO board_members (board_id, user_id, role, starred, created_at) VALUES (?, ?, ?, ?, ?)')
        .run('b1', 'u1', 'owner', 0, nowIso);
      sqlite
        .prepare('INSERT INTO lists (id, board_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('l1', 'b1', 'Todo', 1024, nowIso, nowIso);
      sqlite
        .prepare(
          'INSERT INTO cards (id, list_id, title, description, completed, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('c1', 'l1', 'Card', '', 0, 1024, nowIso, nowIso);
      sqlite
        .prepare('INSERT INTO labels (id, board_id, name, color) VALUES (?, ?, ?, ?)')
        .run('lbl1', 'b1', 'Bug', '#ff0000');
      sqlite
        .prepare('INSERT INTO checklists (id, card_id, title, position) VALUES (?, ?, ?, ?)')
        .run('g1', 'c1', 'Group', 1);
      sqlite
        .prepare('INSERT INTO checklist_items (id, card_id, checklist_id, title, completed, position) VALUES (?, ?, ?, ?, ?, ?)')
        .run('i1', 'c1', 'g1', 'Item', 0, 1);
      sqlite
        .prepare('INSERT INTO comments (id, card_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)')
        .run('cm1', 'c1', 'u1', 'Note', nowIso);
      sqlite
        .prepare(
          'INSERT INTO attachments (id, card_id, user_id, object_key, filename, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('att1', 'c1', 'u1', 'cards/c1/att1', 'pic.png', 'image/png', 8, nowIso);

      // Build sessions for tampered, expired, and revoked cases.
      const active = await loginCookie('198.51.100.60');
      const expired = await loginCookie('198.51.100.61');
      const revoked = await loginCookie('198.51.100.62');
      expect((await logout(revoked.cookieHeader)).status).toBe(204);

      // Mark only the expired session expired in D1 (leaving `active` valid for tampering/duplicate tests).
      const activeDigest = (
        sqlite.prepare('SELECT digest FROM owner_sessions').all() as Array<{ digest: string }>
      );
      expect(activeDigest).toHaveLength(2);
      // Expire the second inserted session (`expired`) by verifying which one is `active`.
      for (const { digest } of activeDigest) {
        sqlite.prepare('UPDATE owner_sessions SET expires = 0 WHERE digest = ?').run(digest);
        const check = await app.request(`${origin}/api/me`, { headers: { Cookie: active.cookieHeader } }, env());
        if (check.status === 401) {
          // That was `active`; restore it and keep iterating.
          sqlite
            .prepare('UPDATE owner_sessions SET expires = ? WHERE digest = ?')
            .run(Math.floor(Date.now() / 1000) + 43200, digest);
        }
      }
      // Confirm our test fixtures behave as intended before sweeping all routes.
      expect(
        (await app.request(`${origin}/api/me`, { headers: { Cookie: active.cookieHeader } }, env())).status,
      ).toBe(200);
      expect(
        (await app.request(`${origin}/api/me`, { headers: { Cookie: expired.cookieHeader } }, env())).status,
      ).toBe(401);
      expect(
        (await app.request(`${origin}/api/me`, { headers: { Cookie: revoked.cookieHeader } }, env())).status,
      ).toBe(401);

      // Collect EVERY registered API route except POST /api/auth/login.
      const protectedRoutes = app.routes
        .filter(
          (route) =>
            ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(route.method) &&
            !(route.method === 'POST' && route.path === '/api/auth/login'),
        )
        .map((route) => ({
          method: route.method,
          template: route.path,
          path: route.path
            .replace(':boardId', 'b1')
            .replace(':listId', 'l1')
            .replace(':cardId', 'c1')
            .replace(':labelId', 'lbl1')
            .replace(':userId', 'u1')
            .replace(':id', () => {
              if (route.path.includes('/boards/')) return 'b1';
              if (route.path.includes('/lists/')) return 'l1';
              if (route.path.includes('/cards/')) return 'c1';
              if (route.path.includes('/labels/')) return 'lbl1';
              if (route.path.includes('/checklists/')) return 'g1';
              if (route.path.includes('/checklist/')) return 'i1';
              if (route.path.includes('/comments/')) return 'cm1';
              if (route.path.includes('/attachments/')) return 'att1';
              return 'task-1';
            }) + (route.path === '/api/search' ? '?q=Card' : ''),
        }));

      // Also ensure non-POST /api/auth/login and unknown /api/* fail closed with 401.
      protectedRoutes.push(
        { method: 'GET', template: '/api/auth/login', path: '/api/auth/login' },
        { method: 'GET', template: '/api/unknown', path: '/api/unknown' },
      );

      expect(protectedRoutes.length).toBeGreaterThanOrEqual(40);

      const badStates: Array<[string, string | undefined]> = [
        ['missing', undefined],
        ['malformed', '__Host-tact=not-a-valid-token'],
        ['duplicate', `__Host-tact=junk; ${active.cookieHeader}`],
        ['tampered', `__Host-tact=${flipHexChar(active.token, 63)}`],
        ['expired', expired.cookieHeader],
        ['revoked', revoked.cookieHeader],
      ];

      const dataTables = Object.values(schema)
        .map((table) => getTableConfig(table).name)
        .filter((name) => name !== 'owner_sessions' && name !== 'login_limits');
      const snapshot = () =>
        dataTables.map((name) => sqlite.prepare(`SELECT * FROM ${name}`).all());
      const before = snapshot();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      for (const [state, cookieHeader] of badStates) {
        for (const route of protectedRoutes) {
          const headers: Record<string, string> = { Origin: origin };
          if (cookieHeader !== undefined) headers.Cookie = cookieHeader;
          const init: RequestInit = { method: route.method, headers };
          if (['POST', 'PUT', 'PATCH'].includes(route.method)) {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify({ title: 'Blocked' });
          }

          const res = await app.request(`${origin}${route.path}`, init, env());
          expect(res.status, `${state} ${route.method} ${route.template}`).toBe(401);
          await expectUnauthorized(res);
        }
      }

      expect(snapshot()).toEqual(before);
      expect(bucket.get).not.toHaveBeenCalled();
      expect(bucket.put).not.toHaveBeenCalled();
      expect(bucket.delete).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
