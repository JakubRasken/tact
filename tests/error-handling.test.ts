import { createHmac, pbkdf2Sync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiErrorSchema, MAX_ATTACHMENT_BYTES } from '@tact/shared';
import type { Env } from '../apps/api/src/env';
import app from '../apps/api/src/index';
import { validationError, type Ctx } from '../apps/api/src/lib/http';

type SqlValue = string | number | bigint | null | Uint8Array;
type Row = Record<string, unknown>;

interface TestD1Result<T = Row> {
  results: T[];
  success: true;
  meta: {
    changes: number;
    last_row_id: number;
  };
}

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

function makeResult<T>(rows: T[], changes = 0, lastRowId = 0): TestD1Result<T> {
  return {
    results: rows,
    success: true,
    meta: { changes, last_row_id: lastRowId },
  };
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
    return new TestD1Statement(
      this.sqlite,
      this.sql,
      values.map(normalizeBind),
    );
  }

  async first<T = Row>(columnName?: string): Promise<T | null> {
    const row = this.sqlite.prepare(this.sql).get(...this.params) as
      | Row
      | undefined;
    if (!row) return null;
    if (columnName !== undefined) return (row[columnName] as T | null) ?? null;
    return row as unknown as T;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const statement = this.sqlite.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement.all(...this.params) as unknown as T[];
  }

  async all<T = Row>(): Promise<TestD1Result<T>> {
    return this.executeAll<T>();
  }

  async run<T = Row>(): Promise<TestD1Result<T>> {
    const { changes, lastInsertRowid } = this.sqlite
      .prepare(this.sql)
      .run(...this.params);
    return makeResult<T>([], Number(changes), Number(lastInsertRowid));
  }

  executeAll<T = Row>(): TestD1Result<T> {
    const statement = this.sqlite.prepare(this.sql);
    if (!returnsRows(this.sql)) {
      const { changes, lastInsertRowid } = statement.run(...this.params);
      return makeResult<T>([], Number(changes), Number(lastInsertRowid));
    }
    return makeResult(statement.all(...this.params) as unknown as T[]);
  }
}

class TestD1Database {
  constructor(private readonly sqlite: DatabaseSync) {}

  prepare(query: string): TestD1Statement {
    return new TestD1Statement(this.sqlite, query);
  }

  async batch(statements: TestD1Statement[]): Promise<TestD1Result[]> {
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
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const sql of migrationSql) sqlite.exec(sql);
  return sqlite;
}

const LEAK_PATTERN = /SQLITE|D1_ERROR|FOREIGN KEY|\bat\s+\S+:\d+|apps\/api\/src|drizzle/i;

let sqlite: DatabaseSync;
let database: Env['DB'];
let bucket: { put: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };

function devEnv(email: string, extra?: Partial<Env>): Env {
  return {
    APP_ENV: 'development',
    DEV_USER_EMAIL: email,
    DB: database,
    ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'],
    ...extra,
  };
}

function req(email: string, path: string, init?: RequestInit, extra?: Partial<Env>) {
  return app.request(`http://localhost${path}`, init, devEnv(email, extra));
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

async function expectApiError(
  response: Response,
  status: number,
  code: string,
  expectedMessage?: string,
) {
  expect(response.status).toBe(status);
  expect(response.headers.get('Content-Type')).toMatch(/^application\/json\b/);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.headers.get('X-Frame-Options')).toBe('DENY');

  const rawText = await response.text();
  expect(rawText).not.toMatch(LEAK_PATTERN);

  const parsed = ApiErrorSchema.safeParse(JSON.parse(rawText));
  expect(parsed.success, `Non-standard error body: ${rawText}`).toBe(true);
  if (!parsed.success) throw parsed.error;

  expect(parsed.data.error.code).toBe(code);
  expect(parsed.data.error.message.length).toBeGreaterThan(0);
  if (expectedMessage !== undefined) {
    expect(parsed.data.error.message).toBe(expectedMessage);
  }
  return parsed.data.error;
}

const OWNER = 'owner@example.invalid';
const MEMBER = 'member@example.invalid';
const OUTSIDER = 'outsider@example.invalid';

