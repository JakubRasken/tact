import { createHmac, pbkdf2Sync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../apps/api/src/db/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardDetail } from '@tact/shared';
import type { boardExport } from '../apps/api/src/db/details';
import type { Env } from '../apps/api/src/env';
import app from '../apps/api/src/index';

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
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (value === null || value === undefined) {
    return null;
  }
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

const D1_MAX_BOUND_PARAMS = 100;
const D1_MAX_LIKE_PATTERN_BYTES = 50;

function assertD1Limits(sql: string, params: readonly SqlValue[]) {
  if (params.length > D1_MAX_BOUND_PARAMS) {
    throw new Error(
      `D1_ERROR: too many SQL variables (${params.length} > ${D1_MAX_BOUND_PARAMS})`,
    );
  }
  if (!/\b(?:LIKE|GLOB)\b/i.test(sql)) return;
  let paramIndex = 0;
  for (let i = 0; i < sql.length; i++) {
    if (sql[i] !== '?') continue;
    const before = sql.slice(0, i).trimEnd();
    if (/\b(?:LIKE|GLOB)$/i.test(before)) {
      const value = params[paramIndex];
      if (
        typeof value === 'string' &&
        Buffer.byteLength(value, 'utf8') > D1_MAX_LIKE_PATTERN_BYTES
      ) {
        throw new Error(
          `D1_ERROR: LIKE or GLOB pattern too complex (${Buffer.byteLength(value, 'utf8')} > ${D1_MAX_LIKE_PATTERN_BYTES} bytes)`,
        );
      }
    }
    paramIndex++;
  }
}

// Run a second real request after the first move planned its placement, before UPDATE RETURNING.
let beforeCardUpdate: (() => Promise<void>) | undefined;
let beforeListUpdate: (() => Promise<void>) | undefined;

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
    assertD1Limits(this.sql, this.params);
    const statement = this.sqlite.prepare(this.sql);
    const row = statement.get(...this.params) as Row | undefined;
    if (!row) {
      return null;
    }
    if (columnName !== undefined) {
      return (row[columnName] as T | null) ?? null;
    }
    return row as unknown as T;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    assertD1Limits(this.sql, this.params);
    if (beforeCardUpdate && /^\s*update "cards"/i.test(this.sql)) {
      const interleave = beforeCardUpdate;
      beforeCardUpdate = undefined;
      await interleave();
    }
    if (beforeListUpdate && /^\s*update "lists"/i.test(this.sql)) {
      const interleave = beforeListUpdate;
      beforeListUpdate = undefined;
      await interleave();
    }
    const statement = this.sqlite.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement.all(...this.params) as unknown as T[];
  }

  async all<T = Row>(): Promise<TestD1Result<T>> {
    return this.executeAll<T>();
  }

  async run<T = Row>(): Promise<TestD1Result<T>> {
    assertD1Limits(this.sql, this.params);
    const statement = this.sqlite.prepare(this.sql);
    const { changes, lastInsertRowid } = statement.run(...this.params);
    return makeResult<T>([], Number(changes), Number(lastInsertRowid));
  }

  executeAll<T = Row>(): TestD1Result<T> {
    assertD1Limits(this.sql, this.params);
    const statement = this.sqlite.prepare(this.sql);
    if (!returnsRows(this.sql)) {
      const { changes, lastInsertRowid } = statement.run(...this.params);
      return makeResult<T>([], Number(changes), Number(lastInsertRowid));
    }
    const rows = statement.all(...this.params) as unknown as T[];
    return makeResult(rows);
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
  for (const sql of migrationSql) {
    sqlite.exec(sql);
  }
  return sqlite;
}

let sqlite: DatabaseSync;
let database: Env['DB'];
const attachments = {} as unknown as Env['ATTACHMENTS'];

function developmentEnv(email: string): Env {
  return {
    APP_ENV: 'development',
    DEV_USER_EMAIL: email,
    DB: database,
    ATTACHMENTS: attachments,
  };
}

function productionEnv(): Env {
  return {
    APP_ENV: 'production',
    DB: database,
    ATTACHMENTS: attachments,
  };
}

async function request(
  email: string,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return app.request(`http://localhost${path}`, init, developmentEnv(email));
}

function jsonRequest(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

interface ErrorBody {
  error: {
    code: string;
    message: string;
  };
}

async function expectError(
  response: Response,
  status: number,
  code: string,
  message: string,
): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('Content-Type')).toMatch(/^application\/json\b/);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await readJson<ErrorBody>(response)).toEqual({
    error: { code, message },
  });
}

type BoardRole = 'owner' | 'member';

interface UserBody {
  id: string;
  email: string;
}

interface BoardBody {
  id: string;
  title: string;
  role: BoardRole;
}

interface ListBody {
  id: string;
  boardId: string;
  title: string;
  position: number;
}

interface CardBody {
  updatedAt: string;
  id: string;
  listId: string;
  title: string;
  description: string;
  completed: boolean;
  position: number;
  dueDate: string | null;
  assigneeId: string | null;
}

interface MemberBody {
  id: string;
  email: string;
  role: BoardRole;
}

interface CommentBody {
  id: string;
  cardId: string;
  userId: string;
  body: string;
  createdAt: string;
  email: string;
}

interface CardDetailBody extends CardBody {
  comments: CommentBody[];
}

interface SearchResultBody {
  id: string;
  title: string;
  boardId: string;
  boardTitle: string;
  listTitle: string;
}

interface SearchBody {
  results: SearchResultBody[];
  nextOffset: number | null;
}

async function me(email: string): Promise<UserBody> {
  const response = await request(email, '/api/me');
  expect(response.status).toBe(200);
  return readJson<UserBody>(response);
}

async function createBoard(email: string, title: string): Promise<BoardBody> {
  const response = await request(
    email,
    '/api/boards',
    jsonRequest('POST', { title }),
  );
  expect(response.status).toBe(201);
  return readJson<BoardBody>(response);
}

async function createList(
  email: string,
  boardId: string,
  title: string,
): Promise<ListBody> {
  const response = await request(
    email,
    `/api/boards/${boardId}/lists`,
    jsonRequest('POST', { title }),
  );
  expect(response.status).toBe(201);
  return readJson<ListBody>(response);
}

async function createCard(
  email: string,
  listId: string,
  title: string,
): Promise<CardBody> {
  const response = await request(
    email,
    `/api/lists/${listId}/cards`,
    jsonRequest('POST', { title }),
  );
  expect(response.status).toBe(201);
  return readJson<CardBody>(response);
}

async function addMember(
  ownerEmail: string,
  boardId: string,
  email: string,
  role: BoardRole = 'member',
): Promise<MemberBody> {
  const response = await request(
    ownerEmail,
    `/api/boards/${boardId}/members`,
    jsonRequest('POST', { email, role }),
  );
  expect(response.status).toBe(201);
  return readJson<MemberBody>(response);
}