async function seedFixture() {
  const boardRes = await req(OWNER, '/api/boards', jsonInit('POST', { title: 'Private Board' }));
  expect(boardRes.status).toBe(201);
  const board = (await boardRes.json()) as { id: string };

  const memberRes = await req(
    OWNER,
    `/api/boards/${board.id}/members`,
    jsonInit('POST', { email: MEMBER, role: 'member' }),
  );
  expect(memberRes.status).toBe(201);
  const member = (await memberRes.json()) as { id: string };

  const listRes = await req(OWNER, `/api/boards/${board.id}/lists`, jsonInit('POST', { title: 'Todo' }));
  expect(listRes.status).toBe(201);
  const list = (await listRes.json()) as { id: string };

  const cardRes = await req(OWNER, `/api/lists/${list.id}/cards`, jsonInit('POST', { title: 'Task' }));
  expect(cardRes.status).toBe(201);
  const card = (await cardRes.json()) as { id: string };

  const labelRes = await req(
    OWNER,
    `/api/boards/${board.id}/labels`,
    jsonInit('POST', { name: 'Bug', color: '#ff0000' }),
  );
  expect(labelRes.status).toBe(201);
  const label = (await labelRes.json()) as { id: string };

  const groupRes = await req(
    OWNER,
    `/api/cards/${card.id}/checklists`,
    jsonInit('POST', { title: 'Checklist' }),
  );
  expect(groupRes.status).toBe(201);
  const group = (await groupRes.json()) as { id: string };

  const itemRes = await req(
    OWNER,
    `/api/cards/${card.id}/checklist`,
    jsonInit('POST', { title: 'Step 1', checklistId: group.id }),
  );
  expect(itemRes.status).toBe(201);
  const item = (await itemRes.json()) as { id: string };

  const commentRes = await req(
    OWNER,
    `/api/cards/${card.id}/comments`,
    jsonInit('POST', { body: 'Owner comment' }),
  );
  expect(commentRes.status).toBe(201);
  const comment = (await commentRes.json()) as { id: string };

  const attId = crypto.randomUUID();
  sqlite
    .prepare(
      `INSERT INTO attachments (id, card_id, user_id, object_key, filename, content_type, size, created_at)
       VALUES (?, ?, (SELECT id FROM users WHERE email = ?), ?, 'doc.txt', 'text/plain', 5, '2026-01-01T00:00:00.000Z')`,
    )
    .run(attId, card.id, OWNER, `cards/${card.id}/${attId}`);

  return {
    boardId: board.id,
    memberId: member.id,
    listId: list.id,
    cardId: card.id,
    labelId: label.id,
    groupId: group.id,
    itemId: item.id,
    commentId: comment.id,
    attachmentId: attId,
  };
}

describe('API error handling contract & bad-input matrix', () => {
  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
    bucket = {
      put: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue(null),
      delete: vi.fn().mockResolvedValue(undefined),
    };
  });

  afterEach(() => {
    sqlite.close();
  });

  describe('invalid JSON bodies, non-object roots, and wrong Content-Type', () => {
    it('returns uniform 400/415 error envelopes across all main JSON write routes', async () => {
      const f = await seedFixture();
      const routes: ReadonlyArray<[method: string, path: string, allowEmpty?: boolean]> = [
        ['POST', '/api/boards'],
        ['PATCH', `/api/boards/${f.boardId}`],
        ['PATCH', `/api/boards/${f.boardId}/star`],
        ['POST', `/api/boards/${f.boardId}/lists`],
        ['PATCH', `/api/lists/${f.listId}`],
        ['PATCH', `/api/lists/${f.listId}/move`],
        ['POST', `/api/lists/${f.listId}/copy`, true],
        ['POST', `/api/lists/${f.listId}/sort`],
        ['POST', `/api/lists/${f.listId}/move-cards`],
        ['POST', `/api/lists/${f.listId}/cards`],
        ['PATCH', `/api/cards/${f.cardId}`],
        ['PATCH', `/api/cards/${f.cardId}/move`],
        ['POST', `/api/cards/${f.cardId}/copy`, true],
        ['POST', `/api/boards/${f.boardId}/labels`],
        ['PATCH', `/api/labels/${f.labelId}`],
        ['POST', `/api/cards/${f.cardId}/checklists`],
        ['PATCH', `/api/checklists/${f.groupId}`],
        ['POST', `/api/cards/${f.cardId}/checklist`],
        ['PATCH', `/api/checklist/${f.itemId}`],
        ['POST', `/api/cards/${f.cardId}/comments`],
        ['PATCH', `/api/comments/${f.commentId}`],
        ['POST', `/api/boards/${f.boardId}/members`],
        ['PATCH', `/api/boards/${f.boardId}/members/${f.memberId}`],
      ];

      for (const [method, path, allowEmpty] of routes) {
        // Malformed JSON syntax -> 400 VALIDATION_ERROR
        const malformed = await req(OWNER, path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: '{"unterminated":',
        });
        await expectApiError(malformed, 400, 'VALIDATION_ERROR', 'Invalid JSON body.');

        // Empty body with application/json (non-optional routes) -> 400 VALIDATION_ERROR
        if (!allowEmpty) {
          const empty = await req(OWNER, path, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: '',
          });
          await expectApiError(empty, 400, 'VALIDATION_ERROR', 'Invalid JSON body.');
        }

        // Wrong Content-Type with non-empty body -> 415 VALIDATION_ERROR
        const wrongCt = await req(OWNER, path, {
          method,
          headers: { 'Content-Type': 'text/plain' },
          body: '{"title":"x"}',
        });
        await expectApiError(wrongCt, 415, 'VALIDATION_ERROR', 'Expected application/json.');

        // Non-object JSON roots -> 400 VALIDATION_ERROR with fields._
        for (const root of ['null', '[]', '42', '"string"', 'true']) {
          const nonObj = await req(OWNER, path, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: root,
          });
          const err = await expectApiError(nonObj, 400, 'VALIDATION_ERROR', 'Invalid input.');
          expect(err.fields?._?.length, `${method} ${path} root=${root}`).toBeGreaterThan(0);
        }
      }
    });

    it('rejects deeply nested JSON without crashing or leaking a stack trace', async () => {
      const deep = '['.repeat(20_000) + ']'.repeat(20_000);
      const res = await req(OWNER, '/api/boards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: deep,
      });
      await expectApiError(res, 400, 'VALIDATION_ERROR');
    });

    it('rejects non-multipart or missing-file attachment uploads with 400 VALIDATION_ERROR', async () => {
      const f = await seedFixture();
      const jsonUpload = await req(OWNER, `/api/cards/${f.cardId}/attachments`, jsonInit('POST', { file: 'x' }));
      await expectApiError(jsonUpload, 400, 'VALIDATION_ERROR', 'Choose one file.');

      const emptyForm = new FormData();
      emptyForm.set('file', 'not-a-file');
      const textField = await req(OWNER, `/api/cards/${f.cardId}/attachments`, {
        method: 'POST',
        body: emptyForm,
      });
      await expectApiError(textField, 400, 'VALIDATION_ERROR', 'Choose one file.');
    });
  });

  describe('missing, wrong-typed, empty-patch, and unknown fields', () => {
    it('rejects bad field payloads across main routes with uniform 400 VALIDATION_ERROR envelopes', async () => {
      const f = await seedFixture();
      const cases: ReadonlyArray<[method: string, path: string, body: unknown, expectedField?: string]> = [
        ['POST', '/api/boards', {}, 'title'],
        ['POST', '/api/boards', { title: 123 }, 'title'],
        ['POST', '/api/boards', { title: '   ' }, 'title'],
        ['POST', '/api/boards', { title: 'Ok', description: 42 }, 'description'],
        ['PATCH', `/api/boards/${f.boardId}`, {}, '_'],
        ['PATCH', `/api/boards/${f.boardId}`, { archived: false }, 'archived'],
        ['PATCH', `/api/boards/${f.boardId}/star`, {}, 'starred'],
        ['PATCH', `/api/boards/${f.boardId}/star`, { starred: 'true' }, 'starred'],
        ['PATCH', `/api/boards/${f.boardId}/star`, { starred: true, extra: 1 }, '_'],
        ['POST', `/api/boards/${f.boardId}/lists`, {}, 'title'],
        ['POST', `/api/boards/${f.boardId}/lists`, { title: true }, 'title'],
        ['POST', `/api/boards/${f.boardId}/lists`, { title: 'Ok', requestId: 'not-uuid' }, 'requestId'],
        ['PATCH', `/api/lists/${f.listId}`, {}, '_'],
        ['PATCH', `/api/lists/${f.listId}`, { archived: false }, 'archived'],
        ['PATCH', `/api/lists/${f.listId}/move`, { previousListId: null }, 'nextListId'],
        ['PATCH', `/api/lists/${f.listId}/move`, { previousListId: '', nextListId: null }, 'previousListId'],
        ['POST', `/api/lists/${f.listId}/sort`, { by: 'invalid' }, 'by'],
        ['POST', `/api/lists/${f.listId}/sort`, { by: 'title', extra: 1 }, '_'],
        ['POST', `/api/lists/${f.listId}/move-cards`, {}, 'targetListId'],
        ['POST', `/api/lists/${f.listId}/move-cards`, { targetListId: '' }, 'targetListId'],
        ['POST', `/api/lists/${f.listId}/cards`, {}, 'title'],
        ['POST', `/api/lists/${f.listId}/cards`, { title: ['nope'] }, 'title'],
        ['POST', `/api/lists/${f.listId}/cards`, { title: 'Ok', extra: true }, '_'],
        ['PATCH', `/api/cards/${f.cardId}`, {}, '_'],
        ['PATCH', `/api/cards/${f.cardId}`, { expectedUpdatedAt: '2026-01-01T00:00:00.000Z' }, '_'],
        ['PATCH', `/api/cards/${f.cardId}`, { dueDate: '2026-99-99' }, 'dueDate'],
        ['PATCH', `/api/cards/${f.cardId}`, { assigneeId: 'not-a-uuid' }, 'assigneeId'],
        ['PATCH', `/api/cards/${f.cardId}`, { coverColor: 'red' }, 'coverColor'],
        ['PATCH', `/api/cards/${f.cardId}`, { completed: 'yes' }, 'completed'],
        ['PATCH', `/api/cards/${f.cardId}`, { title: 'Ok', unknownField: 1 }, '_'],
        ['PATCH', `/api/cards/${f.cardId}/move`, { previousCardId: null, nextCardId: null }, 'listId'],
        ['POST', `/api/cards/${f.cardId}/copy`, { listId: '' }, 'listId'],
        ['POST', `/api/boards/${f.boardId}/labels`, { name: 'Bug', color: 'red' }, 'color'],
        ['PATCH', `/api/labels/${f.labelId}`, {}, '_'],
        ['PATCH', `/api/labels/${f.labelId}`, { name: 'Bug', extra: true }, '_'],
        ['POST', `/api/cards/${f.cardId}/checklists`, { title: '' }, 'title'],
        ['PATCH', `/api/checklists/${f.groupId}`, { title: 99 }, 'title'],
        ['POST', `/api/cards/${f.cardId}/checklist`, { title: 'Step', checklistId: '' }, 'checklistId'],
        ['PATCH', `/api/checklist/${f.itemId}`, {}, '_'],
        ['PATCH', `/api/checklist/${f.itemId}`, { completed: 'true' }, 'completed'],
        ['POST', `/api/cards/${f.cardId}/comments`, { body: '   ' }, 'body'],
        ['PATCH', `/api/comments/${f.commentId}`, { body: 123 }, 'body'],
        ['POST', `/api/boards/${f.boardId}/members`, { email: 'not-an-email' }, 'email'],
        ['POST', `/api/boards/${f.boardId}/members`, { email: 'a@example.com', role: 'admin' }, 'role'],
        ['PATCH', `/api/boards/${f.boardId}/members/${f.memberId}`, { role: 'superadmin' }, 'role'],
      ];

      for (const [method, path, body, expectedField] of cases) {
        const res = await req(OWNER, path, jsonInit(method, body));
        const err = await expectApiError(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
        expect(err.fields, `${method} ${path} ${JSON.stringify(body)}`).toBeDefined();
        if (expectedField) {
          expect(
            err.fields?.[expectedField]?.length,
            `${method} ${path} expected field ${expectedField}`,
          ).toBeGreaterThan(0);
        }
      }
    });

    it('returns clear domain-appropriate messages for empty PATCH and search query errors', async () => {
      const f = await seedFixture();

      const emptyLabel = await expectApiError(
        await req(OWNER, `/api/labels/${f.labelId}`, jsonInit('PATCH', {})),
        400,
        'VALIDATION_ERROR',
        'Invalid input.',
      );
      expect(emptyLabel.fields?._).toEqual(['No changes supplied.']);

      const emptyChecklistItem = await expectApiError(
        await req(OWNER, `/api/checklist/${f.itemId}`, jsonInit('PATCH', {})),
        400,
        'VALIDATION_ERROR',
        'Invalid input.',
      );
      expect(emptyChecklistItem.fields?._).toEqual(['No changes supplied.']);

      const emptySearch = await expectApiError(
        await req(OWNER, '/api/search?q='),
        400,
        'VALIDATION_ERROR',
        'Invalid input.',
      );
      expect(emptySearch.fields?.q).toEqual(['Search query is required.']);

      const longSearch = await expectApiError(
        await req(OWNER, `/api/search?q=${'x'.repeat(201)}`),
        400,
        'VALIDATION_ERROR',
        'Invalid input.',
      );
      expect(longSearch.fields?.q).toEqual(['Search query must be 200 characters or fewer.']);
    });

    it('rejects bad pagination offsets on all paginated GET routes with 400 VALIDATION_ERROR', async () => {
      const f = await seedFixture();
      const paths = [
        '/api/boards',
        `/api/boards/${f.boardId}`,
        `/api/boards/${f.boardId}/archived`,
        `/api/boards/${f.boardId}/members`,
        `/api/cards/${f.cardId}`,
        '/api/search?q=task',
      ];
      for (const base of paths) {
        const sep = base.includes('?') ? '&' : '?';
        for (const bad of ['-1', '1.5', 'abc', 'Infinity', String(Number.MAX_SAFE_INTEGER)]) {
          const res = await req(OWNER, `${base}${sep}offset=${encodeURIComponent(bad)}`);
          await expectApiError(res, 400, 'VALIDATION_ERROR');
        }
      }
    });

    it('handles prototype-property field keys safely in validationError', async () => {
      const syntheticError = {
        issues: [
          { path: ['toString'], code: 'invalid_type', message: 'Invalid input' },
          { path: ['constructor'], code: 'invalid_type', message: 'Invalid input' },
        ],
      } as unknown as Parameters<typeof validationError>[1];
      const ctx = {
        json: (body: unknown, status?: number) => Response.json(body, { status }),
      } as unknown as Ctx;
      const response = validationError(ctx, syntheticError);
      expect(response.status).toBe(400);
      const data = ApiErrorSchema.parse(await response.json());
      expect(data.error.fields?.toString).toEqual(['Invalid input']);
      expect(data.error.fields?.constructor).toEqual(['Invalid input']);
    });
  });

  describe('oversized payloads', () => {
    it('rejects >128 KiB JSON payloads with 413 VALIDATION_ERROR across main routes', async () => {
      const f = await seedFixture();
      const oversized = JSON.stringify({ title: 'x', padding: 'a'.repeat(128 * 1024 + 64) });
      const routes: ReadonlyArray<[method: string, path: string]> = [
        ['POST', '/api/boards'],
        ['PATCH', `/api/boards/${f.boardId}`],
        ['POST', `/api/boards/${f.boardId}/lists`],
        ['POST', `/api/lists/${f.listId}/cards`],
        ['PATCH', `/api/cards/${f.cardId}`],
        ['POST', `/api/cards/${f.cardId}/comments`],
        ['POST', `/api/boards/${f.boardId}/members`],
      ];
      for (const [method, path] of routes) {
        const res = await req(OWNER, path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: oversized,
        });
        await expectApiError(res, 413, 'VALIDATION_ERROR', 'JSON body exceeds 128 KiB.');
      }
    });

    it('rejects >100-item arrays inside JSON payloads with 400 VALIDATION_ERROR', async () => {
      const f = await seedFixture();
      const body = JSON.stringify({ title: 'Plan', items: Array(101).fill(1) });
      for (const [method, path] of [
        ['POST', '/api/boards'],
        ['POST', `/api/lists/${f.listId}/cards`],
        ['PATCH', `/api/cards/${f.cardId}`],
      ] as const) {
        const res = await req(OWNER, path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body,
        });
        await expectApiError(res, 400, 'VALIDATION_ERROR', 'Arrays may contain at most 100 items.');
      }
    });

    it('returns a uniform 413 JSON envelope for oversized /api/auth/login payloads', async () => {
      const origin = 'https://tact.example';
      const salt = Buffer.alloc(16, 1);
      const key = pbkdf2Sync('secret-pass', salt, 100000, 32, 'sha256');
      const verifier = createHmac('sha256', key).update('tact-owner-v1').digest('hex');
      const env: Env = {
        APP_ENV: 'production',
        DB: database,
        ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'],
        OWNER_EMAIL: OWNER,
        OWNER_PASSWORD_HASH: `v1:${salt.toString('hex')}:${verifier}`,
      };

      const oversized = await app.request(
        `${origin}/api/auth/login`,
        {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'a'.repeat(5000) }),
        },
        env,
      );
      await expectApiError(oversized, 413, 'VALIDATION_ERROR', 'Request body is too large.');

      // Malformed JSON and wrong-typed passwords on login also return uniform 400 envelopes
      for (const raw of ['{bad', JSON.stringify({ password: 123 }), JSON.stringify({ password: '' })]) {
        const res = await app.request(
          `${origin}/api/auth/login`,
          {
            method: 'POST',
            headers: { Origin: origin, 'Content-Type': 'application/json' },
            body: raw,
          },
          env,
        );
        await expectApiError(res, 400, 'VALIDATION_ERROR', 'Enter a password.');
      }
    });

    it('rejects oversized attachment uploads with 413 FILE_TOO_LARGE', async () => {
      const f = await seedFixture();
      const form = new FormData();
      form.set('file', new File([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)], 'huge.bin'));
      const res = await req(OWNER, `/api/cards/${f.cardId}/attachments`, {
        method: 'POST',
        body: form,
      });
      await expectApiError(res, 413, 'FILE_TOO_LARGE', 'Files must be 10 MB or smaller.');
      expect(bucket.put).not.toHaveBeenCalled();
    });
  });

  describe('nonexistent IDs, permission failures, and no board-existence leakage', () => {
    it('returns identical 404 responses to outsiders for real private IDs vs nonexistent IDs', async () => {
      const f = await seedFixture();
      const fake = '00000000-0000-4000-8000-000000000000';
      const pairs: ReadonlyArray<[method: string, realPath: string, fakePath: string, body?: unknown]> = [
        ['GET', `/api/boards/${f.boardId}`, `/api/boards/${fake}`],
        ['GET', `/api/boards/${f.boardId}/export`, `/api/boards/${fake}/export`],
        ['GET', `/api/boards/${f.boardId}/archived`, `/api/boards/${fake}/archived`],
        ['PATCH', `/api/boards/${f.boardId}`, `/api/boards/${fake}`, { title: 'Hijack' }],
        ['PATCH', `/api/boards/${f.boardId}/star`, `/api/boards/${fake}/star`, { starred: true }],
        ['POST', `/api/boards/${f.boardId}/restore`, `/api/boards/${fake}/restore`],
        ['GET', `/api/boards/${f.boardId}/members`, `/api/boards/${fake}/members`],
        ['POST', `/api/boards/${f.boardId}/members`, `/api/boards/${fake}/members`, { email: 'x@example.com' }],
        ['PATCH', `/api/boards/${f.boardId}/members/${f.memberId}`, `/api/boards/${fake}/members/${fake}`, { role: 'owner' }],
        ['DELETE', `/api/boards/${f.boardId}/members/${f.memberId}`, `/api/boards/${fake}/members/${fake}`],
        ['POST', `/api/boards/${f.boardId}/lists`, `/api/boards/${fake}/lists`, { title: 'Inject' }],
        ['PATCH', `/api/lists/${f.listId}`, `/api/lists/${fake}`, { title: 'Inject' }],
        ['PATCH', `/api/lists/${f.listId}/move`, `/api/lists/${fake}/move`, { previousListId: null, nextListId: null }],
        ['POST', `/api/lists/${f.listId}/restore`, `/api/lists/${fake}/restore`],
        ['POST', `/api/lists/${f.listId}/copy`, `/api/lists/${fake}/copy`, {}],
        ['POST', `/api/lists/${f.listId}/sort`, `/api/lists/${fake}/sort`, { by: 'title' }],
        ['POST', `/api/lists/${f.listId}/move-cards`, `/api/lists/${fake}/move-cards`, { targetListId: f.listId }],
        ['POST', `/api/lists/${f.listId}/archive-cards`, `/api/lists/${fake}/archive-cards`],
        ['POST', `/api/lists/${f.listId}/cards`, `/api/lists/${fake}/cards`, { title: 'Inject' }],
        ['GET', `/api/cards/${f.cardId}`, `/api/cards/${fake}`],
        ['PATCH', `/api/cards/${f.cardId}`, `/api/cards/${fake}`, { title: 'Inject' }],
        ['PATCH', `/api/cards/${f.cardId}/move`, `/api/cards/${fake}/move`, { listId: f.listId, previousCardId: null, nextCardId: null }],
        ['POST', `/api/cards/${f.cardId}/copy`, `/api/cards/${fake}/copy`, {}],
        ['POST', `/api/cards/${f.cardId}/restore`, `/api/cards/${fake}/restore`],
        ['PUT', `/api/cards/${f.cardId}/members/${f.memberId}`, `/api/cards/${fake}/members/${fake}`],
        ['DELETE', `/api/cards/${f.cardId}/members/${f.memberId}`, `/api/cards/${fake}/members/${fake}`],
        ['DELETE', `/api/cards/${f.cardId}`, `/api/cards/${fake}`],
        ['POST', `/api/boards/${f.boardId}/labels`, `/api/boards/${fake}/labels`, { name: 'X', color: '#112233' }],
        ['PATCH', `/api/labels/${f.labelId}`, `/api/labels/${fake}`, { name: 'X' }],
        ['DELETE', `/api/labels/${f.labelId}`, `/api/labels/${fake}`],
        ['PUT', `/api/cards/${f.cardId}/labels/${f.labelId}`, `/api/cards/${fake}/labels/${fake}`],
        ['DELETE', `/api/cards/${f.cardId}/labels/${f.labelId}`, `/api/cards/${fake}/labels/${fake}`],
        ['POST', `/api/cards/${f.cardId}/checklists`, `/api/cards/${fake}/checklists`, { title: 'X' }],
        ['PATCH', `/api/checklists/${f.groupId}`, `/api/checklists/${fake}`, { title: 'X' }],
        ['DELETE', `/api/checklists/${f.groupId}`, `/api/checklists/${fake}`],
        ['POST', `/api/cards/${f.cardId}/checklist`, `/api/cards/${fake}/checklist`, { title: 'X' }],
        ['PATCH', `/api/checklist/${f.itemId}`, `/api/checklist/${fake}`, { completed: true }],
        ['DELETE', `/api/checklist/${f.itemId}`, `/api/checklist/${fake}`],
        ['POST', `/api/cards/${f.cardId}/comments`, `/api/cards/${fake}/comments`, { body: 'X' }],
        ['PATCH', `/api/comments/${f.commentId}`, `/api/comments/${fake}`, { body: 'X' }],
        ['DELETE', `/api/comments/${f.commentId}`, `/api/comments/${fake}`],
        ['GET', `/api/attachments/${f.attachmentId}/download`, `/api/attachments/${fake}/download`],
        ['GET', `/api/attachments/${f.attachmentId}/preview`, `/api/attachments/${fake}/preview`],
        ['DELETE', `/api/attachments/${f.attachmentId}`, `/api/attachments/${fake}`],
      ];

      for (const [method, realPath, fakePath, body] of pairs) {
        const init = body !== undefined ? jsonInit(method, body) : { method };
        const realRes = await req(OUTSIDER, realPath, init);
        const fakeRes = await req(OUTSIDER, fakePath, init);

        const realErr = await expectApiError(realRes, 404, 'NOT_FOUND');
        const fakeErr = await expectApiError(fakeRes, 404, 'NOT_FOUND');
        expect(realErr, `${method} ${realPath} leaked existence`).toEqual(fakeErr);
      }
    });

    it('does not leak foreign board resources when referenced from a board the caller owns', async () => {
      const f = await seedFixture();
      const fake = '00000000-0000-4000-8000-000000000000';

      const ownBoard = (await (await req(OUTSIDER, '/api/boards', jsonInit('POST', { title: 'Own' }))).json()) as { id: string };
      const ownList = (await (await req(OUTSIDER, `/api/boards/${ownBoard.id}/lists`, jsonInit('POST', { title: 'Own List' }))).json()) as { id: string };
      const ownCard = (await (await req(OUTSIDER, `/api/lists/${ownList.id}/cards`, jsonInit('POST', { title: 'Own Card' }))).json()) as { id: string };

      // Move/copy card to inaccessible list -> 404 (identical to fake list ID, never 409)
      for (const [method, path, realBody, fakeBody] of [
        [
          'PATCH',
          `/api/cards/${ownCard.id}/move`,
          { listId: f.listId, previousCardId: null, nextCardId: null },
          { listId: fake, previousCardId: null, nextCardId: null },
        ],
        ['POST', `/api/cards/${ownCard.id}/copy`, { listId: f.listId }, { listId: fake }],
        ['POST', `/api/lists/${ownList.id}/move-cards`, { targetListId: f.listId }, { targetListId: fake }],
        ['POST', `/api/cards/${ownCard.id}/checklist`, { title: 'Item', checklistId: f.groupId }, { title: 'Item', checklistId: fake }],
      ] as const) {
        const realErr = await expectApiError(await req(OUTSIDER, path, jsonInit(method, realBody)), 404, 'NOT_FOUND');
        const fakeErr = await expectApiError(await req(OUTSIDER, path, jsonInit(method, fakeBody)), 404, 'NOT_FOUND');
        expect(realErr, `${method} ${path} leaked foreign resource`).toEqual(fakeErr);
      }

      // Attach foreign label -> 404 (identical to fake label ID)
      const realLabelErr = await expectApiError(
        await req(OUTSIDER, `/api/cards/${ownCard.id}/labels/${f.labelId}`, { method: 'PUT' }),
        404,
        'NOT_FOUND',
      );
      const fakeLabelErr = await expectApiError(
        await req(OUTSIDER, `/api/cards/${ownCard.id}/labels/${fake}`, { method: 'PUT' }),
        404,
        'NOT_FOUND',
      );
      expect(realLabelErr).toEqual(fakeLabelErr);

      // Assign unrelated real user vs fake UUID -> 400 VALIDATION_ERROR (identical)
      const realUserErr = await expectApiError(
        await req(OUTSIDER, `/api/cards/${ownCard.id}`, jsonInit('PATCH', { assigneeId: f.memberId })),
        400,
        'VALIDATION_ERROR',
      );
      const fakeUserErr = await expectApiError(
        await req(OUTSIDER, `/api/cards/${ownCard.id}`, jsonInit('PATCH', { assigneeId: fake })),
        400,
        'VALIDATION_ERROR',
      );
      expect(realUserErr).toEqual(fakeUserErr);

      // Set foreign attachment as cover -> 400 VALIDATION_ERROR (identical to fake attachment ID)
      const realAttErr = await expectApiError(
        await req(OUTSIDER, `/api/cards/${ownCard.id}`, jsonInit('PATCH', { coverAttachmentId: f.attachmentId })),
        400,
        'VALIDATION_ERROR',
      );
      const fakeAttErr = await expectApiError(
        await req(OUTSIDER, `/api/cards/${ownCard.id}`, jsonInit('PATCH', { coverAttachmentId: fake })),
        400,
        'VALIDATION_ERROR',
      );
      expect(realAttErr).toEqual(fakeAttErr);
    });

    it('uses 403 FORBIDDEN for authorized members lacking role/authorship, and 401 for unauthenticated requests', async () => {
      const f = await seedFixture();

      // Member (already has board access) attempting owner-only or author-only actions -> 403 FORBIDDEN
      await expectApiError(
        await req(MEMBER, `/api/boards/${f.boardId}`, jsonInit('PATCH', { title: 'Nope' })),
        403,
        'FORBIDDEN',
        'Only the owner can modify this board.',
      );
      await expectApiError(
        await req(MEMBER, `/api/boards/${f.boardId}/members`, jsonInit('POST', { email: OUTSIDER })),
        403,
        'FORBIDDEN',
        'Only owners can manage board members.',
      );
      await expectApiError(
        await req(MEMBER, `/api/comments/${f.commentId}`, jsonInit('PATCH', { body: 'Nope' })),
        403,
        'FORBIDDEN',
        'Only the author can edit this comment.',
      );
      await expectApiError(
        await req(MEMBER, `/api/comments/${f.commentId}`, { method: 'DELETE' }),
        403,
        'FORBIDDEN',
        'Only the author can delete this comment.',
      );
      await expectApiError(
        await req(MEMBER, `/api/attachments/${f.attachmentId}`, { method: 'DELETE' }),
        403,
        'FORBIDDEN',
        'Only the uploader or a board owner can delete this attachment.',
      );

      // Unauthenticated requests -> 401 UNAUTHORIZED (never leaking 404/403)
      const prodEnv: Env = {
        APP_ENV: 'production',
        DB: database,
        ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'],
      };
      for (const path of ['/api', '/api/me', `/api/boards/${f.boardId}`, '/api/boards/missing', '/api/search?q=x']) {
        const res = await app.request(`http://localhost${path}`, {}, prodEnv);
        await expectApiError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
      }
    });
  });

  describe('concurrent-delete PATCH races and internal error safety', () => {
    it.each([
      ['labels', '/api/labels/', { name: 'Updated' }, 'update "labels"'],
      ['checklists', '/api/checklists/', { title: 'Updated' }, 'update "checklists"'],
      ['checklist_items', '/api/checklist/', { completed: true }, 'update "checklist_items"'],
    ] as const)('returns 404 NOT_FOUND instead of empty 200 when %s disappears before PATCH update', async (table, prefix, body, sqlNeedle) => {
      const f = await seedFixture();
      const id = table === 'labels' ? f.labelId : table === 'checklists' ? f.groupId : f.itemId;
      const prepare = database.prepare.bind(database);
      let raced = false;
      const spy = vi.spyOn(database, 'prepare').mockImplementation((query) => {
        if (!raced && query.toLowerCase().startsWith(sqlNeedle)) {
          raced = true;
          sqlite.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
        }
        return prepare(query);
      });
      try {
        const res = await req(OWNER, prefix + id, jsonInit('PATCH', body));
        expect(raced).toBe(true);
        await expectApiError(res, 404, 'NOT_FOUND', 'Not found.');
      } finally {
        spy.mockRestore();
      }
    });

    it('returns 404 NOT_FOUND on PATCH /api/boards/:id/star if membership is revoked concurrently', async () => {
      const f = await seedFixture();
      const prepare = database.prepare.bind(database);
      let raced = false;
      const spy = vi.spyOn(database, 'prepare').mockImplementation((query) => {
        if (!raced && /^update "board_members"/i.test(query)) {
          raced = true;
          sqlite
            .prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?')
            .run(f.boardId, f.memberId);
        }
        return prepare(query);
      });
      try {
        const res = await req(MEMBER, `/api/boards/${f.boardId}/star`, jsonInit('PATCH', { starred: true }));
        expect(raced).toBe(true);
        await expectApiError(res, 404, 'NOT_FOUND', 'Board not found.');
      } finally {
        spy.mockRestore();
      }
    });

    it('never leaks stack traces or database errors on unhandled exceptions', async () => {
      const spy = vi.spyOn(database, 'prepare').mockImplementation(() => {
        throw new Error('SQLITE_CORRUPT: internal secret /Users/dev/apps/api/src/db/client.ts:42');
      });
      try {
        const getRes = await req(OWNER, '/api/boards');
        await expectApiError(getRes, 500, 'INTERNAL_ERROR', 'Something went wrong.');

        const postRes = await req(OWNER, '/api/boards', jsonInit('POST', { title: 'Test' }));
        await expectApiError(postRes, 500, 'INTERNAL_ERROR', 'Something went wrong.');

        const meRes = await req(OWNER, '/api/me');
        await expectApiError(meRes, 500, 'INTERNAL_ERROR', 'Unable to load account.');
      } finally {
        spy.mockRestore();
      }
    });
  });
});