describe('Tact API', () => {
  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
  });

  afterEach(() => {
    beforeCardUpdate = undefined;
    beforeListUpdate = undefined;
    sqlite.close();
  });

  describe('Trello board import', () => {
    const email = 'owner@example.com';
    const send = (data: unknown, user = email) =>
      request(user, '/api/imports/trello', jsonRequest('POST', data));
    const fixture = {
      id: 'source', name: 'Roadmap', desc: 'Board notes',
      lists: [{ id: 'old', name: 'Old', closed: true, pos: 20 }, { id: 'todo', name: 'Todo', pos: 10 }],
      labels: [{ id: 'red', name: 'Urgent', color: 'red' }],
      cards: [
        { id: 'b', name: 'Later', idList: 'todo', pos: 2, closed: true },
        { id: 'a', name: 'First', idList: 'todo', pos: 1, desc: 'Details',
          due: '2026-03-04T12:00:00.000Z', dueComplete: true, idLabels: ['red'],
          labels: [{ id: 'red', name: 'Urgent', color: 'red' }], idChecklists: ['group'] },
        { id: 'c', name: 'Hidden', idList: 'old' },
      ],
      checklists: [{ id: 'group', name: 'Launch', idCard: 'a', checkItems: [
        { id: 'two', name: 'Ship', state: 'incomplete', pos: 2 },
        { id: 'one', name: 'Test', state: 'complete', pos: 1 },
      ] }],
    };

    it('round-trips the hierarchy and archive states and preserves local edits on retry', async () => {
      const response = await send(fixture);
      expect(response.status).toBe(201);
      const { id } = await readJson<{ id: string }>(response);
      const path = '/api/boards/' + id;
      expect(await (await request(email, path + '/export')).json()).toMatchObject({
        title: 'Roadmap', description: 'Board notes', role: 'owner',
        lists: [
          { title: 'Todo', cards: [
            { title: 'First', description: 'Details', completed: true, dueDate: '2026-03-04',
              badges: { labels: [{ name: 'Urgent', color: '#eb5a46' }], total: 2, done: 1 },
              checklists: [{ title: 'Launch' }],
              checklist: [{ title: 'Test', completed: true }, { title: 'Ship', completed: false }] },
            { title: 'Later', archived: true },
          ] },
          { title: 'Old', archived: true, cards: [{ title: 'Hidden', archived: false }] },
        ],
      });
      await request(email, path, jsonRequest('PATCH', { title: 'Edited' }));
      expect(await (await send(fixture)).json()).toEqual({ id, created: false, archived: false });
      expect(await (await request(email, path)).json()).toMatchObject({
        title: 'Edited', lists: [{ cards: [{ title: 'First' }] }],
      });
      expect(sqlite.prepare('SELECT count(*) AS n FROM cards').get()).toMatchObject({ n: 3 });
      const other = await send({ ...fixture, closed: true }, 'second@example.com');
      expect(await other.json()).toMatchObject({ id: expect.not.stringMatching(id), archived: true, created: true });
    });

    it('rejects broken references and duplicate IDs without creating a board', async () => {
      expect((await send({ ...fixture, lists: [] })).status).toBe(400);
      expect((await send({ ...fixture, cards: [...fixture.cards, fixture.cards[0]] })).status).toBe(400);
      expect((await send({ ...fixture, checklists: [] })).status).toBe(400);
      expect(await (await request(email, '/api/boards')).json()).toEqual([]);
    });

    it('imports over 100 cards and ignores unrelated Trello history', async () => {
      const cards = Array.from({ length: 125 }, (_, i) => ({
        id: String(i), name: 'Task ' + i, idList: 'todo', desc: 'x'.repeat(2000),
      }));
      expect((await send({ ...fixture, cards, checklists: [], actions: cards })).status).toBe(201);
      expect(sqlite.prepare('SELECT count(*) AS n FROM cards').get()).toMatchObject({ n: 125 });
    });
  });

  it('proxies the agents overview without D1 statements', async () => {
    const statements = vi.spyOn(sqlite, 'prepare');
    const email = 'owner@example.com';
    const hub = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      tasks: [], runners: [], generated_at: new Date().toISOString(),
    }));
    try {
      const response = await app.request('http://localhost/api/agents/overview', {}, {
        ...developmentEnv(email), HELICON_OWNER_EMAIL: email, HELICON_TOKEN: 'fixture',
      });
      expect(response.status).toBe(200);
      expect(hub).toHaveBeenCalledOnce();
      expect(statements).not.toHaveBeenCalled();
    } finally {
      hub.mockRestore();
      statements.mockRestore();
    }
  });

  function populateBoard(listCount: number, cardsPerList: number) {
    sqlite.exec(`
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<${listCount})
      INSERT INTO lists(id,board_id,title,position,created_at,updated_at)
        SELECT 'l'||n,id,'List '||n,n,created_at,updated_at FROM boards,seq;
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<${cardsPerList})
      INSERT INTO cards(id,list_id,title,description,position,created_at,updated_at)
        SELECT id||'-'||n,id,'Task '||n,'',n,created_at,updated_at FROM lists,seq;
      INSERT INTO labels SELECT 'tag',id,'Priority','red' FROM boards;
      INSERT INTO card_labels SELECT id,'tag' FROM cards;
      INSERT INTO card_members SELECT cards.id,users.id FROM cards,users;
      INSERT INTO checklists SELECT 'g'||id,id,'Steps',1 FROM cards;
      INSERT INTO checklist_items(id,card_id,title,position,completed,checklist_id)
        SELECT card_id||'-'||n,card_id,'Step',n,n=1,id FROM checklists,
          (SELECT 1 n UNION ALL SELECT 2 UNION ALL SELECT 3);
      INSERT INTO comments(id,card_id,user_id,body,created_at)
        SELECT cards.id||'-'||n,cards.id,users.id,'Note',cards.created_at
        FROM cards,users,(SELECT 1 n UNION ALL SELECT 2);
    `);
  }

  it('pages a 1,000-card board without losing cards or truncating the export', async () => {
    const email = 'reader@example.com';
    const board = await createBoard(email, 'Scale');
    populateBoard(20, 50);
    sqlite.exec(`
      UPDATE cards SET archived_at = updated_at WHERE position > 44;
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<103)
      INSERT INTO comments(id,card_id,user_id,body,created_at)
        SELECT 'note'||n,'l1-1',id,'Discussion',created_at FROM users,seq;
    `);
    const path = '/api/boards/' + board.id;
    const ids = (start: number, count: number) => Array.from({ length: 20 }, (_, i) =>
      Array.from({ length: count }, (_, j) => `l${i + 1}-${start + j}`)).flat();
    const active = ids(1, 44);
    const statements = vi.spyOn(sqlite, 'prepare');
    async function page<T>(url: string, budget: number, next: number | null) {
      statements.mockClear();
      const start = performance.now();
      const response = await request(email, url);
      const body = await response.text();
      const ms = performance.now() - start;
      const queries = statements.mock.calls.length;
      if (process.env.TACT_SCALE_REPORT) {
        console.info(url, { queries, bytes: Buffer.byteLength(body), ms });
      }
      expect(response.status, url).toBe(200);
      expect(queries, url).toBeLessThanOrEqual(budget);
      expect(response.headers.get('X-Next-Offset')).toBe(next?.toString() ?? null);
      return JSON.parse(body) as T;
    }

    for (const offset of [0, 250, 500, 750]) {
      const data = await page<BoardDetail>(path + '?offset=' + offset, 6, offset < 750 ? offset + 250 : null);
      const cards = data.lists.flatMap(list => list.cards);
      expect(cards.map(card => card.id)).toEqual(active.slice(offset, offset + 250));
      expect(cards.every(card => card.badges?.total === 3 && card.badges.labels.length === 1)).toBe(true);
    }
    for (let offset = 0; offset < active.length; offset += 50) {
      const data = await page<SearchBody>('/api/search?q=Task&offset=' + offset, 2, null);
      expect(data.results.map(card => card.id)).toEqual(active.slice(offset, offset + 50));
      expect(data.nextOffset).toBe(offset + 50 < active.length ? offset + 50 : null);
    }

    type Archive = { cards: { id: string }[] };
    const archive = await page<Archive>(path + '/archived', 4, 100);
    const tail = await page<Archive>(path + '/archived?offset=100', 4, null);
    expect(archive.cards).toHaveLength(100);
    expect([...archive.cards, ...tail.cards].map(card => card.id).sort()).toEqual(ids(45, 6).sort());
    const first = await page<CardDetailBody>('/api/cards/l1-1', 9, 100);
    const last = await page<CardDetailBody>('/api/cards/l1-1?offset=100', 9, null);
    expect(first.comments).toHaveLength(100);
    expect(new Set([...first.comments, ...last.comments].map(c => c.id)).size).toBe(105);

    type Snapshot = NonNullable<Awaited<ReturnType<typeof boardExport>>>;
    const snapshot = await page<Snapshot>(path + '/export', 12, null);
    expect(snapshot.lists).toHaveLength(20);
    const cards = snapshot.lists.flatMap(list => list.cards);
    expect(cards.map(card => card.id)).toEqual(ids(1, 50));
    expect(cards.filter(card => card.archived).map(card => card.id)).toEqual(ids(45, 6));
    for (const card of cards) {
      expect(card.badges.labels).toHaveLength(1);
      expect(card.checklists).toHaveLength(1);
      expect(card.checklist).toHaveLength(3);
      expect(card.comments).toHaveLength(card.id === 'l1-1' ? 105 : 2);
      expect(card.comments.every(comment => comment.cardId === card.id)).toBe(true);
    }
    statements.mockRestore();
  });

  it('keeps GET statement budgets on a populated 200-card board', async () => {
    const email = 'reader@example.com';
    const board = await createBoard(email, 'Budget');
    populateBoard(10, 20);

    // Each execution prepares one SQLite statement, including each batch entry.
    const statements = vi.spyOn(sqlite, 'prepare');
    type Snapshot = NonNullable<Awaited<ReturnType<typeof boardExport>>>;
    async function get<T>(path: string, budget: number) {
      statements.mockClear();
      const response = await request(email, '/api/' + path);
      expect(response.status, path).toBe(200);
      expect.soft(statements.mock.calls.length, path).toBeLessThanOrEqual(budget);
      return readJson<T>(response);
    }

    expect(await get<BoardBody[]>('boards', 2)).toHaveLength(1);
    const path = 'boards/' + board.id;
    const load = await get<BoardDetail>(path, 6);
    expect(load.lists).toHaveLength(10);
    for (const list of load.lists) {
      expect(list.cards).toHaveLength(20);
      for (const card of list.cards) {
        expect(card.badges).toMatchObject({ total: 3, done: 1, comments: 2 });
      }
    }
    expect((await get<SearchBody>('search?q=Task', 2)).results).toHaveLength(50);
    expect((await get<CardDetailBody>('cards/l1-1', 9)).comments).toHaveLength(2);
    const exported = await get<Snapshot>(path + '/export', 12);
    expect(exported.lists).toHaveLength(10);
    // Statement count alone misses repeated scans inside IN subqueries.
    expect(statements.mock.calls.filter(([sql]) => sql.includes('json_each'))).toHaveLength(4);
    for (const list of exported.lists) {
      expect(list.cards).toHaveLength(20);
      for (const card of list.cards) {
        expect(card.checklists).toHaveLength(1);
        expect(card.checklist).toHaveLength(3);
        expect(card.comments).toHaveLength(2);
        expect(card.comments.every((comment: CommentBody) => comment.cardId === card.id)).toBe(true);
      }
    }

    // Above the JSON threshold, keep the full export including archived cards.
    sqlite.exec(`
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<801)
      INSERT INTO cards(id,list_id,title,description,position,created_at,updated_at,archived_at)
        SELECT 'extra'||n,id,'Old','',20+n,created_at,updated_at,updated_at
        FROM lists,seq WHERE id='l1';
      INSERT INTO comments(id,card_id,user_id,body,created_at)
        SELECT 'last','extra801',id,'Archived note',created_at FROM users;
    `);
    const large = await get<Snapshot>(path + '/export', 12);
    expect(statements.mock.calls.some(([sql]) => sql.includes('json_each'))).toBe(false);
    expect(large.lists[0].cards).toHaveLength(821);
    expect(large.lists[0].cards.at(-1)).toMatchObject({
      id: 'extra801', archived: true, comments: [{ body: 'Archived note' }],
    });
    statements.mockRestore();
  });

  // docs/roles-and-permissions.md §2.1–2.9. Paths follow apps/api/src/routes/*.ts.
  describe('owner sessions', () => {
    const origin = 'https://tact.example';
    const password = 'test-only-password-fixture';
    const salt = Buffer.alloc(16, 7);
    const key = pbkdf2Sync(password, salt, 100000, 32, 'sha256');
    const verifier = createHmac('sha256', key).update('tact-owner-v1').digest('hex');
    const configured = () => ({
      ...productionEnv(), OWNER_EMAIL: 'Owner@example.com',
      OWNER_PASSWORD_HASH: 'v1:' + salt.toString('hex') + ':' + verifier,
    });
    function login(value = password, source = origin) {
      return app.request(origin + '/api/auth/login', {
        method: 'POST', headers: { Origin: source, 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: value, email: 'other@example.com' }),
      }, configured());
    }
    function me(cookie: string, env = configured()) {
      return app.request(origin + '/api/me', { headers: { cookie } }, env);
    }

    it('smoke tests one owner session from board creation through card archive', async () => {
      const session = await login();
      expect(session.status).toBe(204);
      const cookie = session.headers.get('Set-Cookie')!.split(';')[0];
      const send = (path: string, method = 'GET', body?: unknown) =>
        app.request(origin + '/api' + path, {
          ...jsonRequest(method, body),
          headers: { cookie, Origin: origin, 'Content-Type': 'application/json' },
        }, configured());
      async function get<T>(path: string) {
        const response = await send(path);
        expect(response.status).toBe(200);
        return readJson<T>(response);
      }
      async function create(path: string, title: string) {
        const response = await send(path, 'POST', { title });
        expect(response.status).toBe(201);
        return (await readJson<{ id: string }>(response)).id;
      }

      expect(await get<UserBody>('/me')).toMatchObject({ email: 'owner@example.com' });
      const boardId = await create('/boards', 'Release');
      const path = '/boards/' + boardId;
      const board = () => get<BoardDetail>(path);
      expect(await board()).toMatchObject({ id: boardId, title: 'Release', role: 'owner', lists: [] });

      const todo = await create(path + '/lists', 'Todo');
      expect((await board()).lists).toMatchObject([{ id: todo, title: 'Todo', cards: [] }]);
      const done = await create(path + '/lists', 'Done');
      expect((await board()).lists[1]).toMatchObject({ id: done, title: 'Done', cards: [] });

      const id = await create('/lists/' + todo + '/cards', 'Draft');
      const card = '/cards/' + id;
      expect((await board()).lists[0].cards).toMatchObject([{ id, title: 'Draft', listId: todo }]);
      const title = 'Ship release';
      expect((await send(card, 'PATCH', { title })).status).toBe(200);
      expect(await get<CardBody>(card)).toMatchObject({ id, title, listId: todo });

      const move = { listId: done, previousCardId: null, nextCardId: null };
      expect((await send(card + '/move', 'PATCH', move)).status).toBe(200);
      expect((await board()).lists).toMatchObject([
        { id: todo, cards: [] },
        { id: done, cards: [{ id, title, listId: done }] },
      ]);
      const search = () => get<SearchBody>('/search?q=Ship');
      expect((await search()).results).toMatchObject([{ id, title, boardId, listTitle: 'Done' }]);

      expect((await send(card, 'PATCH', { archived: true })).status).toBe(204);
      expect((await board()).lists.flatMap(list => list.cards)).toEqual([]);
      expect(await get(path + '/archived')).toMatchObject({ cards: [{ id, listId: done }] });
      expect((await search()).results).toEqual([]);
    });

    it('binds a secure session to the existing owner and revokes it on logout', async () => {
      const existing = await request('owner@example.com', '/api/me');
      const response = await login();
      expect(response.status).toBe(204);
      const header = response.headers.get('Set-Cookie')!;
      for (const flag of ['__Host-tact=', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', 'Max-Age=43200']) {
        expect(header).toContain(flag);
      }
      const cookie = header.split(';')[0];
      expect(await (await me(cookie)).json()).toEqual(await existing.json());
      expect((await me(cookie + '0')).status).toBe(401);
      expect((await me(cookie, { ...configured(), OWNER_EMAIL: 'other@example.com' })).status).toBe(401);
      const logout = await app.request(origin + '/api/auth/logout', {
        method: 'POST', headers: { cookie, Origin: origin },
      }, configured());
      expect(logout.status).toBe(204);
      expect(logout.headers.get('Set-Cookie')).toContain('Max-Age=0');
      expect((await me(cookie)).status).toBe(401);
    });

    it('rejects expired sessions and cross-origin logins', async () => {
      expect((await login(password, 'https://other.example')).status).toBe(403);
      const cookie = (await login()).headers.get('Set-Cookie')!.split(';')[0];
      sqlite.exec('UPDATE owner_sessions SET expires = 0');
      expect((await me(cookie)).status).toBe(401);
    });

    it('limits failed attempts across requests until the window expires', async () => {
      for (let i = 0; i < 5; i++) expect((await login('wrong')).status).toBe(401);
      expect((await login()).status).toBe(429);
      sqlite.exec('UPDATE login_limits SET expires = 0');
      expect((await login()).status).toBe(204);
    });
  });

  describe('mutation permissions', () => {
    const roles = ['anonymous', 'outsider', 'member', 'owner'] as const;
    type Statuses = readonly [number, number, number, number];
    const shared = (status: number): Statuses => [401, 404, status, status];
    const admin = (status: number): Statuses => [401, 404, 403, status];
    const hidden: Statuses = [401, 404, 404, 404];
    const title = { title: 'Changed' };
    const archive = { archived: true };
    const label = { name: 'Changed', color: '#123456' };
    const invite = { email: 'new@example.com' };
    const comment = { body: 'Changed' };
    type Case = [method: string, path: string, statuses: Statuses, body?: unknown, variant?: string];
    const cases: Case[] = [
      // boards.ts and members.ts, including the last-owner triggers in 0004_sharing.sql
      ['POST', '/imports/trello', [401, 201, 201, 201], { id: 'source', name: 'New', lists: [], cards: [] }],
      ['POST', '/boards', [401, 201, 201, 201], title],
      ['PATCH', '/boards/:board', admin(200), title],
      ['PATCH', '/boards/:board', admin(204), archive, 'archive'],
      ['POST', '/boards/:board/restore', admin(200), {}, 'archived board'],
      ['PATCH', '/boards/:board/star', shared(200), { starred: true }],
      ['DELETE', '/boards/:board', hidden],
      ['POST', '/boards/:board/members', admin(201), invite],
      ['POST', '/boards/:board/members', admin(409), { email: 'other@example.com' }, 'duplicate'],
      ['POST', '/boards/:board/members', admin(201), { ...invite, role: 'owner' }, 'invite owner'],
      ['PATCH', '/boards/:board/members/:other', admin(204), { role: 'owner' }],
      ['PATCH', '/boards/:board/members/:co', admin(204), { role: 'member' }],
      ['DELETE', '/boards/:board/members/:other', admin(204)],
      ['DELETE', '/boards/:board/members/:co', admin(204)],
      ['PATCH', '/boards/:board/members/:self', admin(204), 'change role'],
      ['DELETE', '/boards/:board/members/:self', shared(204)],
      ['PATCH', '/boards/:board/members/:self', admin(409), 'change role', 'last owner'],
      ['DELETE', '/boards/:board/members/:self', [401, 404, 204, 409], undefined, 'last owner'],
      ['POST', '/boards/:board/members', hidden, invite, 'archived board'],
      ['PATCH', '/boards/:board/members/:other', hidden, { role: 'owner' }, 'archived board'],
      ['DELETE', '/boards/:board/members/:self', hidden, undefined, 'archived board'],

      // lists.ts
      ['POST', '/boards/:board/lists', shared(201), title],
      ['PATCH', '/lists/:list', shared(200), title],
      ['PATCH', '/lists/:list', shared(204), archive, 'archive'],
      ['PATCH', '/lists/:list/move', shared(200), 'move list'],
      ['POST', '/lists/:list/restore', shared(200), {}, 'archived list'],
      ['POST', '/lists/:list/copy', shared(201), title],
      ['POST', '/lists/:list/sort', shared(204), { by: 'title' }],
      ['POST', '/lists/:list/move-cards', shared(204), 'move all'],
      ['POST', '/lists/:list/archive-cards', shared(204), {}],
      ['DELETE', '/lists/:list', hidden],

      // cards.ts
      ['POST', '/lists/:list/cards', shared(201), title],
      ['PATCH', '/cards/:card', shared(200), title],
      ['PATCH', '/cards/:card', shared(200), 'assign', 'legacy assignment'],
      ['PUT', '/cards/:card/members/:other', shared(204)],
      ['DELETE', '/cards/:card/members/:other', shared(204)],
      ['PATCH', '/cards/:card/move', shared(200), 'move card'],
      ['POST', '/cards/:card/copy', shared(201), title],
      ['PATCH', '/cards/:card', shared(204), archive, 'archive'],
      ['POST', '/cards/:card/restore', shared(200), {}, 'archived card'],
      ['POST', '/cards/:card/restore', shared(200), {}, 'both archived'],

      // details.ts
      ['POST', '/boards/:board/labels', shared(201), label],
      ['PATCH', '/labels/:label', shared(200), label],
      ['DELETE', '/labels/:label', shared(204)],
      ['PUT', '/cards/:card/labels/:label', shared(204)],
      ['DELETE', '/cards/:card/labels/:label', shared(204)],
      ['POST', '/cards/:card/checklists', shared(201), title],
      ['PATCH', '/checklists/:group', shared(200), title],
      ['DELETE', '/checklists/:group', shared(204)],
      ['POST', '/cards/:card/checklist', shared(201), title],
      ['PATCH', '/checklist/:item', shared(200), { ...title, completed: true }],
      ['DELETE', '/checklist/:item', shared(204)],
      ['POST', '/cards/:card/comments', shared(201), comment],
      ['PATCH', '/comments/:comment', shared(200), comment, 'author'],
      ['DELETE', '/comments/:comment', shared(204), undefined, 'author'],
      ['PATCH', '/comments/:comment', shared(403), comment, 'non-author'],
      ['DELETE', '/comments/:comment', shared(403), undefined, 'non-author'],

      // attachments.ts
      ['POST', '/cards/:card/attachments', shared(201), 'upload'],
      ['DELETE', '/attachments/:file', admin(204), undefined, 'other uploader'],
      ['DELETE', '/attachments/:file', shared(204), undefined, 'uploader'],
      ['DELETE', '/cards/:card', shared(204)],
      ['DELETE', '/cards/:card', shared(204), undefined, 'archived card'],
      ['DELETE', '/cards/:card', hidden, undefined, 'both archived'],

      // agents.ts checks the configured email independently of board membership.
      ['POST', '/agents/tasks/:task/approve', [401, 403, 403, 403], {}],
      ['POST', '/agents/tasks/:task/approve', [401, 204, 204, 204], {}, 'Helicon owner'],
      ['POST', '/agents/tasks/:task/approve', [401, 503, 503, 503], {}, 'unconfigured'],
    ];

    it('covers every registered mutation, plus the two unsupported deletes', () => {
      const signature = (method: string, path: string) =>
        method + ' ' + path.replace(/:\w+/g, ':id');
      const registered = app.routes
        .filter(({ method }) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
        .map(({ method, path }) => signature(method, path));
      const covered = cases.map(([method, path]) => signature(method, '/api' + path));
      // Session endpoints are exercised separately with real cookies above.
      covered.push('POST /api/auth/login', 'POST /api/auth/logout');
      expect(new Set(covered)).toEqual(new Set([
        ...registered, 'DELETE /api/boards/:id', 'DELETE /api/lists/:id',
      ]));
    });

    describe.each(roles)('%s', (role) => {
      it.each(cases)('%s %s %s %j %s', async (method, path, statuses, body, variant) => {
        const owner = 'owner@example.com';
        const email = role + '@example.com';
        const self = await me(email);
        const board = await createBoard(owner, 'Board');
        await addMember(owner, board.id, 'member@example.com');
        const other = await addMember(owner, board.id, 'other@example.com');
        const co = await addMember(owner, board.id, 'co@example.com',
          variant === 'last owner' ? 'member' : 'owner');
        const list = await createList(owner, board.id, 'Source');
        const target = await createList(owner, board.id, 'Target');
        const card = await createCard(owner, list.id, 'Z');
        await createCard(owner, list.id, 'A');
        const ids: Record<string, string> = {
          task: 'test', board: board.id, list: list.id, card: card.id, self: self.id, other: other.id, co: co.id,
        };
        async function seed(key: string, url: string, data: unknown) {
          const response = await request(other.email, '/api' + url, jsonRequest('POST', data));
          expect(response.status).toBe(201);
          ids[key] = (await readJson<{ id: string }>(response)).id;
        }
        if (path.includes(':label')) {
          await seed('label', '/boards/' + board.id + '/labels', { ...label, name: 'Original' });
          if (method === 'DELETE')
            sqlite.prepare('INSERT INTO card_labels(card_id,label_id) VALUES (?,?)').run(card.id, ids.label!);
        }
        if (path.includes(':group')) await seed('group', '/cards/' + card.id + '/checklists', { title: 'Group' });
        if (path.includes(':item')) await seed('item', '/cards/' + card.id + '/checklist', { title: 'Item' });
        if (path.includes(':comment')) {
          await seed('comment', '/cards/' + card.id + '/comments', { body: 'Original' });
          if (variant === 'author') sqlite.prepare('UPDATE comments SET user_id=?').run(self.id);
        }
        if (method === 'DELETE' && path.includes('/cards/:card/members'))
          sqlite.prepare('INSERT INTO card_members(card_id,user_id) VALUES (?,?)').run(card.id, other.id);
        if (path.includes(':file') || (method === 'DELETE' && path === '/cards/:card')) {
          ids.file = 'file';
          sqlite.prepare("INSERT INTO attachments(id,card_id,user_id,object_key,filename,content_type,size,created_at) VALUES ('file',?,?,'key','f','text/plain',1,'t')")
            .run(card.id, variant === 'uploader' ? self.id : other.id);
        }
        if (variant === 'archived board') sqlite.exec("UPDATE boards SET archived_at='t'");
        if (variant === 'archived list' || variant === 'both archived')
          sqlite.prepare("UPDATE lists SET archived_at='t' WHERE id=?").run(list.id);
        if (variant === 'archived card' || variant === 'both archived')
          sqlite.prepare("UPDATE cards SET archived_at='t' WHERE id=?").run(card.id);

        const payloads: Record<string, unknown> = {
          'change role': { role: role === 'owner' ? 'member' : 'owner' },
          'move list': { previousListId: target.id, nextListId: null },
          'move all': { targetListId: target.id },
          'move card': { listId: target.id, previousCardId: null, nextCardId: null },
          assign: { assigneeId: other.id },
        };
        const init = jsonRequest(method, typeof body === 'string' ? payloads[body] : body);
        if (body === 'upload') {
          const form = new FormData();
          form.append('file', new File(['x'], 'test.txt'));
          delete init.headers;
          init.body = form;
        }
        const env = role === 'anonymous' ? productionEnv() : developmentEnv(email);
        const bucket = { put: vi.fn(), delete: vi.fn() };
        env.ATTACHMENTS = bucket as unknown as Env['ATTACHMENTS'];
        if (variant !== 'unconfigured') {
          env.HELICON_OWNER_EMAIL = variant === 'Helicon owner' ? email : 'agent@example.com';
          env.HELICON_TOKEN = crypto.randomUUID();
        }
        const url = 'http://localhost/api' + path.replace(/:(\w+)/g, (_, key) => ids[key]!);
        const snapshot = () => Object.values(schema).map(table =>
          sqlite.prepare('SELECT * FROM ' + getTableConfig(table).name).all());
        const before = snapshot();
        const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
        try {
          const expected = statuses[roles.indexOf(role)];
          const response = await app.request(url, init, env);
          if (expected === 401) {
            await expectError(response, 401, 'UNAUTHORIZED', 'Authentication required.');
          } else {
            expect(response.status).toBe(expected);
          }
          if (response.status >= 400) {
            expect(snapshot()).toEqual(before);
            expect(bucket.put).not.toHaveBeenCalled();
            expect(bucket.delete).not.toHaveBeenCalled();
            expect(upstream).not.toHaveBeenCalled();
          } else if (path.startsWith('/agents/')) {
            expect(upstream).toHaveBeenCalledTimes(1);
          } else {
            expect(snapshot()).not.toEqual(before);
          }
        } finally {
          upstream.mockRestore();
        }
      });
    });
  });

  it('migrates a fresh database to the tables, columns and indexes used by the API', () => {
    const tables = Object.values(schema).map((table) => getTableConfig(table));
    const names = sqlite.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
    ).all();
    expect(names.map((row) => row.name)).toEqual(tables.map((t) => t.name).sort());

    for (const { name, columns, indexes } of tables) {
      const fields = sqlite.prepare('SELECT name FROM pragma_table_info(?) ORDER BY name').all(name);
      expect(fields.map((row) => row.name), name).toEqual(columns.map((c) => c.name).sort());

      const expected = indexes.map(({ config }) => ({
        name: config.name,
        isUnique: Number(config.unique),
        columns: config.columns.map((column) => 'name' in column ? column.name : undefined),
      }));
      // Drizzle declares email uniqueness on the column, SQL uses a named index.
      if (name === 'users') {
        expected.push({ name: 'users_email_unique', isUnique: 1, columns: ['email'] });
      }

      const actual = sqlite.prepare(
        `SELECT name, "unique" AS isUnique FROM pragma_index_list(?) WHERE origin = 'c' ORDER BY name`,
      ).all(name).map((index) => ({
        ...index,
        columns: sqlite.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
          .all(String(index.name)).map((row) => row.name),
      }));
      expect(actual, name).toEqual(expected.sort((a, b) => a.name.localeCompare(b.name)));
    }
  });

  it('returns a JSON error for an unknown API route', async () => {
    const response = await request('owner@example.com', '/api/unknown');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Not found.' },
    });
  });

  it.each([
    ['/api/me', 'Unable to load account.'],
    ['/api/boards', 'Something went wrong.'],
  ])('keeps database failures private on %s', async (path, message) => {
    const spy = vi.spyOn(database, 'prepare').mockImplementation(() => {
      throw new Error('Internal database details');
    });
    try {
      const response = await request('owner@example.com', path);
      expect(spy).toHaveBeenCalled();
      expect(response.status).toBe(500);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await response.json()).toEqual({
        error: { code: 'INTERNAL_ERROR', message },
      });
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['/boards/b', '/cards/c', '/search?q=card'])(
    'returns the same auth error before reading %s with an invalid assertion',
    async (path) => {
      const response = await app.request(
        'http://localhost/api' + path,
        { headers: {
          'Cf-Access-Authenticated-User-Email': 'user@example.invalid',
          'Cf-Access-Jwt-Assertion': 'malformed',
        } },
        { ...productionEnv(), ACCESS_TEAM_DOMAIN: 'access.invalid', ACCESS_AUD: 'test' },
      );
      await expectError(response, 401, 'UNAUTHORIZED', 'Authentication required.');
    },
  );

  it('rejects unauthenticated production requests and spoofed identities', async () => {
    const unauthorized = await app.request(
      'http://localhost/api/me',
      undefined,
      productionEnv(),
    );
    await expectError(
      unauthorized,
      401,
      'UNAUTHORIZED',
      'Authentication required.',
    );

    const productionSpoof = await app.request(
      'http://localhost/api/me',
      {
        headers: {
          'Cf-Access-Authenticated-User-Email': 'spoof@example.invalid',
          'Cf-Access-Jwt-Assertion': 'forged-token',
        },
      },
      productionEnv(),
    );
    await expectError(
      productionSpoof,
      401,
      'UNAUTHORIZED',
      'Authentication required.',
    );

    const developmentSpoof = await app.request(
      'http://localhost/api/me',
      {
        headers: {
          'Cf-Access-Authenticated-User-Email': 'spoof@example.invalid',
          'Cf-Access-Jwt-Assertion': 'forged-token',
        },
      },
      developmentEnv('dev@example.invalid'),
    );
    expect(developmentSpoof.status).toBe(200);
    expect(await readJson<UserBody>(developmentSpoof)).toMatchObject({
      email: 'dev@example.invalid',
    });
  });

  it('rejects a board write if the actor loses ownership after lookup', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Original');
    const actor = await addMember(owner, board.id, 'second@example.invalid', 'owner');
    const prepare = database.prepare.bind(database);
    const spy = vi.spyOn(database, 'prepare').mockImplementation((query) => {
      if (/^update "boards"/i.test(query)) {
        sqlite.prepare("UPDATE board_members SET role='member' WHERE user_id=?").run(actor.id);
      }
      return prepare(query);
    });
    try {
      const response = await request('second@example.invalid', `/api/boards/${board.id}`,
        jsonRequest('PATCH', { title: 'Changed' }));
      await expectError(response, 404, 'NOT_FOUND', 'Not found.');
      expect(sqlite.prepare('SELECT title FROM boards WHERE id=?').get(board.id)?.title).toBe('Original');
    } finally {
      spy.mockRestore();
    }
  });

  it('bounds JSON by UTF-8 bytes before parsing, including optional bodies', async () => {
    const owner = 'owner@example.invalid';
    const json = JSON.stringify({ title: 'Plan', extra: 'é'.repeat(65000) });
    const body = json + ' '.repeat(128 * 1024 - Buffer.byteLength(json));
    const init = { ...jsonRequest('POST', {}), body };
    expect((await request(owner, '/api/boards', init)).status).toBe(201);
    const board = await createBoard(owner, 'Labels');
    for (const path of ['/api/boards', '/api/cards/example/copy', `/api/boards/${board.id}/labels`]) {
      await expectError(await request(owner, path, { ...init, body: body + '{' }),
        413, 'VALIDATION_ERROR', 'JSON body exceeds 128 KiB.');
    }
  });

  it('rejects oversized arrays even in ignored metadata', async () => {
    const res = await request('owner@example.invalid', '/api/boards',
      jsonRequest('POST', { title: 'Plan', extra: { items: Array(101).fill(0) } }));
    await expectError(res, 400, 'VALIDATION_ERROR', 'Arrays may contain at most 100 items.');
  });

  it('returns validation errors for oversized text and unexpected array inputs', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Projects');
    const list = await createList(owner, board.id, 'Drafts');
    const card = await createCard(owner, list.id, 'Plan');
    for (const [path, data] of [
      ['/api/boards', { title: 'x'.repeat(201) }],
      ['/api/boards', { title: 'Plan', description: 'x'.repeat(20001) }],
      ['/api/boards', [{ title: 'Plan' }]],
      [`/api/cards/${card.id}/comments`, { body: 'x'.repeat(5001) }],
    ] as const) {
      const res = await request(owner, path, jsonRequest('POST', data));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    }
  });

  it.each(['/api/boards?', '/api/search?q=test&'])('bounds offsets for %s', async path => {
    for (const offset of ['-1', '1.5', 'NaN', String(Number.MAX_SAFE_INTEGER)]) {
      const res = await request('owner@example.invalid', path + 'offset=' + offset);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    }
  });

  it('applies JSON validation to optional copy bodies', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Projects');
    const list = await createList(owner, board.id, 'Drafts');
    const card = await createCard(owner, list.id, 'Plan');
    for (const path of [`/api/cards/${card.id}/copy`, `/api/lists/${list.id}/copy`]) {
      await expectError(await request(owner, path, { method: 'POST', body: '{}' }),
        415, 'VALIDATION_ERROR', 'Expected application/json.');
      await expectError(await request(owner, path, { ...jsonRequest('POST', {}), body: '{' }),
        400, 'VALIDATION_ERROR', 'Invalid JSON body.');
      expect((await request(owner, path, { method: 'POST' })).status).toBe(201);
    }
  });

  it('enforces owner, member, and outsider permissions', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const outsider = 'outsider@example.invalid';

    const ownerUser = await me(owner);
    const board = await createBoard(owner, 'Permissions');
    const list = await createList(owner, board.id, 'Todo');
    const card = await createCard(owner, list.id, 'Check permissions');
    const memberRecord = await addMember(owner, board.id, member);

    const memberBoard = await request(member, `/api/boards/${board.id}`);
    expect(memberBoard.status).toBe(200);
    expect(await readJson<BoardBody>(memberBoard)).toMatchObject({
      id: board.id,
      title: 'Permissions',
      role: 'member',
    });

    const memberCard = await request(member, `/api/cards/${card.id}`);
    expect(memberCard.status).toBe(200);
    expect(await readJson<CardDetailBody>(memberCard)).toMatchObject({
      id: card.id,
      title: 'Check permissions',
    });

    const memberBoardPatch = await request(
      member,
      `/api/boards/${board.id}`,
      jsonRequest('PATCH', { title: 'Hijacked' }),
    );
    await expectError(
      memberBoardPatch,
      403,
      'FORBIDDEN',
      'Only the owner can modify this board.',
    );

    const memberInvite = await request(
      member,
      `/api/boards/${board.id}/members`,
      jsonRequest('POST', { email: outsider, role: 'member' }),
    );
    await expectError(
      memberInvite,
      403,
      'FORBIDDEN',
      'Only owners can manage board members.',
    );

    const ownerPatch = await request(
      owner,
      `/api/boards/${board.id}`,
      jsonRequest('PATCH', { title: 'Renamed' }),
    );
    expect(ownerPatch.status).toBe(200);
    expect(await readJson<BoardBody>(ownerPatch)).toEqual({
      id: board.id,
      title: 'Renamed',
      role: 'owner',
    });

    const membersResponse = await request(
      member,
      `/api/boards/${board.id}/members`,
    );
    expect(membersResponse.status).toBe(200);
    expect(await readJson<MemberBody[]>(membersResponse)).toEqual([
      { id: memberRecord.id, email: member, role: 'member' },
      { id: ownerUser.id, email: owner, role: 'owner' },
    ]);

    for (const id of [board.id, 'missing']) {
      const path = `/api/boards/${id}`;
      await expectError(await request(outsider, path), 404, 'NOT_FOUND', 'Board not found.');
      const patch = await request(outsider, path, jsonRequest('PATCH', { title: 'Nope' }));
      await expectError(patch, 404, 'NOT_FOUND', 'Board not found.');
    }
    for (const id of [card.id, 'missing']) {
      const path = `/api/cards/${id}`;
      await expectError(await request(outsider, path), 404, 'NOT_FOUND', 'Card not found.');
      // A stale write must never return the private card in a conflict response.
      const patch = await request(outsider, path, jsonRequest('PATCH', {
        title: 'Nope',
        expectedUpdatedAt: '2000-01-01T00:00:00.000Z',
      }));
      await expectError(patch, 404, 'NOT_FOUND', 'Card not found.');
    }
  });

  it('keeps unexpected JSON keys out of validation field messages', async () => {
    const owner = 'owner@example.com';
    const board = await createBoard(owner, 'Private');
    const response = await request(owner, `/api/boards/${board.id}/star`,
      jsonRequest('PATCH', { starred: true, 'Bearer fake-token': 'private value' }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid input.',
        fields: { _: ['Unexpected field.'] },
      },
    });
  });

  it.each(['lists', 'labels', 'cards'])('rejects inserts into %s if membership ends after lookup', async table => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Shared');
    const actor = await addMember(owner, board.id, 'member@example.invalid');
    const parent = table === 'cards'
      ? '/api/lists/' + (await createList(owner, board.id, 'Todo')).id
      : '/api/boards/' + board.id;
    const prepare = database.prepare.bind(database);
    const spy = vi.spyOn(database, 'prepare').mockImplementation(query => {
      if (query.startsWith(`insert into "${table}"`)) {
        sqlite.prepare('DELETE FROM board_members WHERE board_id=? AND user_id=?').run(board.id, actor.id);
      }
      return prepare(query);
    });
    try {
      const body = table === 'labels' ? { name: 'Urgent', color: '#ff0000' } : { title: 'Todo' };
      const response = await request(actor.email, `${parent}/${table}`, jsonRequest('POST', body));
      await expectError(response, 404, 'NOT_FOUND', 'Not found.');
      expect(sqlite.prepare(`SELECT id FROM ${table}`).all()).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['download', 'preview'])('revokes attachment %s even for the uploader', async action => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Private');
    const member = await addMember(owner, board.id, 'member@example.invalid');
    const list = await createList(owner, board.id, 'Todo');
    const card = await createCard(owner, list.id, 'Private card');
    sqlite.prepare(`
      INSERT INTO attachments(id,card_id,user_id,object_key,filename,content_type,size,created_at)
      VALUES ('file',?,?,'private-key','image.png','image/png',1,'t')
    `).run(card.id, member.id);
    const bucket = {
      get: vi.fn().mockResolvedValue({
        body: 'x', size: 1, customMetadata: { verifiedType: 'image/png' },
      }),
      delete: vi.fn(),
    };
    const file = (env: Env, method = 'GET') => app.request(
      'http://localhost/api/attachments/file' + (method === 'GET' ? '/' + action : ''),
      { method },
      { ...env, ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'] },
    );
    const actor = developmentEnv(member.email);
    expect(await (await file(actor)).text()).toBe('x');
    expect(bucket.get).toHaveBeenCalledWith('private-key');
    bucket.get.mockClear();

    const membership = `/api/boards/${board.id}/members/${member.id}`;
    expect((await request(owner, membership, { method: 'DELETE' })).status).toBe(204);
    expect((await file(productionEnv())).status).toBe(401);
    expect((await file(developmentEnv('outsider@example.invalid'))).status).toBe(404);
    expect((await file(actor)).status).toBe(404);
    expect((await file(actor, 'DELETE')).status).toBe(404);
    expect(bucket.get).not.toHaveBeenCalled();
    expect(bucket.delete).not.toHaveBeenCalled();
    expect(await (await file(developmentEnv(owner))).text()).toBe('x');
  });

  it('immediately revokes board, child and search access while preserving unrelated ownership', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const own = await createBoard(member, 'Personal');
    const shared = await createBoard(owner, 'Shared');
    const actor = await addMember(owner, shared.id, member);
    const path = `/api/boards/${shared.id}`;
    const list = await createList(member, shared.id, 'Todo');
    const card = await createCard(member, list.id, 'Needle');
    expect((await request(member, path + '/export')).status).toBe(200);
    const search = async () => readJson(await request(member, '/api/search?q=needle'));
    expect(await search()).toMatchObject({ results: [{ id: card.id }] });
    expect((await request(member, path + '/star', jsonRequest('PATCH', { starred: true }))).status).toBe(200);
    expect((await request(owner, path + '/members/' + actor.id, { method: 'DELETE' })).status).toBe(204);

    for (const url of [path, path + '/export', path + '/members', path + '/archived', `/api/cards/${card.id}`]) {
      expect((await request(member, url)).status, url).toBe(404);
    }
    const post = jsonRequest('POST', { title: 'Blocked' });
    expect((await request(member, path + '/lists', post)).status).toBe(404);
    expect((await request(member, `/api/lists/${list.id}/cards`, post)).status).toBe(404);
    expect((await request(member, path + '/star', jsonRequest('PATCH', { starred: false }))).status).toBe(404);
    expect(await search()).toEqual({ results: [], nextOffset: null });
    expect(await readJson(await request(member, '/api/boards'))).toMatchObject([{ id: own.id, role: 'owner' }]);
    expect((await request(owner, `/api/cards/${card.id}`)).status).toBe(200);
  });

  it('applies demotion to member management, archive and restore on this board only', async () => {
    const owner = 'owner@example.invalid';
    const ownerId = (await me(owner)).id;
    const board = await createBoard(owner, 'Shared');
    const actor = await addMember(owner, board.id, 'second@example.invalid', 'owner');
    const path = `/api/boards/${board.id}`;
    const membership = path + '/members/' + actor.id;
    const hidden = await createBoard(owner, 'Private');
    const archive = jsonRequest('PATCH', { archived: true });
    expect((await request(owner, membership, jsonRequest('PATCH', { role: 'member' }))).status).toBe(204);
    expect((await request(actor.email, membership, jsonRequest('PATCH', { role: 'owner' }))).status).toBe(403);
    expect((await request(actor.email, path + '/members/' + ownerId, { method: 'DELETE' })).status).toBe(403);
    expect((await request(actor.email, path, archive)).status).toBe(403);
    for (const id of [board.id, hidden.id]) {
      expect((await request(owner, '/api/boards/' + id, archive)).status).toBe(204);
    }
    expect(await readJson(await request(actor.email, '/api/boards?archived=true')))
      .toMatchObject([{ id: board.id, role: 'member' }]);
    const restore = { method: 'POST' };
    expect((await request(actor.email, path + '/restore', restore)).status).toBe(403);
    expect((await request(actor.email, `/api/boards/${hidden.id}/restore`, restore)).status).toBe(404);
    expect((await request(owner, path + '/restore', restore)).status).toBe(200);
    expect((await request(actor.email, membership, { method: 'DELETE' })).status).toBe(204);
    expect((await request(actor.email, path)).status).toBe(404);
  });

  it('validates that a card assignee is a board member', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const outsider = 'outsider@example.invalid';

    const outsiderUser = await me(outsider);
    const board = await createBoard(owner, 'Assignments');
    const list = await createList(owner, board.id, 'Backlog');
    const card = await createCard(owner, list.id, 'Assign me');
    const memberRecord = await addMember(owner, board.id, member);

    const rejected = await request(
      owner,
      `/api/cards/${card.id}`,
      jsonRequest('PATCH', { assigneeId: outsiderUser.id }),
    );
    await expectError(
      rejected,
      400,
      'VALIDATION_ERROR',
      'Choose a member of this board.',
    );

    const assigned = await request(
      owner,
      `/api/cards/${card.id}`,
      jsonRequest('PATCH', { assigneeId: memberRecord.id }),
    );
    expect(assigned.status).toBe(200);
    expect(await readJson<CardBody>(assigned)).toMatchObject({
      id: card.id,
      assigneeId: memberRecord.id,
    });
  });

  it('escapes LIKE wildcards and excludes archived cards', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Search Board');
    const list = await createList(owner, board.id, 'Results');

    const percent = await createCard(owner, list.id, 'Ship 100% today');
    await createCard(owner, list.id, 'Ship 100X today');
    const underscore = await createCard(owner, list.id, 'snake_case notes');
    await createCard(owner, list.id, 'snakeXcase notes');
    const backslash = await createCard(owner, list.id, 'path\\to\\file');
    await createCard(owner, list.id, 'pathXtoXfile');

    const archivedCard = await createCard(
      owner,
      list.id,
      'Ship 100% archived card',
    );
    const archiveCardResponse = await request(
      owner,
      `/api/cards/${archivedCard.id}`,
      jsonRequest('PATCH', { archived: true }),
    );
    expect(archiveCardResponse.status).toBe(204);

    const archivedList = await createList(owner, board.id, 'Archived List');
    await createCard(owner, archivedList.id, 'Ship 100% archived list');
    const archiveListResponse = await request(
      owner,
      `/api/lists/${archivedList.id}`,
      jsonRequest('PATCH', { archived: true }),
    );
    expect(archiveListResponse.status).toBe(204);

    const archivedBoard = await createBoard(owner, 'Archived Board');
    const archivedBoardList = await createList(
      owner,
      archivedBoard.id,
      'Hidden',
    );
    await createCard(owner, archivedBoardList.id, 'Ship 100% archived board');
    const archiveBoardResponse = await request(
      owner,
      `/api/boards/${archivedBoard.id}`,
      jsonRequest('PATCH', { archived: true }),
    );
    expect(archiveBoardResponse.status).toBe(204);

    const search = async (q: string): Promise<SearchBody> => {
      const response = await request(
        owner,
        `/api/search?q=${encodeURIComponent(q)}`,
      );
      expect(response.status).toBe(200);
      return readJson<SearchBody>(response);
    };

    const percentResults = await search('100%');
    expect(percentResults).toEqual({
      results: [
        {
          id: percent.id,
          title: 'Ship 100% today',
          boardId: board.id,
          boardTitle: 'Search Board',
          listTitle: 'Results',
        },
      ],
      nextOffset: null,
    });

    const underscoreResults = await search('snake_');
    expect(underscoreResults.results.map((result) => result.id)).toEqual([
      underscore.id,
    ]);

    const backslashResults = await search('\\to');
    expect(backslashResults.results.map((result) => result.id)).toEqual([
      backslash.id,
    ]);
  });

  it('does not allow the last owner to leave or be demoted', async () => {
    const owner = 'owner@example.invalid';
    const ownerUser = await me(owner);
    const board = await createBoard(owner, 'Owner Guard');

    const leave = await request(
      owner,
      `/api/boards/${board.id}/members/${ownerUser.id}`,
      { method: 'DELETE' },
    );
    await expectError(
      leave,
      409,
      'CONFLICT',
      'A board needs at least one owner.',
    );

    const demote = await request(
      owner,
      `/api/boards/${board.id}/members/${ownerUser.id}`,
      jsonRequest('PATCH', { role: 'member' }),
    );
    await expectError(
      demote,
      409,
      'CONFLICT',
      'A board needs at least one owner.',
    );

    const membersResponse = await request(
      owner,
      `/api/boards/${board.id}/members`,
    );
    expect(membersResponse.status).toBe(200);
    expect(await readJson<MemberBody[]>(membersResponse)).toEqual([
      { id: ownerUser.id, email: owner, role: 'owner' },
    ]);
  });

  it('clears a removed member assignment while retaining their comment', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const board = await createBoard(owner, 'Handoff');
    const list = await createList(owner, board.id, 'Doing');
    const card = await createCard(owner, list.id, 'Handoff card');
    const memberRecord = await addMember(owner, board.id, member);

    const commentResponse = await request(
      member,
      `/api/cards/${card.id}/comments`,
      jsonRequest('POST', { body: 'Keep this comment' }),
    );
    expect(commentResponse.status).toBe(201);
    const comment = await readJson<CommentBody>(commentResponse);
    expect(comment).toMatchObject({
      cardId: card.id,
      userId: memberRecord.id,
      body: 'Keep this comment',
      email: member,
    });

    const assignResponse = await request(
      owner,
      `/api/cards/${card.id}`,
      jsonRequest('PATCH', { assigneeId: memberRecord.id }),
    );
    expect(assignResponse.status).toBe(200);
    expect(await readJson<CardBody>(assignResponse)).toMatchObject({
      assigneeId: memberRecord.id,
    });

    const removeResponse = await request(
      owner,
      `/api/boards/${board.id}/members/${memberRecord.id}`,
      { method: 'DELETE' },
    );
    expect(removeResponse.status).toBe(204);

    const detailResponse = await request(owner, `/api/cards/${card.id}`);
    expect(detailResponse.status).toBe(200);
    const detail = await readJson<CardDetailBody>(detailResponse);
    expect(detail.assigneeId).toBeNull();
    expect(detail.comments).toHaveLength(1);
    expect(detail.comments[0]).toMatchObject({
      id: comment.id,
      userId: memberRecord.id,
      body: 'Keep this comment',
      email: member,
    });

    const removedMemberCard = await request(member, `/api/cards/${card.id}`);
    await expectError(removedMemberCard, 404, 'NOT_FOUND', 'Card not found.');
  });

  it('supports starring boards, board descriptions, archiving, and restoring boards/lists/cards', async () => {
    const owner = 'owner@example.invalid';
    const b1 = await createBoard(owner, 'Alpha');
    const b2 = await createBoard(owner, 'Beta');

    const starRes = await request(
      owner,
      `/api/boards/${b2.id}/star`,
      jsonRequest('PATCH', { starred: true }),
    );
    expect(starRes.status).toBe(200);
    expect(await readJson<{ id: string; starred: boolean }>(starRes)).toEqual({
      id: b2.id,
      starred: true,
    });

    const descRes = await request(
      owner,
      `/api/boards/${b2.id}`,
      jsonRequest('PATCH', { description: 'Launch checklist & sprint work' }),
    );
    expect(descRes.status).toBe(200);

    const activeBoards = await readJson<Array<BoardBody & { starred?: boolean }>>(
      await request(owner, '/api/boards'),
    );
    expect(activeBoards.map((b) => b.id)).toEqual([b2.id, b1.id]);
    expect(activeBoards[0].starred).toBe(true);

    const list = await createList(owner, b2.id, 'Todo');
    const card = await createCard(owner, list.id, 'Archive me');
    expect(
      (await request(owner, `/api/cards/${card.id}`, jsonRequest('PATCH', { archived: true }))).status,
    ).toBe(204);
    expect(
      (await request(owner, `/api/lists/${list.id}`, jsonRequest('PATCH', { archived: true }))).status,
    ).toBe(204);

    const archived = await readJson<{ lists: ListBody[]; cards: CardBody[] }>(
      await request(owner, `/api/boards/${b2.id}/archived`),
    );
    expect(archived.lists.map((l) => l.id)).toEqual([list.id]);
    expect(archived.cards.map((c) => c.id)).toEqual([card.id]);

    // Restoring a card whose list is archived restores both so it reappears cleanly.
    const restoreCard = await request(owner, `/api/cards/${card.id}/restore`, {
      method: 'POST',
    });
    expect(restoreCard.status).toBe(200);

    const afterRestore = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${b2.id}`),
    );
    expect(afterRestore.lists).toHaveLength(1);
    expect(afterRestore.lists[0].cards.map((c) => c.id)).toEqual([card.id]);

    // Archive & restore board
    expect(
      (await request(owner, `/api/boards/${b1.id}`, jsonRequest('PATCH', { archived: true }))).status,
    ).toBe(204);
    const archivedBoards = await readJson<BoardBody[]>(
      await request(owner, '/api/boards?archived=true'),
    );
    expect(archivedBoards.map((b) => b.id)).toEqual([b1.id]);

    expect(
      (await request(owner, `/api/boards/${b1.id}/restore`, { method: 'POST' })).status,
    ).toBe(200);
    const restoredBoards = await readJson<BoardBody[]>(
      await request(owner, '/api/boards'),
    );
    expect(restoredBoards.map((b) => b.id)).toContain(b1.id);
  });

  it('keeps checklist progress consistent across edits, archive and restore', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Progress');
    const active = await createList(owner, board.id, 'Active');
    const other = await createList(owner, board.id, 'Other');
    const empty = await createCard(owner, active.id, 'Probe empty');
    const mixed = await createCard(owner, active.id, 'Probe mixed');
    const complete = await createCard(owner, active.id, 'Probe complete');
    const open = await createCard(owner, other.id, 'Probe open');

    async function add(card: CardBody, kind: 'checklists' | 'checklist', checklistId?: string) {
      const res = await request(owner, `/api/cards/${card.id}/${kind}`,
        jsonRequest('POST', { title: kind === 'checklists' ? 'Tasks' : 'Task', checklistId }));
      expect(res.status).toBe(201);
      return (await readJson<{ id: string }>(res)).id;
    }
    async function patch(path: string, body: Row, status: number) {
      expect((await request(owner, '/api/' + path, jsonRequest('PATCH', body))).status).toBe(status);
    }
    const emptyGroup = await add(empty, 'checklists');
    const group = await add(mixed, 'checklists');
    await add(mixed, 'checklist');
    const finished = await add(complete, 'checklist');
    await patch('checklist/' + finished, { completed: true }, 200);
    await add(open, 'checklist', await add(open, 'checklists'));

    type Items = { checklist: { completed: boolean }[] };
    type Payload<T> = { lists: { cards: T[] }[] };
    type Summary = { id: string; badges: { done: number; total: number } };
    async function get<T>(path: string) {
      const res = await request(owner, '/api/' + path);
      expect(res.status).toBe(200);
      return readJson<T>(res);
    }
    async function verify(done: number, total: number, archived = false) {
      const expected = new Map([
        [empty.id, { done: 0, total: 0 }],
        [mixed.id, { done, total }],
        [complete.id, { done: 1, total: 1 }],
        [open.id, { done: 0, total: 1 }],
      ]);
      const visible = archived ? [empty.id, mixed.id] : [...expected.keys()];
      const path = 'boards/' + board.id;
      const cards = (await get<Payload<Summary>>(path)).lists.flatMap(l => l.cards);
      const exported = (await get<Payload<Summary & Items>>(path + '/export')).lists.flatMap(l => l.cards);
      const { results } = await get<SearchBody>('search?q=Probe');
      expect(cards.map(c => c.id).sort()).toEqual([...visible].sort());
      expect(results.map(c => c.id).sort()).toEqual([...visible].sort());
      expect(exported.map(c => c.id).sort()).toEqual([...expected.keys()].sort());
      for (const card of [...cards, ...exported])
        expect(card.badges).toMatchObject(expected.get(card.id)!);

      function checkItems(id: string, { checklist }: Items) {
        expect({ done: checklist.filter(i => i.completed).length, total: checklist.length })
          .toEqual(expected.get(id));
      }
      for (const card of exported) checkItems(card.id, card);
      // Search links to detail and carries no checklist fields itself.
      for (const { id } of results) {
        const detail = await get<Items & { checklists: { id: string }[] }>('cards/' + id);
        checkItems(id, detail);
        if (id === empty.id) expect(detail.checklists.map(g => g.id)).toEqual([emptyGroup]);
      }
      if (archived) {
        for (const { id } of [complete, open])
          expect((await request(owner, '/api/cards/' + id)).status).toBe(404);
      }
    }

    await verify(0, 1);
    const item = 'checklist/' + await add(mixed, 'checklist', group);
    await verify(0, 2);
    await patch(item, { completed: true }, 200);
    await verify(1, 2);
    await patch('cards/' + complete.id, { archived: true }, 204);
    await patch('lists/' + other.id, { archived: true }, 204);
    await verify(1, 2, true);
    for (const path of ['cards/' + complete.id, 'lists/' + other.id])
      expect((await request(owner, '/api/' + path + '/restore', { method: 'POST' })).status).toBe(200);
    await verify(1, 2);
    expect((await request(owner, '/api/' + item, { method: 'DELETE' })).status).toBe(204);
    await patch(item, { completed: false }, 404);
    await verify(0, 1);
  });

  it('uses a covering index for completed checklist badge counts', () => {
    const plan = sqlite.prepare(
      'EXPLAIN QUERY PLAN SELECT count(*) FROM checklist_items ci WHERE ci.card_id = ? AND ci.completed = 1',
    ).all('card');
    expect(plan[0].detail).toContain('COVERING INDEX checklist_completed_idx');
  });

  it('copies large checklists in bounded inserts with remapped groups', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Copy');
    const list = await createList(owner, board.id, 'Todo');
    const card = await createCard(owner, list.id, 'Source');
    sqlite.prepare(
      "INSERT INTO checklists (id, card_id, title, position) VALUES ('g', ?, 'Tasks', 1)",
    ).run(card.id);
    const insert = sqlite.prepare(
      "INSERT INTO checklist_items (id, card_id, checklist_id, title, position, completed) VALUES (?, ?, 'g', ?, ?, ?)",
    );
    for (let i = 0; i < 161; i++) {
      insert.run(String(i), card.id, 'Task ' + i, i, i % 2);
    }

    const batch = vi.spyOn(database, 'batch');
    const response = await request(owner, `/api/cards/${card.id}/copy`, jsonRequest('POST', {}));
    expect(response.status).toBe(201);
    const copy = await readJson<CardBody>(response);
    // One card, one group and eleven inserts of up to sixteen items.
    expect(batch.mock.calls.at(-1)?.[0]).toHaveLength(13);
    const rows = sqlite.prepare(
      `SELECT i.title, i.position, i.completed FROM checklist_items i
       JOIN checklists g ON g.id = i.checklist_id AND g.card_id = i.card_id
       WHERE i.card_id = ? AND g.title = 'Tasks' ORDER BY i.position`,
    ).all(copy.id);
    expect(rows).toEqual(Array.from({ length: 161 }, (_, i) => ({
      title: 'Task ' + i, position: i, completed: i % 2,
    })));
  });

  it('preserves card order across moves, deletion and transfer between lists', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Moves');
    const source = await createList(owner, board.id, 'Source');
    const target = await createList(owner, board.id, 'Target');
    const a = await createCard(owner, source.id, 'A');
    const b = await createCard(owner, source.id, 'B');
    const c = await createCard(owner, source.id, 'C');
    const d = await createCard(owner, source.id, 'D');
    const x = await createCard(owner, target.id, 'X');
    const y = await createCard(owner, target.id, 'Y');

    const move = async (list: ListBody, previous: CardBody | null, next: CardBody | null) => {
      const res = await request(owner, `/api/cards/${c.id}/move`, jsonRequest('PATCH', {
        listId: list.id, previousCardId: previous?.id ?? null, nextCardId: next?.id ?? null,
      }));
      expect(res.status).toBe(200);
    };
    const check = async (left: CardBody[], right = [x, y]) => {
      const { lists } = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
        await request(owner, `/api/boards/${board.id}`),
      );
      expect(lists.map(list => list.id)).toEqual([source.id, target.id]);
      for (const [index, expected] of [left, right].entries()) {
        const { cards } = lists[index];
        expect(cards.map(card => card.id)).toEqual(expected.map(card => card.id));
        for (let i = 1; i < cards.length; i++) {
          expect(cards[i].position).toBeGreaterThan(cards[i - 1].position);
        }
      }
    };

    await move(source, null, a);
    await check([c, a, b, d]);
    await move(source, d, null);
    await check([a, b, d, c]);
    await move(source, a, b);
    await check([a, c, b, d]);
    expect((await request(owner, `/api/cards/${b.id}`, { method: 'DELETE' })).status).toBe(204);
    await check([a, c, d]);
    await move(target, x, y);
    await check([a, d], [x, c, y]);
    await move(source, a, d);
    await check([a, c, d]);
  });

  describe('interleaved card moves', () => {
    const owner = 'owner@example.invalid';
    const peer = 'peer@example.invalid';
    const move = (user: string, card: CardBody, list: ListBody, prev: CardBody | null, next: CardBody | null) =>
      request(user, `/api/cards/${card.id}/move`, jsonRequest('PATCH', {
        listId: list.id, previousCardId: prev?.id ?? null, nextCardId: next?.id ?? null,
      }));

    async function fixture() {
      const board = await createBoard(owner, 'Moves');
      await addMember(owner, board.id, peer);
      const source = await createList(owner, board.id, 'Source');
      const target = await createList(owner, board.id, 'Target');
      const a = await createCard(owner, source.id, 'A');
      const b = await createCard(owner, source.id, 'B');
      const c = await createCard(owner, source.id, 'C');
      const d = await createCard(owner, source.id, 'D');
      const check = async (left: CardBody[], right: CardBody[] = []) => {
        for (const user of [owner, peer]) {
          const { lists } = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
            await request(user, `/api/boards/${board.id}`),
          );
          expect(lists.map(list => list.id)).toEqual([source.id, target.id]);
          for (const [index, expected] of [left, right].entries()) {
            const rows = lists[index].cards;
            expect(rows.map(row => row.id)).toEqual(expected.map(row => row.id));
            rows.forEach((row, i) => {
              expect(Number.isFinite(row.position)).toBe(true);
              if (i) expect(row.position).toBeGreaterThan(rows[i - 1].position);
            });
          }
        }
      };
      return { source, target, a, b, c, d, check };
    }

    it('allows only one client to claim the same gap, then accepts a refreshed retry', async () => {
      const { source, a, b, c, d, check } = await fixture();
      beforeCardUpdate = async () => {
        expect((await move(peer, c, source, a, b)).status).toBe(200);
      };
      expect((await move(owner, d, source, a, b)).status).toBe(409);
      await check([a, c, b, d]);
      expect((await move(owner, d, source, c, b)).status).toBe(200);
      await check([a, c, d, b]);
    });

    it('rejects a stale source position even when the requested gap stays free', async () => {
      const { source, a, b, c, d, check } = await fixture();
      beforeCardUpdate = async () => {
        expect((await move(peer, d, source, null, a)).status).toBe(200);
      };
      expect((await move(owner, d, source, a, b)).status).toBe(409);
      await check([d, a, b, c]);
    });

    it('keeps the source intact when an append wins the target tail', async () => {
      const { target, a, b, c, d, check } = await fixture();
      const x = await createCard(owner, target.id, 'X');
      let inserted!: CardBody;
      beforeCardUpdate = async () => {
        inserted = await createCard(peer, target.id, 'Inserted');
      };
      expect((await move(owner, d, target, x, null)).status).toBe(409);
      await check([a, b, c, d], [x, inserted]);
      expect((await move(owner, d, target, x, inserted)).status).toBe(200);
      await check([a, b, c], [x, d, inserted]);
    });

    it.each(['archive', 'delete'])('does not resurrect a card after a racing %s', async action => {
      const { target, a, b, c, d, check } = await fixture();
      beforeCardUpdate = async () => {
        const res = await request(owner, `/api/cards/${d.id}`, action === 'archive'
          ? jsonRequest('PATCH', { archived: true }) : { method: 'DELETE' });
        expect(res.status).toBe(204);
      };
      expect((await move(peer, d, target, null, null)).status).toBe(409);
      expect((await move(peer, d, target, null, null)).status).toBe(404);
      await check([a, b, c]);
      const row = sqlite.prepare('SELECT archived_at FROM cards WHERE id = ?').get(d.id);
      if (action === 'archive') expect(row?.archived_at).toEqual(expect.any(String));
      else expect(row).toBeUndefined();
    });

    it.each(['head', 'tail'])('keeps repeated %s drops ordered through precision exhaustion', async edge => {
      const { source, a, b, c, d, check } = await fixture();
      const head = edge === 'head';
      // Two halvings reach the smallest subnormal. At 2^63, adding 1024 rounds back.
      sqlite.prepare('UPDATE cards SET position = ? WHERE id = ?')
        .run(head ? 4 * Number.MIN_VALUE : 2 ** 63 - 2048, head ? a.id : d.id);
      const rows = [a, b, c, d];
      for (let i = 0; i < 5; i++) {
        const card = head ? rows.pop()! : rows.shift()!;
        const res = await move(owner, card, source, head ? null : rows.at(-1)!, head ? rows[0] : null);
        expect(res.status).toBe(200);
        if (head) rows.unshift(card);
        else rows.push(card);
        await check(rows);
      }
    });

    it('rejects a move when a neighbor moves away or another card enters the gap at another position', async () => {
      const { source, target, a, b, c, d, check } = await fixture();
      // Move c out of source first so source is [a, b, d] and target is [c].
      expect((await move(owner, c, target, null, null)).status).toBe(200);
      await check([a, b, d], [c]);

      // Case 1: another card enters (a, b) at 1280 while 1536 is vacated before owner's UPDATE runs.
      const x = await createCard(peer, target.id, 'X');
      beforeCardUpdate = async () => {
        expect((await move(peer, c, source, a, b)).status).toBe(200);
        expect((await move(peer, x, source, a, c)).status).toBe(200);
        expect((await move(peer, c, target, null, null)).status).toBe(200);
      };
      expect((await move(owner, d, source, a, b)).status).toBe(409);
      await check([a, x, b, d], [c]);

      // Case 2: next neighbor b moves away before owner's UPDATE runs.
      beforeCardUpdate = async () => {
        expect((await move(peer, b, target, c, null)).status).toBe(200);
      };
      expect((await move(owner, d, source, x, b)).status).toBe(409);
      await check([a, x, d], [c, b]);

      // Refreshed retry succeeds and maintains a strict total order.
      expect((await move(owner, d, source, a, x)).status).toBe(200);
      await check([a, d, x], [c, b]);
    });

    it('rejects a cross-list move when the target list is archived mid-request', async () => {
      const { source, target, a, b, c, d } = await fixture();
      beforeCardUpdate = async () => {
        const res = await request(
          peer,
          `/api/lists/${target.id}`,
          jsonRequest('PATCH', { archived: true }),
        );
        expect(res.status).toBe(204);
      };
      expect((await move(owner, d, target, null, null)).status).toBe(409);
      const row = sqlite.prepare('SELECT list_id, archived_at FROM cards WHERE id = ?').get(d.id);
      expect(row).toEqual({ list_id: source.id, archived_at: null });
      const activeIds = sqlite
        .prepare('SELECT id FROM cards WHERE list_id = ? AND archived_at IS NULL ORDER BY position, id')
        .all(source.id)
        .map((r) => r.id);
      expect(activeIds).toEqual([a.id, b.id, c.id, d.id]);
    });

    it('advances card updatedAt monotonically during a rebalance move', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const { source, a, b, c } = await fixture();
        const edited = await request(
          owner,
          `/api/cards/${c.id}`,
          jsonRequest('PATCH', { title: 'Edited' }),
        );
        expect(edited.status).toBe(200);
        const { updatedAt: beforeMove } = await readJson<CardBody>(edited);

        // Force a rebalance move between a and b in the same wall-clock millisecond.
        sqlite.prepare('UPDATE cards SET position = ? WHERE id = ?').run(1, a.id);
        sqlite.prepare('UPDATE cards SET position = ? WHERE id = ?').run(1 + Number.EPSILON, b.id);

        const movedRes = await move(owner, c, source, a, b);
        expect(movedRes.status).toBe(200);
        const moved = await readJson<CardBody>(movedRes);
        expect(moved.updatedAt > beforeMove).toBe(true);

        const stale = await request(
          owner,
          `/api/cards/${c.id}`,
          jsonRequest('PATCH', { title: 'Stale', expectedUpdatedAt: beforeMove }),
        );
        expect(stale.status).toBe(409);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('keeps interleaved list moves in a strict total order with no duplicates', async () => {
    const owner = 'owner@example.invalid';
    const peer = 'peer@example.invalid';
    const board = await createBoard(owner, 'List Races');
    await addMember(owner, board.id, peer);
    const l1 = await createList(owner, board.id, 'L1');
    const l2 = await createList(owner, board.id, 'L2');
    const l3 = await createList(owner, board.id, 'L3');
    const l4 = await createList(owner, board.id, 'L4');
    const moveList = (user: string, list: ListBody, prev: ListBody | null, next: ListBody | null) =>
      request(user, `/api/lists/${list.id}/move`, jsonRequest('PATCH', {
        previousListId: prev?.id ?? null,
        nextListId: next?.id ?? null,
      }));
    const checkLists = async (expected: ListBody[]) => {
      const { lists } = await readJson<{ lists: ListBody[] }>(
        await request(owner, `/api/boards/${board.id}`),
      );
      expect(lists.map((l) => l.id)).toEqual(expected.map((l) => l.id));
      expect(new Set(lists.map((l) => l.position)).size).toBe(lists.length);
      for (let i = 1; i < lists.length; i++) {
        expect(lists[i].position).toBeGreaterThan(lists[i - 1].position);
      }
    };

    beforeListUpdate = async () => {
      expect((await moveList(peer, l3, l1, l2)).status).toBe(200);
    };
    expect((await moveList(owner, l4, l1, l2)).status).toBe(409);
    await checkLists([l1, l3, l2, l4]);

    // Neighbor l2 moves away before owner's UPDATE runs.
    beforeListUpdate = async () => {
      expect((await moveList(peer, l2, l4, null)).status).toBe(200);
    };
    expect((await moveList(owner, l4, l3, l2)).status).toBe(409);
    await checkLists([l1, l3, l4, l2]);

    // Refreshed retry succeeds cleanly.
    expect((await moveList(owner, l4, l1, l3)).status).toBe(200);
    await checkLists([l1, l4, l3, l2]);
  });

  it('keeps strict total order across 60 repeated distinct card inserts between the same pair', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Dense Pair');
    const list = await createList(owner, board.id, 'Column');
    const left = await createCard(owner, list.id, 'Left Anchor');
    const right = await createCard(owner, list.id, 'Right Anchor');
    let nextId = right.id;
    const expectedIds = [left.id, right.id];

    for (let i = 0; i < 60; i++) {
      const fresh = await createCard(owner, list.id, `Inserted ${i}`);
      const moved = await request(
        owner,
        `/api/cards/${fresh.id}/move`,
        jsonRequest('PATCH', {
          listId: list.id,
          previousCardId: left.id,
          nextCardId: nextId,
        }),
      );
      expect(moved.status).toBe(200);
      nextId = fresh.id;
      expectedIds.splice(1, 0, fresh.id);
    }

    const { lists } = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    const ordered = lists[0].cards;
    expect(ordered.map((c) => c.id)).toEqual(expectedIds);
    expect(new Set(ordered.map((c) => c.position)).size).toBe(ordered.length);
    for (let i = 0; i < ordered.length; i++) {
      expect(Number.isFinite(ordered[i].position)).toBe(true);
      if (i > 0) expect(ordered[i].position).toBeGreaterThan(ordered[i - 1].position);
    }
  });

  it('avoids collisions near the 2^63 float step limit across moves, copies, move-cards, and restores', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Extreme Precision');
    const source = await createList(owner, board.id, 'Source');
    const target = await createList(owner, board.id, 'Target');
    const a = await createCard(owner, target.id, 'A');
    const b = await createCard(owner, target.id, 'B');
    const c = await createCard(owner, target.id, 'C');
    const s1 = await createCard(owner, source.id, 'S1');
    const s2 = await createCard(owner, source.id, 'S2');

    // Rebalancing between two neighbors 1 ULP apart at 2^63 must succeed without duplicates.
    sqlite.prepare('UPDATE cards SET position = ? WHERE id = ?').run(2 ** 63, a.id);
    sqlite.prepare('UPDATE cards SET position = ? WHERE id = ?').run(2 ** 63 + 2048, b.id);
    expect(
      (await request(owner, `/api/cards/${c.id}/move`, jsonRequest('PATCH', {
        listId: target.id, previousCardId: a.id, nextCardId: b.id,
      }))).status,
    ).toBe(200);

    // Card copy, move-cards, and colliding restore past 2^63 must all produce distinct positions.
    const copiedCardRes = await request(owner, `/api/cards/${a.id}/copy`, jsonRequest('POST', {}));
    expect(copiedCardRes.status).toBe(201);
    expect(
      (await request(owner, `/api/lists/${source.id}/move-cards`, jsonRequest('POST', {
        targetListId: target.id,
      }))).status,
    ).toBe(204);

    // Archive a card, force a collision at its archived position, and restore it near 2^63.
    expect((await request(owner, `/api/cards/${s1.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    sqlite.prepare('UPDATE cards SET position = (SELECT position FROM cards WHERE id = ?) WHERE id = ?')
      .run(s1.id, s2.id);
    expect((await request(owner, `/api/cards/${s1.id}/restore`, { method: 'POST' })).status).toBe(200);

    // List copy and colliding list restore near 2^63 must also produce distinct list positions.
    sqlite.prepare('UPDATE lists SET position = ? WHERE id = ?').run(2 ** 63, target.id);
    expect((await request(owner, `/api/lists/${target.id}/copy`, jsonRequest('POST', {}))).status).toBe(201);
    expect((await request(owner, `/api/lists/${source.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    sqlite.prepare('UPDATE lists SET position = ? WHERE id = ?').run(2 ** 63, source.id);
    expect((await request(owner, `/api/lists/${source.id}/restore`, { method: 'POST' })).status).toBe(200);

    const { lists } = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    expect(new Set(lists.map((l) => l.position)).size).toBe(lists.length);
    for (let i = 1; i < lists.length; i++) {
      expect(lists[i].position).toBeGreaterThan(lists[i - 1].position);
    }
    const targetCards = lists.find((l) => l.id === target.id)!.cards;
    expect(targetCards).toHaveLength(6);
    expect(new Set(targetCards.map((card) => card.position)).size).toBe(targetCards.length);
    for (let i = 1; i < targetCards.length; i++) {
      expect(targetCards[i].position).toBeGreaterThan(targetCards[i - 1].position);
    }
  });

  it('breaks tied list positions deterministically in search and tied card sort keys in list sort', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Deterministic Ties');
    const now = new Date().toISOString();
    sqlite.prepare(
      `INSERT INTO lists (id, board_id, title, position, created_at, updated_at)
       VALUES ('list-z', ?, 'Z List', 1024, ?, ?),
              ('list-a', ?, 'A List', 1024, ?, ?)`,
    ).run(board.id, now, now, board.id, now, now);
    sqlite.prepare(
      `INSERT INTO cards (id, list_id, title, description, position, created_at, updated_at, due_date)
       VALUES ('card-z', 'list-z', 'TieNeedle', '', 10, ?, ?, '2026-06-01'),
              ('card-a', 'list-a', 'TieNeedle', '', 5000, ?, ?, '2026-06-01')`,
    ).run(now, now, now, now);

    const boardData = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    const boardOrder = boardData.lists.flatMap((l) => l.cards.map((c) => c.id));
    expect(boardOrder).toEqual(['card-a', 'card-z']);

    const searchData = await readJson<SearchBody>(
      await request(owner, '/api/search?q=TieNeedle'),
    );
    expect(searchData.results.map((r) => r.id)).toEqual(boardOrder);

    // Deterministic tie-breaking in POST /lists/:id/sort across tied dueDate, title, and createdAt.
    const sortList = await createList(owner, board.id, 'Sortable');
    sqlite.prepare(
      `INSERT INTO cards (id, list_id, title, description, position, created_at, updated_at, due_date)
       VALUES ('c-2', ?, 'Same', '', 1024, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-05-01'),
              ('c-1', ?, 'same', '', 1024, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-05-01'),
              ('c-3', ?, 'Undated B', '', 2048, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL),
              ('c-0', ?, 'Undated A', '', 2048, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL)`,
    ).run(sortList.id, sortList.id, sortList.id, sortList.id);

    expect(
      (await request(owner, `/api/lists/${sortList.id}/sort`, jsonRequest('POST', { by: 'dueDate' }))).status,
    ).toBe(204);
    let afterSort = (await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    )).lists.find((l) => l.id === sortList.id)!.cards;
    expect(afterSort.map((c) => c.id)).toEqual(['c-1', 'c-2', 'c-0', 'c-3']);
    expect(afterSort.map((c) => c.position)).toEqual([1024, 2048, 3072, 4096]);

    expect(
      (await request(owner, `/api/lists/${sortList.id}/sort`, jsonRequest('POST', { by: 'newest' }))).status,
    ).toBe(204);
    afterSort = (await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    )).lists.find((l) => l.id === sortList.id)!.cards;
    expect(afterSort.map((c) => c.id)).toEqual(['c-1', 'c-2', 'c-0', 'c-3']);
    expect(new Set(afterSort.map((c) => c.position)).size).toBe(4);

    // Force a fresh position tie before sorting case-insensitively by title.
    sqlite.prepare('UPDATE cards SET position = 1024 WHERE list_id = ?').run(sortList.id);
    expect(
      (await request(owner, `/api/lists/${sortList.id}/sort`, jsonRequest('POST', { by: 'title' }))).status,
    ).toBe(204);
    afterSort = (await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    )).lists.find((l) => l.id === sortList.id)!.cards;
    expect(afterSort.map((c) => c.id)).toEqual(['c-1', 'c-2', 'c-0', 'c-3']);
    expect(afterSort.map((c) => c.position)).toEqual([1024, 2048, 3072, 4096]);
  });

  it('preserves visible list and card order across board archive/restore, export, and Trello import', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Round Trip');
    const l1 = await createList(owner, board.id, 'Backlog');
    const l2 = await createList(owner, board.id, 'In Progress');
    const l3 = await createList(owner, board.id, 'Done');
    const c1 = await createCard(owner, l1.id, 'First');
    const c2 = await createCard(owner, l1.id, 'Second');
    const c3 = await createCard(owner, l1.id, 'Third');
    const c4 = await createCard(owner, l2.id, 'Active');

    // Reorder lists and cards to exercise fractional positions before archive/restore and export.
    expect(
      (await request(owner, `/api/lists/${l3.id}/move`, jsonRequest('PATCH', {
        previousListId: null, nextListId: l1.id,
      }))).status,
    ).toBe(200);
    expect(
      (await request(owner, `/api/cards/${c3.id}/move`, jsonRequest('PATCH', {
        listId: l1.id, previousCardId: c1.id, nextCardId: c2.id,
      }))).status,
    ).toBe(200);
    expect(
      (await request(owner, `/api/cards/${c4.id}/move`, jsonRequest('PATCH', {
        listId: l3.id, previousCardId: null, nextCardId: null,
      }))).status,
    ).toBe(200);

    type VisibleState = { lists: Array<{ id: string; position: number; cards: Array<{ id: string; position: number }> }> };
    const snapshot = (data: VisibleState) =>
      data.lists.map((l) => ({ id: l.id, cards: l.cards.map((c) => c.id) }));

    const beforeBoard = await readJson<VisibleState>(await request(owner, `/api/boards/${board.id}`));
    const beforeExport = await readJson<VisibleState>(await request(owner, `/api/boards/${board.id}/export`));
    expect(snapshot(beforeBoard)).toEqual([
      { id: l3.id, cards: [c4.id] },
      { id: l1.id, cards: [c1.id, c3.id, c2.id] },
      { id: l2.id, cards: [] },
    ]);
    expect(snapshot(beforeExport)).toEqual(snapshot(beforeBoard));

    // Archive and restore the entire board -> visible order and strict positions are preserved.
    expect((await request(owner, `/api/boards/${board.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    expect((await request(owner, `/api/boards/${board.id}/restore`, { method: 'POST' })).status).toBe(200);

    const afterBoard = await readJson<VisibleState>(await request(owner, `/api/boards/${board.id}`));
    const afterExport = await readJson<VisibleState>(await request(owner, `/api/boards/${board.id}/export`));
    expect(snapshot(afterBoard)).toEqual(snapshot(beforeBoard));
    expect(snapshot(afterExport)).toEqual(snapshot(beforeBoard));
    expect(new Set(afterBoard.lists.map((l) => l.position)).size).toBe(3);

    // Bulk archive all cards in l1 and restore in reverse order -> original order is preserved.
    expect((await request(owner, `/api/lists/${l1.id}/archive-cards`, { method: 'POST' })).status).toBe(204);
    for (const id of [c2.id, c3.id, c1.id]) {
      expect((await request(owner, `/api/cards/${id}/restore`, { method: 'POST' })).status).toBe(200);
    }
    const afterCardRestores = await readJson<VisibleState>(await request(owner, `/api/boards/${board.id}`));
    const l1Cards = afterCardRestores.lists.find((l) => l.id === l1.id)!.cards;
    expect(l1Cards.map((c) => c.id)).toEqual([c1.id, c3.id, c2.id]);
    expect(new Set(l1Cards.map((c) => c.position)).size).toBe(3);

    // Trello import with unsorted/negative/fractional pos values preserves visible order and allows clean follow-up moves.
    const importRes = await request(owner, '/api/imports/trello', jsonRequest('POST', {
      id: 'order-roundtrip',
      name: 'Imported Order',
      lists: [
        { id: 't-l3', name: 'Third', pos: 300.5 },
        { id: 't-l1', name: 'First', pos: -10.25 },
        { id: 't-l2', name: 'Second', pos: 0.5 },
        { id: 't-closed', name: 'Archived List', pos: 50, closed: true },
      ],
      cards: [
        { id: 't-c3', name: 'C3', idList: 't-l1', pos: 100.75 },
        { id: 't-c1', name: 'C1', idList: 't-l1', pos: -5 },
        { id: 't-c2', name: 'C2', idList: 't-l1', pos: 12.125 },
        { id: 't-c4', name: 'C4', idList: 't-l2', pos: 2 },
        { id: 't-c0', name: 'C0', idList: 't-l2', pos: 1 },
      ],
      checklists: [
        {
          id: 't-g2', name: 'Second Group', idCard: 't-c1', pos: 20,
          checkItems: [
            { id: 't-i2', name: 'Step 2', pos: 20, state: 'incomplete' },
            { id: 't-i1', name: 'Step 1', pos: 10, state: 'complete' },
          ],
        },
        {
          id: 't-g1', name: 'First Group', idCard: 't-c1', pos: 10,
          checkItems: [],
        },
      ],
    }));
    expect(importRes.status).toBe(201);
    const { id: importedId } = await readJson<{ id: string }>(importRes);

    const importedBoard = await readJson<{
      lists: Array<ListBody & { cards: CardBody[] }>;
    }>(await request(owner, `/api/boards/${importedId}`));
    expect(importedBoard.lists.map((l) => l.title)).toEqual(['First', 'Second', 'Third']);
    expect(importedBoard.lists[0].cards.map((c) => c.title)).toEqual(['C1', 'C2', 'C3']);
    expect(importedBoard.lists[1].cards.map((c) => c.title)).toEqual(['C0', 'C4']);

    const importedExport = await readJson<{
      lists: Array<{ title: string; archived: boolean; cards: Array<{ title: string; checklists: Array<{ title: string }>; checklist: Array<{ title: string }> }> }>;
    }>(await request(owner, `/api/boards/${importedId}/export`));
    expect(importedExport.lists.map((l) => l.title)).toEqual(['First', 'Second', 'Archived List', 'Third']);
    expect(importedExport.lists[0].cards[0].checklists.map((g) => g.title)).toEqual(['First Group', 'Second Group']);
    expect(importedExport.lists[0].cards[0].checklist.map((item) => item.title)).toEqual(['Step 1', 'Step 2']);

    // Follow-up move on the imported board preserves strict order with no duplicates.
    const [impL1] = importedBoard.lists;
    const [impC1, impC2, impC3] = impL1.cards;
    expect(
      (await request(owner, `/api/cards/${impC3.id}/move`, jsonRequest('PATCH', {
        listId: impL1.id, previousCardId: impC1.id, nextCardId: impC2.id,
      }))).status,
    ).toBe(200);
    const afterImpMove = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${importedId}`),
    );
    const impCards = afterImpMove.lists[0].cards;
    expect(impCards.map((c) => c.title)).toEqual(['C1', 'C3', 'C2']);
    expect(new Set(impCards.map((c) => c.position)).size).toBe(3);
    for (let i = 1; i < impCards.length; i++) {
      expect(impCards[i].position).toBeGreaterThan(impCards[i - 1].position);
    }
  });

  it.each(['cards', 'lists'] as const)('appends %s past the fixed-step precision limit', async kind => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Tail');
    const parent = kind === 'cards' ? await createList(owner, board.id, 'Target') : board;
    const create = kind === 'cards' ? createCard : createList;
    const first = await create(owner, parent.id, 'First');
    let position = 2 ** 63 - 2048;
    sqlite.prepare(`UPDATE ${kind} SET position = ? WHERE id = ?`).run(position, first.id);
    const ids = [first.id];
    for (let i = 0; i < 5; i++) {
      const row = await create(owner, parent.id, String(i));
      expect(row.position).toBeGreaterThan(position);
      position = row.position;
      ids.push(row.id);
    }
    for (let reload = 0; reload < 2; reload++) {
      const { lists } = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
        await request(owner, `/api/boards/${board.id}`),
      );
      const rows = kind === 'cards' ? lists[0].cards : lists;
      expect(rows.map(row => row.id)).toEqual(ids);
    }
  });

  it('uses the same card ID tie-breaker as the board when inserting between equal card positions', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Ties');
    const list = await createList(owner, board.id, 'Target');
    const moving = await createCard(owner, list.id, 'Moving');
    for (const id of ['z', 'a']) {
      sqlite.prepare(`INSERT INTO cards(id,list_id,title,description,position,created_at,updated_at)
        VALUES (?,?,'tied','',1,'t','t')`).run(id, list.id);
    }
    const cards = async () => (await readJson<{ lists: { cards: CardBody[] }[] }>(
      await request(owner, `/api/boards/${board.id}`),
    )).lists[0].cards;
    expect((await cards()).map(card => card.id)).toEqual(['a', 'z', moving.id]);
    const res = await request(owner, `/api/cards/${moving.id}/move`, jsonRequest('PATCH', {
      listId: list.id, previousCardId: 'a', nextCardId: 'z',
    }));
    expect(res.status).toBe(200);
    const rows = await cards();
    expect(rows.map(card => card.id)).toEqual(['a', moving.id, 'z']);
    expect(rows[0].position).toBeLessThan(rows[1].position);
    expect(rows[1].position).toBeLessThan(rows[2].position);
  });

  it.each(['cards', 'lists'] as const)('keeps strict %s order through midpoint exhaustion', async (kind) => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Ordering');
    const parent = kind === 'cards' ? await createList(owner, board.id, 'Target') : board;
    const create = kind === 'cards' ? createCard : createList;
    const a = await create(owner, parent.id, 'A');
    let middle = await create(owner, parent.id, 'B');
    let tail = await create(owner, parent.id, 'C');
    const move = (item: ListBody | CardBody, next: string) =>
      request(owner, `/api/${kind}/${item.id}/move`, jsonRequest('PATCH', kind === 'cards'
        ? { listId: parent.id, previousCardId: a.id, nextCardId: next }
        : { previousListId: a.id, nextListId: next }));
    const state = () => request(owner, `/api/boards/${board.id}`).then(
      readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>,
    );
    // Repeatedly halve the same gap past the 52-bit mantissa.
    for (let i = 0; i < 55; i++) {
      expect((await move(tail, middle.id)).status).toBe(200);
      [middle, tail] = [tail, middle];
      const { lists } = await state();
      const rows = kind === 'cards' ? lists[0].cards : lists;
      expect(rows.map(row => row.id)).toEqual([a.id, middle.id, tail.id]);
      expect(rows[0].position).toBeLessThan(rows[1].position);
      expect(rows[1].position).toBeLessThan(rows[2].position);
    }
    if (kind === 'cards') {
      const source = await createList(owner, board.id, 'Source');
      const incoming = await createCard(owner, source.id, 'D');
      expect((await move(incoming, middle.id)).status).toBe(200);
      expect((await move(tail, middle.id)).status).toBe(409);
      const copy = await request(owner, `/api/lists/${parent.id}/copy`, { method: 'POST' });
      expect(copy.status).toBe(201);
      const { lists } = await state();
      expect(lists[1].cards).toEqual([]);
      for (const list of [lists[0], lists[2]]) {
        expect(list.cards.map(row => row.title)).toEqual(['A', 'D', 'C', 'B']);
      }
    }
  });

  it.each([
    ['cards', 'source'], ['cards', 'sibling'],
    ['lists', 'source'], ['lists', 'sibling'],
  ] as const)('rejects a stale %s rebalance when the %s changed', async (kind, changed) => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Race');
    const parent = kind === 'cards' ? await createList(owner, board.id, 'Target') : board;
    const create = kind === 'cards' ? createCard : createList;
    const a = await create(owner, parent.id, 'A');
    const b = await create(owner, parent.id, 'B');
    const c = await create(owner, parent.id, 'C');
    const position = sqlite.prepare(`UPDATE ${kind} SET position = ? WHERE id = ?`);
    position.run(1, a.id);
    position.run(1 + Number.EPSILON, b.id);
    const prepare = database.prepare.bind(database);
    let raced = false;
    database.prepare = (query) => {
      if (!raced && new RegExp('update [" ]*' + kind, 'i').test(query)) {
        raced = true;
        position.run(5000, changed === 'source' ? c.id : b.id);
      }
      return prepare(query);
    };
    const response = await request(owner, `/api/${kind}/${c.id}/move`, jsonRequest('PATCH',
      kind === 'cards' ? { listId: parent.id, previousCardId: a.id, nextCardId: b.id }
        : { previousListId: a.id, nextListId: b.id }));
    expect(raced).toBe(true);
    expect(response.status).toBe(409);
    expect(sqlite.prepare(`SELECT position FROM ${kind} ORDER BY position`).all()
      .map(row => row.position)).toEqual([1, changed === 'source' ? 1 + Number.EPSILON : c.position, 5000]);
  });

  it('rejects missing parents and cross-board writes even for a common owner', async () => {
    const owner = 'owner@example.invalid';
    const first = await createBoard(owner, 'First');
    const second = await createBoard(owner, 'Second');
    const source = await createList(owner, first.id, 'Source');
    const target = await createList(owner, second.id, 'Target');
    const card = await createCard(owner, source.id, 'Stay here');
    for (const [path, method, body, status] of [
      ['boards/missing/lists', 'POST', { title: 'Lost' }, 404],
      ['lists/missing/cards', 'POST', { title: 'Lost' }, 404],
      [`cards/${card.id}/move`, 'PATCH', { listId: 'missing', previousCardId: null, nextCardId: null }, 404],
      [`cards/${card.id}/move`, 'PATCH', { listId: target.id, previousCardId: null, nextCardId: null }, 409],
      [`cards/${card.id}/copy`, 'POST', { listId: target.id }, 409],
      [`lists/${source.id}/move-cards`, 'POST', { targetListId: target.id }, 409],
    ] as const) {
      expect((await request(owner, '/api/' + path, jsonRequest(method, body))).status, path).toBe(status);
    }
    expect(sqlite.prepare('SELECT id, list_id FROM cards').all()).toEqual([{ id: card.id, list_id: source.id }]);
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('merges unversioned disjoint edits and rejects stale conditional edits', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Edits');
    const list = await createList(owner, board.id, 'List');
    const card = await createCard(owner, list.id, 'Original');
    const path = `/api/cards/${card.id}`;
    const edit = (body: object) => request(owner, path, jsonRequest('PATCH', body));
    const responses = await Promise.all([edit({ title: 'First' }), edit({ description: 'Kept' })]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(await (await request(owner, path)).json()).toMatchObject({ title: 'First', description: 'Kept' });
    const stale = await edit({ title: 'Lost', expectedUpdatedAt: card.updatedAt });
    expect(stale.status).toBe(409);
    const { current } = await readJson<{ current: CardBody }>(stale);
    expect(current).toMatchObject({ title: 'First', description: 'Kept' });
    expect(current.updatedAt).not.toBe(card.updatedAt);
    const fresh = await edit({ title: 'Revised', expectedUpdatedAt: current.updatedAt });
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toMatchObject({ title: 'Revised', description: 'Kept' });
    expect((await edit({ archived: true, expectedUpdatedAt: current.updatedAt })).status).toBe(409);
    expect((await request(owner, path)).status).toBe(200);
  });

  it('counts only visible cards and lists through partial restores', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Counts');
    const first = await createList(owner, board.id, 'First');
    const second = await createList(owner, board.id, 'Second');
    const hidden = await createCard(owner, first.id, 'Hidden');
    const visible = await createCard(owner, first.id, 'Visible');
    const nested = await createCard(owner, second.id, 'Nested');
    const contents = async () => {
      const data = await readJson<{ lists: Array<{ id: string; cards: CardBody[] }> }>(
        await request(owner, `/api/boards/${board.id}`),
      );
      return data.lists.map(list => [list.id, list.cards.map(card => card.id)]);
    };
    const card = `/api/cards/${hidden.id}`;
    const list = `/api/lists/${second.id}`;
    for (const path of [card, list]) {
      expect((await request(owner, path, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    }
    expect(await contents()).toEqual([[first.id, [visible.id]]]);
    expect((await request(owner, list + '/restore', { method: 'POST' })).status).toBe(200);
    expect(await contents()).toEqual([[first.id, [visible.id]], [second.id, [nested.id]]]);
    expect((await request(owner, card + '/restore', { method: 'POST' })).status).toBe(200);
    expect(await contents()).toEqual([[first.id, [hidden.id, visible.id]], [second.id, [nested.id]]]);
  });

  it.each(['single', 'bulk'])('invalidates versions after same-millisecond %s archive and restore', async mode => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const owner = 'owner@example.invalid';
      const board = await createBoard(owner, 'Restore');
      const list = await createList(owner, board.id, 'List');
      const card = await createCard(owner, list.id, 'Original');
      const path = `/api/cards/${card.id}`;
      // A same-tick edit has already advanced the version past the wall clock.
      const edited = await request(owner, path, jsonRequest('PATCH', { title: 'Edited' }));
      expect(edited.status).toBe(200);
      const { updatedAt: expectedUpdatedAt } = await readJson<CardBody>(edited);
      const archive = mode === 'bulk'
        ? await request(owner, `/api/lists/${list.id}/archive-cards`, { method: 'POST' })
        : await request(owner, path, jsonRequest('PATCH', { archived: true, expectedUpdatedAt }));
      expect(archive.status).toBe(204);
      expect((await request(owner, path + '/restore', { method: 'POST' })).status).toBe(200);
      const stale = await request(owner, path, jsonRequest('PATCH', { title: 'Late', expectedUpdatedAt }));
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ current: { title: 'Edited' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks the version inside the assignment batch and preserves existing members', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Race');
    const member = await addMember(owner, board.id, 'member@example.invalid');
    const list = await createList(owner, board.id, 'List');
    const card = await createCard(owner, list.id, 'Original');
    const path = `/api/cards/${card.id}`;
    const edit = (body: object) => request(owner, path, jsonRequest('PATCH', body));
    const assigned = await readJson<CardBody>(await edit({
      assigneeId: member.id, expectedUpdatedAt: card.updatedAt,
    }));
    expect(assigned.assigneeId).toBe(member.id);
    const batch = database.batch.bind(database);
    database.batch = (async <T>(statements: D1PreparedStatement[]) => {
      database.batch = batch;
      sqlite.prepare("UPDATE cards SET title = 'Winner', updated_at = ? WHERE id = ?")
        .run('2030-01-01T00:00:00.000Z', card.id);
      return batch<T>(statements);
    }) as Env['DB']['batch'];
    const stale = await edit({ assigneeId: null, expectedUpdatedAt: assigned.updatedAt });
    expect(stale.status).toBe(409);
    expect(await (await request(owner, path)).json()).toMatchObject({
      title: 'Winner', assigneeId: member.id, assigneeIds: [member.id],
    });
  });

  it('preserves a concurrent board description when renaming', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Original');
    const prepare = database.prepare.bind(database);
    database.prepare = (query) => {
      if (/update "boards"/i.test(query)) {
        sqlite.prepare("UPDATE boards SET description = 'New' WHERE id = ?").run(board.id);
      }
      return prepare(query);
    };
    const response = await request(owner, `/api/boards/${board.id}`, jsonRequest('PATCH', { title: 'Renamed' }));
    expect(await response.json()).toMatchObject({ title: 'Renamed', description: 'New' });
  });

  it.each(['edit', 'comment', 'move'])('blocks a card %s if archive wins before the write', async (action) => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Race');
    const list = await createList(owner, board.id, 'List');
    const target = await createList(owner, board.id, 'Target');
    const card = await createCard(owner, list.id, 'Original');
    const prepare = database.prepare.bind(database);
    database.prepare = (query) => {
      if (/update "cards"|insert into "comments"/i.test(query)) {
        sqlite.prepare("UPDATE cards SET archived_at = '2026-01-01' WHERE id = ?").run(card.id);
      }
      return prepare(query);
    };
    const path = `/api/cards/${card.id}`;
    const response = action === 'comment'
      ? await request(owner, path + '/comments', jsonRequest('POST', { body: 'Late' }))
      : action === 'move'
        ? await request(owner, path + '/move', jsonRequest('PATCH', {
          listId: target.id, previousCardId: null, nextCardId: null,
        }))
        : await request(owner, path, jsonRequest('PATCH', { title: 'Late' }));
    expect(response.status).toBe(action === 'move' ? 409 : 404);
    expect(sqlite.prepare('SELECT title, list_id FROM cards').get()).toEqual({
      title: 'Original', list_id: list.id,
    });
    expect(sqlite.prepare('SELECT id FROM comments').all()).toEqual([]);
  });

  it.each(['sort', 'move-cards'])('keeps a concurrent move intact during %s', async (action) => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Ordering');
    const source = await createList(owner, board.id, 'Source');
    const target = await createList(owner, board.id, 'Target');
    const first = await createCard(owner, source.id, 'Z');
    const second = await createCard(owner, source.id, 'A');
    const prepare = database.prepare.bind(database);
    let raced = false;
    database.prepare = (query) => {
      if (!raced && /update "?cards/i.test(query)) {
        raced = true;
        sqlite.prepare('UPDATE cards SET list_id = ? WHERE id = ?').run(target.id, first.id);
      }
      return prepare(query);
    };
    const response = await request(owner, `/api/lists/${source.id}/${action}`,
      jsonRequest('POST', action === 'sort' ? { by: 'title' } : { targetListId: target.id }));
    expect(raced).toBe(true);
    expect(response.status).toBe(action === 'sort' ? 409 : 204);
    expect(sqlite.prepare('SELECT id, list_id, position FROM cards ORDER BY position').all()).toEqual([
      { id: first.id, list_id: target.id, position: first.position },
      { id: second.id, list_id: action === 'sort' ? source.id : target.id, position: second.position },
    ]);
  });

  it.each([
    ['2026-03-29', '2026-03-29T22:00:00Z'],
    ['2026-10-25', '2026-10-25T23:00:00Z'],
  ])('preserves %s across Prague midnight, export and API replay', async (dueDate, midnight) => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Dates');
    const list = await createList(owner, board.id, 'Scheduled');
    const card = await createCard(owner, list.id, 'Deadline');
    const path = `/api/cards/${card.id}`;
    const boardPath = `/api/boards/${board.id}`;
    const readBoard = async (url: string) =>
      readJson<{ lists: { cards: CardBody[] }[] }>(await request(owner, url));

    try {
      vi.stubEnv('TZ', 'Europe/Prague');
      vi.setSystemTime(Date.parse(midnight) - 1);
      const saved = await request(owner, path, jsonRequest('PATCH', { dueDate }));
      expect(saved.status).toBe(200);
      expect(sqlite.prepare('SELECT due_date FROM cards WHERE id = ?').get(card.id))
        .toEqual({ due_date: dueDate });

      vi.setSystemTime(new Date(midnight));
      expect(await readJson(await request(owner, path))).toMatchObject({ dueDate });
      expect((await readBoard(boardPath)).lists[0].cards[0].dueDate).toBe(dueDate);

      vi.stubEnv('TZ', 'UTC');
      const exported = (await readBoard(boardPath + '/export')).lists[0].cards[0];
      expect(exported.dueDate).toBe(dueDate);

      vi.stubEnv('TZ', 'America/Los_Angeles');
      const copy = await createCard(owner, list.id, 'Replay');
      const replay = await request(owner, `/api/cards/${copy.id}`,
        jsonRequest('PATCH', { dueDate: exported.dueDate }));
      expect(replay.status).toBe(200);
      expect(await readJson(replay)).toMatchObject({ dueDate });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('supports list copy, sort, move-cards, archive-cards, and card copy', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Power Ops');
    const l1 = await createList(owner, board.id, 'Backlog');
    const l2 = await createList(owner, board.id, 'Doing');

    const cZ = await createCard(owner, l1.id, 'Zeta');
    const cA = await createCard(owner, l1.id, 'Alpha');
    await request(
      owner,
      `/api/cards/${cZ.id}`,
      jsonRequest('PATCH', { dueDate: '2026-12-20', startDate: '2026-12-10', coverColor: '#3b6e5c' }),
    );
    await request(
      owner,
      `/api/cards/${cA.id}`,
      jsonRequest('PATCH', { dueDate: '2026-12-25', description: 'UniqueNeedleInDescription' }),
    );

    // Search matches card description too
    const descSearch = await readJson<SearchBody>(
      await request(owner, '/api/search?q=UniqueNeedle'),
    );
    expect(descSearch.results.map((r) => r.id)).toEqual([cA.id]);

    // Sort by title (Alpha before Zeta)
    expect(
      (await request(owner, `/api/lists/${l1.id}/sort`, jsonRequest('POST', { by: 'title' }))).status,
    ).toBe(204);
    let state = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    expect(state.lists[0].cards.map((c) => c.title)).toEqual(['Alpha', 'Zeta']);

    // Sort by dueDate (Zeta Dec 20 before Alpha Dec 25)
    expect(
      (await request(owner, `/api/lists/${l1.id}/sort`, jsonRequest('POST', { by: 'dueDate' }))).status,
    ).toBe(204);
    state = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    expect(state.lists[0].cards.map((c) => c.title)).toEqual(['Zeta', 'Alpha']);

    // Copy card into Doing
    const copiedCardRes = await request(
      owner,
      `/api/cards/${cZ.id}/copy`,
      jsonRequest('POST', { listId: l2.id, title: 'Zeta Clone' }),
    );
    expect(copiedCardRes.status).toBe(201);
    const copiedCard = await readJson<CardBody>(copiedCardRes);
    expect(copiedCard.listId).toBe(l2.id);
    expect(copiedCard.title).toBe('Zeta Clone');

    // Copy list
    const copiedListRes = await request(
      owner,
      `/api/lists/${l1.id}/copy`,
      jsonRequest('POST', { title: 'Backlog Copy' }),
    );
    expect(copiedListRes.status).toBe(201);

    // Move all cards from Backlog to Doing
    expect(
      (await request(owner, `/api/lists/${l1.id}/move-cards`, jsonRequest('POST', { targetListId: l2.id }))).status,
    ).toBe(204);
    state = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    expect(state.lists.find((l) => l.id === l1.id)?.cards).toHaveLength(0);
    expect(state.lists.find((l) => l.id === l2.id)?.cards).toHaveLength(3);

    // Archive all cards in Doing
    expect(
      (await request(owner, `/api/lists/${l2.id}/archive-cards`, { method: 'POST' })).status,
    ).toBe(204);
    state = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    expect(state.lists.find((l) => l.id === l2.id)?.cards).toHaveLength(0);
  });

  it('supports multi-member card assignment, multiple named checklists, and comment editing', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const ownerUser = await me(owner);
    const board = await createBoard(owner, 'Collab');
    const memberRecord = await addMember(owner, board.id, member);
    const list = await createList(owner, board.id, 'Work');
    const card = await createCard(owner, list.id, 'Multi-feature card');

    // Assign both owner and member
    expect(
      (await request(owner, `/api/cards/${card.id}/members/${ownerUser.id}`, { method: 'PUT' })).status,
    ).toBe(204);
    expect(
      (await request(owner, `/api/cards/${card.id}/members/${memberRecord.id}`, { method: 'PUT' })).status,
    ).toBe(204);

    // Create two named checklists and add items
    const g1 = await readJson<{ id: string; title: string }>(
      await request(owner, `/api/cards/${card.id}/checklists`, jsonRequest('POST', { title: 'QA' })),
    );
    const g2 = await readJson<{ id: string; title: string }>(
      await request(owner, `/api/cards/${card.id}/checklists`, jsonRequest('POST', { title: 'Release' })),
    );
    expect(
      (await request(owner, `/api/cards/${card.id}/checklist`, jsonRequest('POST', { title: 'Check mobile', checklistId: g1.id }))).status,
    ).toBe(201);
    expect(
      (await request(owner, `/api/cards/${card.id}/checklist`, jsonRequest('POST', { title: 'Deploy', checklistId: g2.id }))).status,
    ).toBe(201);

    // Edit own comment & reject non-author edit
    const createdComment = await readJson<CommentBody>(
      await request(owner, `/api/cards/${card.id}/comments`, jsonRequest('POST', { body: 'Initial note' })),
    );
    const forbiddenEdit = await request(
      member,
      `/api/comments/${createdComment.id}`,
      jsonRequest('PATCH', { body: 'Tampered' }),
    );
    await expectError(forbiddenEdit, 403, 'FORBIDDEN', 'Only the author can edit this comment.');

    const editedComment = await readJson<CommentBody & { updatedAt?: string }>(
      await request(owner, `/api/comments/${createdComment.id}`, jsonRequest('PATCH', { body: 'Updated note' })),
    );
    expect(editedComment.body).toBe('Updated note');
    expect(editedComment.updatedAt).toBeTruthy();

    // Verify detail payload
    const detail = await readJson<CardDetailBody & { assigneeIds: string[]; checklists: Array<{ id: string; title: string }> }>(
      await request(owner, `/api/cards/${card.id}`),
    );
    expect(detail.assigneeIds.sort()).toEqual([ownerUser.id, memberRecord.id].sort());
    expect(detail.checklists.map((g) => g.title)).toEqual(['QA', 'Release']);

    // Removing board member cleans up card_members via trigger
    expect(
      (await request(owner, `/api/boards/${board.id}/members/${memberRecord.id}`, { method: 'DELETE' })).status,
    ).toBe(204);
    const detailAfter = await readJson<CardDetailBody & { assigneeIds: string[] }>(
      await request(owner, `/api/cards/${card.id}`),
    );
    expect(detailAfter.assigneeIds).toEqual([ownerUser.id]);
  });

  it('reports a missing card when it disappears during PATCH', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Race');
    const list = await createList(owner, board.id, 'Todo');
    const card = await createCard(owner, list.id, 'Original');
    const prepare = database.prepare.bind(database);
    let deleted = false;
    database.prepare = (query) => {
      if (!deleted && /update "?cards"? set/i.test(query)) {
        sqlite.prepare('DELETE FROM cards WHERE id = ?').run(card.id);
        deleted = true;
      }
      return prepare(query);
    };

    const response = await request(owner, `/api/cards/${card.id}`,
      jsonRequest('PATCH', { title: 'Edited' }));
    expect(deleted).toBe(true);
    await expectError(response, 404, 'NOT_FOUND', 'Card not found.');
  });

  it('prevents removed board members from being assigned during concurrent updates', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const board = await createBoard(owner, 'Race Board');
    const memberRecord = await addMember(owner, board.id, member);
    const list = await createList(owner, board.id, 'Todo');
    const card = await createCard(owner, list.id, 'Assigned Card');

    // Simulate the member being removed right before the assignment write batch runs.
    const originalBatch = database.batch.bind(database);
    let intercepted = false;
    database.batch = (async <T = unknown>(statements: D1PreparedStatement[]) => {
      if (!intercepted) {
        intercepted = true;
        sqlite
          .prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?')
          .run(board.id, memberRecord.id);
      }
      return originalBatch<T>(statements);
    }) as Env['DB']['batch'];

    try {
      const putRes = await request(
        owner,
        `/api/cards/${card.id}/members/${memberRecord.id}`,
        { method: 'PUT' },
      );
      await expectError(putRes, 400, 'VALIDATION_ERROR', 'Choose a member of this board.');

      const detail = await readJson<CardDetailBody & { assigneeIds: string[] }>(
        await request(owner, `/api/cards/${card.id}`),
      );
      expect(detail.assigneeIds).toEqual([]);
      expect(detail.assigneeId).toBeNull();

      // Re-add member and test PATCH /cards/:id with concurrent removal too.
      const readded = await addMember(owner, board.id, member);
      intercepted = false;
      const patchRes = await request(
        owner,
        `/api/cards/${card.id}`,
        jsonRequest('PATCH', { assigneeId: readded.id }),
      );
      await expectError(patchRes, 400, 'VALIDATION_ERROR', 'Choose a member of this board.');

      const detailAfterPatch = await readJson<CardDetailBody & { assigneeIds: string[] }>(
        await request(owner, `/api/cards/${card.id}`),
      );
      expect(detailAfterPatch.assigneeIds).toEqual([]);
      expect(detailAfterPatch.assigneeId).toBeNull();

      // Unknown user UUID should also return 400 without FK error.
      const unknownRes = await request(
        owner,
        `/api/cards/${card.id}`,
        jsonRequest('PATCH', { assigneeId: crypto.randomUUID() }),
      );
      await expectError(unknownRes, 400, 'VALIDATION_ERROR', 'Choose a member of this board.');
    } finally {
      database.batch = originalBatch;
    }
  });

  it('copies a list with 105 cards under D1 bound-parameter limits', async () => {
    const owner = 'owner@example.invalid';
    const ownerUser = await me(owner);
    const board = await createBoard(owner, 'Large Copy Board');
    const list = await createList(owner, board.id, 'Big List');
    const label = await readJson<{ id: string }>(
      await request(
        owner,
        `/api/boards/${board.id}/labels`,
        jsonRequest('POST', { name: 'Bug', color: '#ef4444' }),
      ),
    );

    // Seed 105 active cards directly to keep the test fast while exercising the API copy path.
    const now = new Date().toISOString();
    const insertCard = sqlite.prepare(
      `INSERT INTO cards (id, list_id, title, description, completed, assignee_id, position, created_at, updated_at)
       VALUES (?, ?, ?, '', 0, ?, ?, ?, ?)`,
    );
    const insertLabel = sqlite.prepare(
      `INSERT INTO card_labels (card_id, label_id) VALUES (?, ?)`,
    );
    const insertMember = sqlite.prepare(
      `INSERT INTO card_members (card_id, user_id) VALUES (?, ?)`,
    );
    const insertChecklist = sqlite.prepare(
      `INSERT INTO checklists (id, card_id, title, position) VALUES (?, ?, ?, 1)`,
    );
    const insertItem = sqlite.prepare(
      `INSERT INTO checklist_items (id, card_id, checklist_id, title, completed, position) VALUES (?, ?, ?, ?, 0, 1)`,
    );

    sqlite.exec('BEGIN');
    for (let i = 1; i <= 105; i++) {
      const cardId = crypto.randomUUID();
      insertCard.run(cardId, list.id, `Card ${i}`, i === 1 ? ownerUser.id : null, i * 1024, now, now);
      if (i <= 20) {
        insertLabel.run(cardId, label.id);
      }
      if (i === 1) {
        insertMember.run(cardId, ownerUser.id);
        const groupId = crypto.randomUUID();
        insertChecklist.run(groupId, cardId, 'Tasks');
        insertItem.run(crypto.randomUUID(), cardId, groupId, 'Subtask 1');
      }
    }
    sqlite.exec('COMMIT');

    const copyRes = await request(
      owner,
      `/api/lists/${list.id}/copy`,
      jsonRequest('POST', { title: 'Big List Copy' }),
    );
    expect(copyRes.status).toBe(201);
    const copiedList = await readJson<ListBody>(copyRes);

    const boardState = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    const dup = boardState.lists.find((l) => l.id === copiedList.id);
    expect(dup?.cards).toHaveLength(105);
    expect(dup?.cards[0].title).toBe('Card 1');
    expect(dup?.cards[104].title).toBe('Card 105');

    const firstCopiedDetail = await readJson<
      CardDetailBody & {
        labels: Array<{ id: string }>;
        assigneeIds: string[];
        checklists: Array<{ title: string }>;
        checklist: Array<{ title: string }>;
      }
    >(await request(owner, `/api/cards/${dup!.cards[0].id}`));
    expect(firstCopiedDetail.labels.map((l) => l.id)).toEqual([label.id]);
    expect(firstCopiedDetail.assigneeIds).toEqual([ownerUser.id]);
    expect(firstCopiedDetail.checklists.map((g) => g.title)).toEqual(['Tasks']);
    expect(firstCopiedDetail.checklist.map((item) => item.title)).toEqual(['Subtask 1']);
  });

  it('matches Czech case in titles and descriptions while preserving accents and literal punctuation', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Search');
    const list = await createList(owner, board.id, 'Backlog');
    const card = await createCard(owner, list.id, 'PŘÍLIŠ [.*]+?');
    await request(
      owner,
      `/api/cards/${card.id}`,
      jsonRequest('PATCH', { description: 'žluťoučký kůň' }),
    );

    const search = async (q: string) => {
      const response = await request(owner, `/api/search?${new URLSearchParams({ q })}`);
      expect(response.status).toBe(200);
      return (await readJson<SearchBody>(response)).results.map((r) => r.id);
    };
    expect(await search('  příliš [.*]+?  ')).toEqual([card.id]);
    expect(await search('ŽLUŤOUČKÝ KŮŇ')).toEqual([card.id]);
    expect(await search('prilis')).toEqual([]);
    expect(await search('PŘÍLIŠ .*')).toEqual([]);
  });

  it('rejects empty, whitespace-only and overlong search queries', async () => {
    for (const q of ['', ' \t\n ', 'a'.repeat(201), 'ř'.repeat(5000)]) {
      const response = await request('owner@example.invalid', `/api/search?${new URLSearchParams({ q })}`);
      expect(response.status).toBe(400);
    }
  });

  it('folds Czech case at the trimmed search limit and keeps plain spellings distinct', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Search');
    const list = await createList(owner, board.id, 'Backlog');
    const keyword = 'ÁčĎéĚíŇóŘšŤúŮýŽ'.padEnd(200, 'a');
    const accented = await createCard(owner, list.id, keyword.toUpperCase());
    const plain = await createCard(owner, list.id, 'ACDEEINORSTUUYZ');
    const search = async (q: string) => {
      const response = await request(owner, `/api/search?${new URLSearchParams({ q })}`);
      expect(response.status).toBe(200);
      return readJson<SearchBody>(response);
    };

    expect((await search(`  ${keyword}  `)).results.map(r => r.id)).toEqual([accented.id]);
    expect((await search('acDeEiNorStUuyZ')).results.map(r => r.id)).toEqual([plain.id]);
    expect(await search('nenalezeno')).toEqual({ results: [], nextOffset: null });
  });

  it('searches long queries, wildcards, and multibyte characters without hitting D1 LIKE limits', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Search Limits');
    const list = await createList(owner, board.id, 'Backlog');

    const longAscii = 'a'.repeat(49) + 'LongQueryTail_100%_Match\\End';
    const multibyte = '🚀'.repeat(20) + '日本語検索テスト';
    const c1 = await createCard(owner, list.id, longAscii);
    const c2 = await createCard(owner, list.id, 'Plain card');
    await request(
      owner,
      `/api/cards/${c2.id}`,
      jsonRequest('PATCH', { description: `Contains ${multibyte} inside body` }),
    );

    const longRes = await request(
      owner,
      `/api/search?q=${encodeURIComponent(longAscii.toUpperCase())}`,
    );
    expect(longRes.status).toBe(200);
    const longPage = await readJson<{ results: Array<{ id: string }> }>(longRes);
    expect(longPage.results.map((r) => r.id)).toEqual([c1.id]);

    const multiRes = await request(
      owner,
      `/api/search?q=${encodeURIComponent(multibyte)}`,
    );
    expect(multiRes.status).toBe(200);
    const multiPage = await readJson<{ results: Array<{ id: string }> }>(multiRes);
    expect(multiPage.results.map((r) => r.id)).toEqual([c2.id]);
  });

  it('assigns unique positions when restoring archived cards and lists', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Restore Ordering');
    const l1 = await createList(owner, board.id, 'List 1');
    const l2 = await createList(owner, board.id, 'List 2');

    // Archive last card, create another, then restore original -> positions must be distinct.
    const c1 = await createCard(owner, l1.id, 'Card 1');
    const c2 = await createCard(owner, l1.id, 'Card 2');
    expect(
      (await request(owner, `/api/cards/${c2.id}`, jsonRequest('PATCH', { archived: true }))).status,
    ).toBe(204);
    const c3 = await createCard(owner, l1.id, 'Card 3');
    expect(c3.position).toBe(c2.position);

    const restoredCardRes = await request(owner, `/api/cards/${c2.id}/restore`, { method: 'POST' });
    expect(restoredCardRes.status).toBe(200);
    const restoredCard = await readJson<CardBody>(restoredCardRes);
    expect(restoredCard.position).toBeGreaterThan(c3.position);

    let boardState = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    const cardPositions = boardState.lists
      .find((l) => l.id === l1.id)!
      .cards.map((c) => c.position);
    expect(new Set(cardPositions).size).toBe(3);
    expect(cardPositions).toEqual([c1.position, c3.position, restoredCard.position]);

    // Archive last list, create another, then restore original -> positions must be distinct.
    expect(
      (await request(owner, `/api/lists/${l2.id}`, jsonRequest('PATCH', { archived: true }))).status,
    ).toBe(204);
    const l3 = await createList(owner, board.id, 'List 3');
    expect(l3.position).toBe(l2.position);

    const restoredListRes = await request(owner, `/api/lists/${l2.id}/restore`, { method: 'POST' });
    expect(restoredListRes.status).toBe(200);
    const restoredList = await readJson<ListBody>(restoredListRes);
    expect(restoredList.position).toBeGreaterThan(l3.position);

    boardState = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    const listPositions = boardState.lists.map((l) => l.position);
    expect(new Set(listPositions).size).toBe(3);

    // Restoring an archived card inside an archived list also avoids list position collisions.
    const cInL2 = await createCard(owner, l2.id, 'Nested Card');
    expect(
      (await request(owner, `/api/cards/${cInL2.id}`, jsonRequest('PATCH', { archived: true }))).status,
    ).toBe(204);
    expect(
      (await request(owner, `/api/lists/${l2.id}`, jsonRequest('PATCH', { archived: true }))).status,
    ).toBe(204);
    const l4 = await createList(owner, board.id, 'List 4');
    expect(l4.position).toBe(restoredList.position);

    const nestedRestoreRes = await request(owner, `/api/cards/${cInL2.id}/restore`, {
      method: 'POST',
    });
    expect(nestedRestoreRes.status).toBe(200);
    boardState = await readJson<{ lists: Array<ListBody & { cards: CardBody[] }> }>(
      await request(owner, `/api/boards/${board.id}`),
    );
    const finalListPositions = boardState.lists.map((l) => l.position);
    expect(new Set(finalListPositions).size).toBe(4);
  });
});

describe('read page boundaries', () => {
  const owner = 'owner@example.test';
  const id = (n: number) => String(n).padStart(3, '0');
  const ids = (count: number) => Array.from({ length: count }, (_, i) => id(i));
  const keys = (rows: { id: string }[]) => rows.map(row => row.id);
  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
  });
  afterEach(() => sqlite.close());

  it.each([
    ['lists', "board_id='b' AND archived_at IS NULL", 'position, id', 'lists_board_id_idx'],
    ['cards', "list_id='l' AND archived_at IS NULL", 'position, id', 'cards_list_id_idx'],
    ['comments', "card_id='c'", 'created_at DESC, id DESC', 'comments_card_idx'],
  ])('uses the %s index through the final tie-breaker', (table, filter, order, index) => {
    const plan = sqlite.prepare(
      `EXPLAIN QUERY PLAN SELECT * FROM ${table} WHERE ${filter} ORDER BY ${order} LIMIT 101`,
    ).all().map(row => row.detail).join(' ');
    expect(plan).toContain(index);
    expect(plan).not.toContain('TEMP B-TREE');
  });

  it('only signals another discussion page when a further comment exists', async () => {
    const user = await me(owner);
    const board = await createBoard(owner, 'B');
    const list = await createList(owner, board.id, 'L');
    const card = await createCard(owner, list.id, 'C');
    const path = '/api/cards/' + card.id;
    const insert = sqlite.prepare(
      "INSERT INTO comments(id,card_id,user_id,body,created_at) VALUES (?,?,?,'body','t')",
    );
    for (const key of ids(100)) insert.run(key, card.id, user.id);
    expect((await request(owner, path)).headers.get('X-Next-Offset')).toBeNull();
    insert.run('100', card.id, user.id);
    expect((await request(owner, path)).headers.get('X-Next-Offset')).toBe('100');
  });

  it.each([0, 100, 101])('pages %i boards with identical timestamps', async count => {
    const user = await me(owner);
    for (const key of ids(count).reverse()) {
      sqlite.prepare("INSERT INTO boards(id,title,created_at,updated_at) VALUES (?, 'B','t','t')").run(key);
      sqlite.prepare("INSERT INTO board_members(board_id,user_id,role,created_at) VALUES (?,?,'owner','t')").run(key, user.id);
    }
    await createBoard('outsider@example.test', 'Private');
    for (const offset of [0, 100]) {
      const res = await request(owner, '/api/boards?offset=' + offset);
      expect(res.headers.get('X-Next-Offset')).toBe(count > offset + 100 ? '100' : null);
      expect(keys(await readJson<BoardBody[]>(res))).toEqual(ids(count).slice(offset, offset + 100));
    }
    expect((await request(owner, '/api/boards?offset=-1')).status).toBe(400);
  });

  it.each([0, 50, 51, 250, 251])('pages %i tied cards and search matches', async count => {
    const board = await createBoard(owner, 'B');
    const list = await createList(owner, board.id, 'L');
    for (const key of ids(count).reverse()) {
      sqlite.prepare("INSERT INTO cards(id,list_id,title,description,position,created_at,updated_at) VALUES (?,?,'match','',1,'t','t')").run(key, list.id);
    }
    const outsider = 'outsider@example.test';
    const hidden = await createBoard(outsider, 'A');
    const privateList = await createList(outsider, hidden.id, 'Private');
    await createCard(outsider, privateList.id, 'match');
    const batch = vi.spyOn(database, 'batch');
    for (const offset of [0, 250]) {
      batch.mockClear();
      const res = await request(owner, '/api/boards/' + board.id + '?offset=' + offset);
      expect(res.headers.get('X-Next-Offset')).toBe(count > offset + 250 ? '250' : null);
      const data = await readJson<{ lists: { cards: CardBody[] }[] }>(res);
      expect(keys(data.lists.flatMap(l => l.cards))).toEqual(ids(count).slice(offset, offset + 250));
      if (!offset) expect(data.lists).toHaveLength(1);
      // Cards, labels and members share one batch even on a full page.
      expect(batch.mock.calls.map(([queries]) => queries.length)).toEqual(count > offset ? [3] : []);
    }
    for (const offset of [0, 50]) {
      const res = await request(owner, '/api/search?q=match&offset=' + offset);
      const data = await readJson<{ results: CardBody[]; nextOffset: number | null }>(res);
      expect(keys(data.results)).toEqual(ids(count).slice(offset, offset + 50));
      expect(data.nextOffset).toBe(count > offset + 50 ? offset + 50 : null);
    }
  });

  it.each([0, 100, 101, 250, 251])('orders %i empty lists and archived rows', async count => {
    const board = await createBoard(owner, 'B');
    const path = '/api/boards/' + board.id;
    for (const key of ids(count).reverse()) {
      sqlite.prepare("INSERT INTO lists(id,board_id,title,position,created_at,updated_at) VALUES (?,?,'L',1,'t','t')").run(key, board.id);
      sqlite.prepare("INSERT INTO cards(id,list_id,title,description,position,created_at,updated_at,archived_at) VALUES (?,?,'C','',1,'t','t','t')").run(key, key);
    }
    const active = await request(owner, path);
    expect(active.headers.get('X-Next-Offset')).toBe(count > 250 ? '250' : null);
    expect(keys((await readJson<{ lists: ListBody[] }>(active)).lists)).toEqual(ids(count).slice(0, 250));
    sqlite.exec("UPDATE lists SET archived_at = 't'");
    for (const offset of [0, 100]) {
      const res = await request(owner, path + '/archived?offset=' + offset);
      expect(res.headers.get('X-Next-Offset')).toBe(count > offset + 100 ? String(offset + 100) : null);
      const data = await readJson<{ lists: ListBody[]; cards: CardBody[] }>(res);
      const expected = ids(count).reverse().slice(offset, offset + 100);
      expect(keys(data.lists)).toEqual(expected);
      expect(keys(data.cards)).toEqual(expected);
    }
  });

  it('pages a legacy assignee exactly once across the 100-member boundary', async () => {
    const board = await createBoard(owner, 'B');
    const list = await createList(owner, board.id, 'L');
    const card = await createCard(owner, list.id, 'C');
    const path = '/api/cards/' + card.id;
    const add = (key: string) => {
      sqlite.prepare("INSERT INTO users VALUES (?,?,'t')").run(key, key + '@example.test');
      sqlite.prepare("INSERT INTO board_members(board_id,user_id,role,created_at) VALUES (?,?,'member','t')").run(board.id, key);
    };
    add(id(100));
    sqlite.prepare('UPDATE cards SET assignee_id=? WHERE id=?').run(id(100), card.id);
    const read = async (suffix = '') => {
      const res = await request(owner, path + suffix);
      const data = await readJson<{ assigneeIds: string[] }>(res);
      return data.assigneeIds;
    };
    expect(await read()).toEqual([id(100)]);
    for (const key of ids(100).reverse()) {
      add(key);
      sqlite.prepare('INSERT INTO card_members VALUES (?,?)').run(card.id, key);
    }
    for (const dualWritten of [false, true]) {
      if (dualWritten)
        sqlite.prepare('INSERT INTO card_members VALUES (?,?)').run(card.id, id(100));
      expect(await read()).toEqual(ids(100));
      expect(await read('?offset=100')).toEqual([id(100)]);
    }
  });

  it.each([0, 99, 100, 101])('pages %i tied card detail rows without losing selections', async count => {
    const user = await me(owner);
    const board = await createBoard(owner, 'B');
    const list = await createList(owner, board.id, 'L');
    const card = await createCard(owner, list.id, 'C');
    for (const key of ids(count).reverse()) {
      sqlite.prepare("INSERT INTO comments(id,card_id,user_id,body,created_at) VALUES (?,?,?,'body','t')").run(key, card.id, user.id);
      sqlite.prepare("INSERT INTO labels(id,board_id,name,color) VALUES (?,?,'same','blue')").run(key, board.id);
      sqlite.prepare("INSERT INTO card_labels(card_id,label_id) VALUES (?,?)").run(card.id, key);
      sqlite.prepare("INSERT INTO checklists(id,card_id,title,position) VALUES (?,?,'G',1)").run(key, card.id);
      sqlite.prepare("INSERT INTO checklist_items(id,card_id,title,position) VALUES (?,?,'I',1)").run(key, card.id);
      sqlite.prepare("INSERT INTO attachments(id,card_id,user_id,object_key,filename,content_type,size,created_at) VALUES (?,?,?,?,'f','text/plain',1,'t')").run(key, card.id, user.id, key);
      sqlite.prepare("INSERT INTO users VALUES (?,?,'t')").run(key, key + '@example.test');
      sqlite.prepare("INSERT INTO board_members(board_id,user_id,role,created_at) VALUES (?,?,'member','t')").run(board.id, key);
      sqlite.prepare("INSERT INTO card_members VALUES (?,?)").run(card.id, key);
    }
    for (const offset of [0, 100]) {
      const res = await request(owner, '/api/cards/' + card.id + '?offset=' + offset);
      const members = await request(owner, '/api/boards/' + board.id + '/members?offset=' + offset);
      const next = count + 1 > offset + 100 ? '100' : null;
      expect(members.headers.get('X-Next-Offset')).toBe(next);
      expect(res.headers.get('X-Next-Offset')).toBe(next);
      const data = await readJson<import('@tact/shared').CardDetail>(res);
      const expected = ids(count).slice(offset, offset + 100);
      expect(keys(data.members)).toEqual([...ids(count), user.id].slice(offset, offset + 100));
      expect(keys(await readJson<UserBody[]>(members))).toEqual(keys(data.members));
      expect(data.assigneeIds).toEqual(expected);
      for (const rows of [data.labels, data.availableLabels, data.checklists, data.checklist])
        expect(keys(rows)).toEqual(expected);
      for (const rows of [data.comments, data.attachments])
        expect(keys(rows)).toEqual(ids(count).reverse().slice(offset, offset + 100));
    }
  });
});
