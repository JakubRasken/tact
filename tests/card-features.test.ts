import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ATTACHMENT_BYTES,
  type Attachment,
  type Board,
  type BoardDetail,
  type Card,
  type CardDetail,
  type ChecklistGroup,
  type ChecklistItem,
  type Comment,
  type Label,
  type List,
  type SearchPage,
} from '@tact/shared';
import type { Env } from '../apps/api/src/env';
import { runExportVerifier } from './run-export-verifier';
import app from '../apps/api/src/index';
import { emptyFilter, filterBoard } from '../apps/web/src/board/filters';
import { safeName } from '../apps/api/src/routes/attachments';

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
    const statement = this.sqlite.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement.all(...this.params) as unknown as T[];
  }

  async all<T = Row>(): Promise<TestD1Result<T>> {
    return this.executeAll<T>();
  }

  async run<T = Row>(): Promise<TestD1Result<T>> {
    const statement = this.sqlite.prepare(this.sql);
    const { changes, lastInsertRowid } = statement.run(...this.params);
    return makeResult<T>([], Number(changes), Number(lastInsertRowid));
  }

  executeAll<T = Row>(): TestD1Result<T> {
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

class TestR2Bucket {
  readonly objects = new Map<string, Uint8Array>();
  failPut = false;
  failGet = false;
  failDelete = false;

  async put(
    key: string,
    value:
      | ReadableStream<Uint8Array>
      | Uint8Array
      | ArrayBuffer
      | string
      | null,
  ): Promise<void> {
    if (this.failPut) throw new Error('R2 put failed');
    if (value === null) {
      this.objects.set(key, new Uint8Array(0));
      return;
    }
    if (typeof value === 'string') {
      this.objects.set(key, new TextEncoder().encode(value));
      return;
    }
    if (value instanceof Uint8Array) {
      this.objects.set(key, value);
      return;
    }
    if (value instanceof ArrayBuffer) {
      this.objects.set(key, new Uint8Array(value));
      return;
    }
    const reader = value.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      if (chunk) {
        chunks.push(chunk);
        total += chunk.byteLength;
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.objects.set(key, merged);
  }

  async get(
    key: string,
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null> {
    if (this.failGet) throw new Error('R2 get failed');
    const bytes = this.objects.get(key);
    if (!bytes) return null;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (bytes.byteLength > 0) controller.enqueue(bytes);
        controller.close();
      },
    });
    return { body, size: bytes.byteLength };
  }

  async delete(keys: string | string[]): Promise<void> {
    if (this.failDelete) throw new Error('R2 delete failed');
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      this.objects.delete(key);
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
let bucket: TestR2Bucket;

function developmentEnv(email: string): Env {
  return {
    APP_ENV: 'development',
    DEV_USER_EMAIL: email,
    DB: database,
    ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'],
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
  expect(await readJson<ErrorBody>(response)).toMatchObject({
    error: { code, message },
  });
}

async function createBoard(email: string, title: string): Promise<Board> {
  const response = await request(
    email,
    '/api/boards',
    jsonRequest('POST', { title }),
  );
  expect(response.status).toBe(201);
  return readJson<Board>(response);
}

async function createList(
  email: string,
  boardId: string,
  title: string,
): Promise<List> {
  const response = await request(
    email,
    `/api/boards/${boardId}/lists`,
    jsonRequest('POST', { title }),
  );
  expect(response.status).toBe(201);
  return readJson<List>(response);
}

async function createCard(
  email: string,
  listId: string,
  title: string,
  description?: string,
): Promise<Card> {
  const response = await request(
    email,
    `/api/lists/${listId}/cards`,
    jsonRequest('POST', description !== undefined ? { title, description } : { title }),
  );
  expect(response.status).toBe(201);
  return readJson<Card>(response);
}

async function addMember(
  ownerEmail: string,
  boardId: string,
  email: string,
  role: 'owner' | 'member' = 'member',
): Promise<{ id: string; email: string; role: 'owner' | 'member' }> {
  const response = await request(
    ownerEmail,
    `/api/boards/${boardId}/members`,
    jsonRequest('POST', { email, role }),
  );
  expect(response.status).toBe(201);
  return readJson<{ id: string; email: string; role: 'owner' | 'member' }>(
    response,
  );
}

async function uploadAttachment(
  email: string,
  cardId: string,
  filename: string,
  content: BlobPart,
  type: string,
): Promise<Response> {
  const form = new FormData();
  form.set('file', new File([content], filename, { type }));
  return request(email, `/api/cards/${cardId}/attachments`, {
    method: 'POST',
    body: form,
  });
}

describe('safeName', () => {
  it('strips directory paths, control characters, and outer dots/spaces', () => {
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('C:\\fakepath\\quarterly report.pdf')).toBe(
      'quarterly report.pdf',
    );
    expect(safeName('  ..hello\r\n"world"?.txt..  ')).toBe(
      'hello___world__.txt',
    );
  });

  it('falls back to attachment for empty or dot-only names and caps length at 160', () => {
    expect(safeName('')).toBe('attachment');
    expect(safeName('...')).toBe('attachment');
    expect(safeName('   ')).toBe('attachment');
    expect(safeName('a'.repeat(220))).toHaveLength(160);
  });
});

describe('Card search, card details, and attachments', () => {
  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
    bucket = new TestR2Bucket();
  });

  afterEach(() => {
    sqlite.close();
  });

  it.each(['lists', 'cards', 'comments'] as const)(
    'deduplicates concurrent and delayed %s retries without merging distinct submissions',
    async kind => {
      const owner = 'owner@example.invalid';
      const board = await createBoard(owner, 'Board');
      const list = await createList(owner, board.id, 'List');
      const card = await createCard(owner, list.id, 'Card');
      const path = {
        lists: `/api/boards/${board.id}/lists`,
        cards: `/api/lists/${list.id}/cards`,
        comments: `/api/cards/${card.id}/comments`,
      }[kind];
      const field = kind === 'comments' ? 'body' : 'title';
      const key = crypto.randomUUID();
      async function submit(requestId?: string, text = 'Repeat') {
        const response = await request(owner, path, jsonRequest('POST', {
          [field]: text, requestId,
        }));
        expect(response.status).toBe(201);
        return readJson<{ id: string }>(response);
      }
      const count = () => sqlite.prepare(`SELECT id FROM ${kind}`).all().length;
      const before = count();
      const [first, concurrent] = await Promise.all([submit(key), submit(key)]);
      expect(concurrent).toEqual(first);
      expect(await submit(key)).toEqual(first);
      expect(count()).toBe(before + 1);
      expect((await submit(key, 'Changed')).id).not.toBe(first.id);
      expect((await submit(crypto.randomUUID())).id).not.toBe(first.id);
      expect((await submit()).id).not.toBe((await submit()).id);
      expect(count()).toBe(before + 5);
      const exported = await request(owner, `/api/boards/${board.id}/export`);
      const text = await exported.text();
      expect(text).toContain(first.id);
      expect(text).not.toContain(key);
      const result = runExportVerifier(text);
      expect(result.status, result.stderr).toBe(0);
    },
  );

  describe('attachment deletion recovery', () => {
    const owner = 'owner@example.invalid';
    const remove = (path: string) => request(owner, path, { method: 'DELETE' });
    const archive = (path: string) =>
      request(owner, path, jsonRequest('PATCH', { archived: true }));

    async function fixture() {
      const board = await createBoard(owner, 'Files');
      const list = await createList(owner, board.id, 'Assets');
      const card = await createCard(owner, list.id, 'Target');
      return { board, list, card };
    }

    async function upload(cardId: string) {
      const response = await uploadAttachment(owner, cardId, 'a.txt', 'a', 'text/plain');
      expect(response.status).toBe(201);
      const { id } = await readJson<Attachment>(response);
      return { id, key: `cards/${cardId}/${id}` };
    }

    function checkStorage(live: string[], pending: string[], objects: string[]) {
      const keys = (table: 'attachments' | 'pending_file_deletes') =>
        sqlite.prepare(`SELECT object_key FROM ${table}`).all().map(row => row.object_key).sort();
      expect(keys('attachments')).toEqual([...live].sort());
      expect(keys('pending_file_deletes')).toEqual([...pending].sort());
      expect([...bucket.objects.keys()].sort()).toEqual([...objects].sort());
    }

    it('retains archived files and drains a multi-batch card cascade without touching siblings', async () => {
      const { board, list, card } = await fixture();
      const sibling = await createCard(owner, list.id, 'Keep');
      const keep = await upload(sibling.id);
      const keys: string[] = [];
      for (let i = 0; i < 81; i++) keys.push((await upload(card.id)).key);
      const path = `/api/cards/${card.id}`;
      const boardPath = `/api/boards/${board.id}`;
      expect((await archive(path)).status).toBe(204);
      expect((await archive(boardPath)).status).toBe(204);
      expect((await remove(path)).status).toBe(404);
      const all = [...keys, keep.key];
      checkStorage(all, [], all);
      const restored = await request(owner, boardPath + '/restore', { method: 'POST' });
      expect(restored.status).toBe(200);
      const deletion = vi.spyOn(bucket, 'delete');
      expect((await remove(path)).status).toBe(204);
      expect(deletion.mock.calls.map(([batch]) => batch.length)).toEqual([80, 1]);
      checkStorage([keep.key], [], [keep.key]);
    });

    it('rolls back the card cascade if D1 cannot enqueue a key', async () => {
      const { card } = await fixture();
      const { key } = await upload(card.id);
      sqlite.exec(`CREATE TRIGGER reject_queue BEFORE INSERT ON pending_file_deletes
        BEGIN SELECT RAISE(ABORT, 'queue unavailable'); END`);
      expect((await remove(`/api/cards/${card.id}`)).status).toBe(500);
      expect(sqlite.prepare('SELECT id FROM cards WHERE id=?').get(card.id)).toBeDefined();
      checkStorage([key], [], [key]);
    });

    it.each(['R2 delete', 'D1 acknowledgement'])('replays a failed %s on a later upload', async failure => {
      const { card } = await fixture();
      const { id, key } = await upload(card.id);
      const deletion = vi.spyOn(bucket, 'delete');
      bucket.failDelete = failure === 'R2 delete';
      if (!bucket.failDelete) {
        sqlite.exec(`CREATE TRIGGER reject_ack BEFORE DELETE ON pending_file_deletes
          BEGIN SELECT RAISE(ABORT, 'ack unavailable'); END`);
      }
      const path = `/api/attachments/${id}`;
      expect((await remove(path)).status).toBe(204);
      checkStorage([], [key], bucket.failDelete ? [key] : []);
      bucket.failDelete = false;
      sqlite.exec('DROP TRIGGER IF EXISTS reject_ack');
      expect((await remove(path)).status).toBe(404);
      expect(deletion).toHaveBeenCalledTimes(1);
      const next = await upload(card.id);
      expect(deletion).toHaveBeenNthCalledWith(2, [key]);
      checkStorage([next.key], [], [next.key]);
    });
  });

  describe('attachment lifecycle and download authorization', () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const outsider = 'outsider@example.invalid';
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    function checkStorage(live: string[], pending: string[], objects: string[]) {
      const keys = (table: 'attachments' | 'pending_file_deletes') =>
        sqlite
          .prepare(`SELECT object_key FROM ${table}`)
          .all()
          .map((row) => row.object_key)
          .sort();
      expect(keys('attachments')).toEqual([...live].sort());
      expect(keys('pending_file_deletes')).toEqual([...pending].sort());
      expect([...bucket.objects.keys()].sort()).toEqual([...objects].sort());
      expect(
        sqlite
          .prepare(
            'SELECT count(*) AS orphans FROM attachments WHERE card_id NOT IN (SELECT id FROM cards)',
          )
          .get(),
      ).toEqual({ orphans: 0 });
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    }

    it('cascades attachment rows and drains R2 objects on active card, archived card, list, and board deletion without orphans', async () => {
      const board = await createBoard(owner, 'Lifecycle');
      const peer = await addMember(owner, board.id, member);
      const list = await createList(owner, board.id, 'Primary');
      const card = await createCard(owner, list.id, 'Active card');
      const sibling = await createCard(owner, list.id, 'Sibling card');

      const cover = await readJson<Attachment>(
        await uploadAttachment(owner, card.id, 'cover.png', pngBytes, 'image/png'),
      );
      const memberFile = await readJson<Attachment>(
        await uploadAttachment(member, card.id, 'spec.txt', 'spec bytes', 'text/plain'),
      );
      const siblingFile = await readJson<Attachment>(
        await uploadAttachment(owner, sibling.id, 'keep.txt', 'keep bytes', 'text/plain'),
      );
      expect(
        (
          await request(
            owner,
            `/api/cards/${card.id}`,
            jsonRequest('PATCH', { coverAttachmentId: cover.id }),
          )
        ).status,
      ).toBe(200);
      // Remove the member who uploaded memberFile before deleting the card.
      expect(
        (
          await request(owner, `/api/boards/${board.id}/members/${peer.id}`, {
            method: 'DELETE',
          })
        ).status,
      ).toBe(204);

      const keepKey = `cards/${sibling.id}/${siblingFile.id}`;
      expect(
        (await request(owner, `/api/cards/${card.id}`, { method: 'DELETE' }))
          .status,
      ).toBe(204);
      checkStorage([keepKey], [], [keepKey]);
      expect(
        (await request(owner, `/api/attachments/${cover.id}/download`)).status,
      ).toBe(404);
      expect(
        (await request(owner, `/api/attachments/${memberFile.id}/download`))
          .status,
      ).toBe(404);

      // Archived card on an active list retains its file until permanently deleted.
      const archivedCard = await createCard(owner, list.id, 'Archived card');
      const archivedFile = await readJson<Attachment>(
        await uploadAttachment(
          owner,
          archivedCard.id,
          'archived.txt',
          'archived bytes',
          'text/plain',
        ),
      );
      const archivedKey = `cards/${archivedCard.id}/${archivedFile.id}`;
      expect(
        (
          await request(
            owner,
            `/api/cards/${archivedCard.id}`,
            jsonRequest('PATCH', { archived: true }),
          )
        ).status,
      ).toBe(204);
      expect(
        (await request(owner, `/api/attachments/${archivedFile.id}/download`))
          .status,
      ).toBe(404);
      checkStorage([keepKey, archivedKey], [], [keepKey, archivedKey]);
      expect(
        (
          await request(owner, `/api/cards/${archivedCard.id}`, {
            method: 'DELETE',
          })
        ).status,
      ).toBe(204);
      checkStorage([keepKey], [], [keepKey]);

      // Lists and boards have no HTTP DELETE routes (archive-only API).
      const secondList = await createList(owner, board.id, 'Second list');
      expect(
        (await request(owner, `/api/lists/${secondList.id}`, { method: 'DELETE' }))
          .status,
      ).toBe(404);
      expect(
        (await request(owner, `/api/boards/${board.id}`, { method: 'DELETE' }))
          .status,
      ).toBe(404);

      // Storage-level list cascade deletes active & archived card attachments and queues R2 cleanup.
      const listActive = await createCard(owner, secondList.id, 'List active');
      const listArchived = await createCard(owner, secondList.id, 'List archived');
      const listActiveCover = await readJson<Attachment>(
        await uploadAttachment(
          owner,
          listActive.id,
          'list-cover.png',
          pngBytes,
          'image/png',
        ),
      );
      const listArchivedFile = await readJson<Attachment>(
        await uploadAttachment(
          owner,
          listArchived.id,
          'list-old.txt',
          'old',
          'text/plain',
        ),
      );
      expect(
        (
          await request(
            owner,
            `/api/cards/${listActive.id}`,
            jsonRequest('PATCH', { coverAttachmentId: listActiveCover.id }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await request(
            owner,
            `/api/cards/${listArchived.id}`,
            jsonRequest('PATCH', { archived: true }),
          )
        ).status,
      ).toBe(204);

      const listKey1 = `cards/${listActive.id}/${listActiveCover.id}`;
      const listKey2 = `cards/${listArchived.id}/${listArchivedFile.id}`;
      sqlite.prepare('DELETE FROM lists WHERE id = ?').run(secondList.id);
      checkStorage(
        [keepKey],
        [listKey1, listKey2],
        [keepKey, listKey1, listKey2],
      );

      // A subsequent attachment write drains pending_file_deletes and removes cascaded R2 objects.
      const survivorBoard = await createBoard(owner, 'Survivor');
      const survivorList = await createList(owner, survivorBoard.id, 'Keep');
      const survivorCard = await createCard(owner, survivorList.id, 'Keep card');
      const survivorFile = await readJson<Attachment>(
        await uploadAttachment(
          owner,
          survivorCard.id,
          'survivor.txt',
          'safe',
          'text/plain',
        ),
      );
      const survivorKey = `cards/${survivorCard.id}/${survivorFile.id}`;
      checkStorage([keepKey, survivorKey], [], [keepKey, survivorKey]);

      // Storage-level board cascade deletes attachments across active & archived lists/cards
      // (including cover images and former-member uploads) without touching another board.
      const archivedList = await createList(owner, board.id, 'Archived list');
      const archivedListCard = await createCard(
        owner,
        archivedList.id,
        'Nested archived',
      );
      const rejoined = await addMember(owner, board.id, member);
      const nestedCover = await readJson<Attachment>(
        await uploadAttachment(
          member,
          archivedListCard.id,
          'nested.png',
          pngBytes,
          'image/png',
        ),
      );
      expect(
        (
          await request(
            owner,
            `/api/cards/${archivedListCard.id}`,
            jsonRequest('PATCH', { coverAttachmentId: nestedCover.id }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await request(owner, `/api/boards/${board.id}/members/${rejoined.id}`, {
            method: 'DELETE',
          })
        ).status,
      ).toBe(204);
      expect(
        (
          await request(
            owner,
            `/api/lists/${archivedList.id}`,
            jsonRequest('PATCH', { archived: true }),
          )
        ).status,
      ).toBe(204);

      const nestedKey = `cards/${archivedListCard.id}/${nestedCover.id}`;
      sqlite.prepare('DELETE FROM boards WHERE id = ?').run(board.id);
      checkStorage(
        [survivorKey],
        [keepKey, nestedKey],
        [survivorKey, keepKey, nestedKey],
      );

      // Next file operation drains the queued board-cascade keys from R2.
      const afterDrain = await readJson<Attachment>(
        await uploadAttachment(
          owner,
          survivorCard.id,
          'drain.txt',
          'ok',
          'text/plain',
        ),
      );
      const afterDrainKey = `cards/${survivorCard.id}/${afterDrain.id}`;
      checkStorage(
        [survivorKey, afterDrainKey],
        [],
        [survivorKey, afterDrainKey],
      );
    });

    it('rejects unauthenticated, outsider, and enumerated download/preview requests uniformly without touching R2', async () => {
      const board = await createBoard(owner, 'Private');
      await createBoard(outsider, 'Unrelated');
      const list = await createList(owner, board.id, 'Docs');
      const card = await createCard(owner, list.id, 'Secrets');
      const archivedCard = await createCard(owner, list.id, 'Archived');

      const txt = await readJson<Attachment>(
        await uploadAttachment(owner, card.id, 'secret.txt', 'top secret', 'text/plain'),
      );
      const img = await readJson<Attachment>(
        await uploadAttachment(owner, card.id, 'diagram.png', pngBytes, 'image/png'),
      );
      const archivedFile = await readJson<Attachment>(
        await uploadAttachment(owner, archivedCard.id, 'old.txt', 'old', 'text/plain'),
      );
      expect(
        (
          await request(
            owner,
            `/api/cards/${archivedCard.id}`,
            jsonRequest('PATCH', { archived: true }),
          )
        ).status,
      ).toBe(204);

      // IDs are opaque UUID v4 values and responses never expose R2 object keys.
      const uuidV4 =
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(txt.id).toMatch(uuidV4);
      expect(img.id).toMatch(uuidV4);
      expect('objectKey' in txt).toBe(false);

      const getSpy = vi.spyOn(bucket, 'get');
      const prodEnv: Env = {
        APP_ENV: 'production',
        DB: database,
        ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'],
      };

      // Unauthenticated requests fail closed with 401 before touching D1 attachments or R2.
      for (const path of [
        `/api/attachments/${txt.id}/download`,
        `/api/attachments/${img.id}/preview`,
        `/api/attachments/${crypto.randomUUID()}/download`,
      ]) {
        const res = await app.request(`http://localhost${path}`, {}, prodEnv);
        expect(res.status, path).toBe(401);
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(await readJson<ErrorBody>(res)).toEqual({
          error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
        });
      }
      expect(getSpy).not.toHaveBeenCalled();

      // Authenticated outsider sees identical 404 responses and identical query counts
      // across real IDs, archived IDs, random UUIDs, and traversal strings.
      const prepareSpy = vi.spyOn(sqlite, 'prepare');
      const probes = [
        txt.id,
        img.id,
        archivedFile.id,
        crypto.randomUUID(),
        '..%2F..%2Fetc%2Fpasswd',
      ];
      const queryCounts: number[] = [];
      try {
        for (const probe of probes) {
          for (const action of ['download', 'preview'] as const) {
            prepareSpy.mockClear();
            const res = await request(
              outsider,
              `/api/attachments/${probe}/${action}`,
            );
            queryCounts.push(prepareSpy.mock.calls.length);
            expect(res.status, `${probe}/${action}`).toBe(404);
            expect(res.headers.get('cache-control')).toBe('private, no-store');
            expect(await readJson<ErrorBody>(res)).toEqual({
              error: { code: 'NOT_FOUND', message: 'Not found.' },
            });
          }
        }
      } finally {
        prepareSpy.mockRestore();
      }
      expect(new Set(queryCounts).size).toBe(1);
      expect(getSpy).not.toHaveBeenCalled();
    });

    it('revokes download, preview, upload, and delete access immediately when a member is removed or leaves', async () => {
      const board = await createBoard(owner, 'Shared');
      const peer = await addMember(owner, board.id, member);
      const list = await createList(owner, board.id, 'Files');
      const card = await createCard(owner, list.id, 'Brief');

      const ownerFile = await readJson<Attachment>(
        await uploadAttachment(owner, card.id, 'owner.txt', 'owner data', 'text/plain'),
      );
      const memberImg = await readJson<Attachment>(
        await uploadAttachment(member, card.id, 'member.png', pngBytes, 'image/png'),
      );

      // Member has access while on the board.
      expect(
        await (
          await request(member, `/api/attachments/${ownerFile.id}/download`)
        ).text(),
      ).toBe('owner data');
      expect(
        (await request(member, `/api/attachments/${memberImg.id}/preview`))
          .status,
      ).toBe(200);

      // Owner removes member: access to both owner's and member's own files ends immediately.
      expect(
        (
          await request(owner, `/api/boards/${board.id}/members/${peer.id}`, {
            method: 'DELETE',
          })
        ).status,
      ).toBe(204);

      const getSpy = vi.spyOn(bucket, 'get');
      for (const path of [
        `/api/attachments/${ownerFile.id}/download`,
        `/api/attachments/${memberImg.id}/download`,
        `/api/attachments/${memberImg.id}/preview`,
      ]) {
        const res = await request(member, path);
        expect(res.status, path).toBe(404);
      }
      expect(
        (
          await request(member, `/api/attachments/${memberImg.id}`, {
            method: 'DELETE',
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await uploadAttachment(
            member,
            card.id,
            'after-removal.txt',
            'nope',
            'text/plain',
          )
        ).status,
      ).toBe(404);
      expect(getSpy).not.toHaveBeenCalled();
      getSpy.mockRestore();

      // Owner retains access and former member authorship remains intact.
      expect(
        new Uint8Array(
          await (
            await request(owner, `/api/attachments/${memberImg.id}/preview`)
          ).arrayBuffer(),
        ),
      ).toEqual(pngBytes);
      const detail = await readJson<CardDetail>(
        await request(owner, `/api/cards/${card.id}`),
      );
      expect(
        detail.attachments.find((a) => a.id === memberImg.id)?.userId,
      ).toBe(peer.id);

      // Rejoining restores access; leaving the board revokes access again immediately.
      await addMember(owner, board.id, member);
      expect(
        (await request(member, `/api/attachments/${ownerFile.id}/download`))
          .status,
      ).toBe(200);
      expect(
        (
          await request(member, `/api/boards/${board.id}/members/${peer.id}`, {
            method: 'DELETE',
          })
        ).status,
      ).toBe(204);
      expect(
        (await request(member, `/api/attachments/${ownerFile.id}/download`))
          .status,
      ).toBe(404);
      expect(
        (await request(member, `/api/attachments/${memberImg.id}/preview`))
          .status,
      ).toBe(404);
    });

    it.each([
      'deleted card',
      'archived card',
      'archived list',
      'archived board',
      'removed member',
    ] as const)(
      'rolls back R2 objects and returns 404 when %s happens mid-upload',
      async (cause) => {
        const board = await createBoard(owner, 'Race');
        const peer = await addMember(owner, board.id, member);
        const list = await createList(owner, board.id, 'Uploads');
        const card = await createCard(owner, list.id, 'Target');

        const originalPut = bucket.put.bind(bucket);
        let raced = false;
        const putSpy = vi
          .spyOn(bucket, 'put')
          .mockImplementation(async (key, value) => {
            await originalPut(key, value);
            if (!raced) {
              raced = true;
              if (cause === 'deleted card') {
                sqlite.prepare('DELETE FROM cards WHERE id = ?').run(card.id);
              } else if (cause === 'archived card') {
                sqlite
                  .prepare(
                    "UPDATE cards SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
                  )
                  .run(card.id);
              } else if (cause === 'archived list') {
                sqlite
                  .prepare(
                    "UPDATE lists SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
                  )
                  .run(list.id);
              } else if (cause === 'archived board') {
                sqlite
                  .prepare(
                    "UPDATE boards SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
                  )
                  .run(board.id);
              } else {
                sqlite
                  .prepare(
                    'DELETE FROM board_members WHERE board_id = ? AND user_id = ?',
                  )
                  .run(board.id, peer.id);
              }
            }
          });
        try {
          const response = await uploadAttachment(
            member,
            card.id,
            'race.txt',
            'in-flight bytes',
            'text/plain',
          );
          expect(raced).toBe(true);
          await expectError(response, 404, 'NOT_FOUND', 'Not found.');
          checkStorage([], [], []);
        } finally {
          putSpy.mockRestore();
        }
      },
    );

    it('queues R2 cleanup in pending_file_deletes when rollback delete fails after mid-upload card deletion', async () => {
      const board = await createBoard(owner, 'Race rollback');
      const list = await createList(owner, board.id, 'Uploads');
      const card = await createCard(owner, list.id, 'Doomed');
      const survivor = await createCard(owner, list.id, 'Survivor');

      const originalPut = bucket.put.bind(bucket);
      let uploadedKey = '';
      const putSpy = vi
        .spyOn(bucket, 'put')
        .mockImplementation(async (key, value) => {
          uploadedKey = key;
          await originalPut(key, value);
          sqlite.prepare('DELETE FROM cards WHERE id = ?').run(card.id);
          bucket.failDelete = true;
        });
      try {
        const res = await uploadAttachment(
          owner,
          card.id,
          'lost.txt',
          'bytes',
          'text/plain',
        );
        await expectError(res, 404, 'NOT_FOUND', 'Not found.');
        expect(uploadedKey).toMatch(new RegExp(`^cards/${card.id}/`));
        checkStorage([], [uploadedKey], [uploadedKey]);
      } finally {
        putSpy.mockRestore();
        bucket.failDelete = false;
      }

      // Next upload drains the queued rollback key so no R2 orphan remains.
      const next = await readJson<Attachment>(
        await uploadAttachment(owner, survivor.id, 'ok.txt', 'ok', 'text/plain'),
      );
      const nextKey = `cards/${survivor.id}/${next.id}`;
      checkStorage([nextKey], [], [nextKey]);
    });

    it.each([
      'archived card',
      'archived list',
      'archived board',
      'removed member',
      'demoted owner',
      'already deleted',
    ] as const)(
      'guards DELETE /api/attachments/:id against concurrent %s',
      async (cause) => {
        const board = await createBoard(owner, 'Delete race');
        const peer = await addMember(owner, board.id, member);
        const coOwner = await addMember(
          owner,
          board.id,
          'co@example.invalid',
          'owner',
        );
        const list = await createList(owner, board.id, 'Files');
        const card = await createCard(owner, list.id, 'Target');
        const cover = await readJson<Attachment>(
          await uploadAttachment(
            member,
            card.id,
            'cover.png',
            pngBytes,
            'image/png',
          ),
        );
        expect(
          (
            await request(
              owner,
              `/api/cards/${card.id}`,
              jsonRequest('PATCH', { coverAttachmentId: cover.id }),
            )
          ).status,
        ).toBe(200);
        const key = `cards/${card.id}/${cover.id}`;
        const actor = cause === 'demoted owner' ? coOwner.email : member;

        const originalBatch = database.batch.bind(database);
        let raced = false;
        const batchSpy = vi
          .spyOn(database, 'batch')
          .mockImplementation(async (statements) => {
            if (!raced) {
              raced = true;
              if (cause === 'archived card') {
                sqlite
                  .prepare(
                    "UPDATE cards SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
                  )
                  .run(card.id);
              } else if (cause === 'archived list') {
                sqlite
                  .prepare(
                    "UPDATE lists SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
                  )
                  .run(list.id);
              } else if (cause === 'archived board') {
                sqlite
                  .prepare(
                    "UPDATE boards SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
                  )
                  .run(board.id);
              } else if (cause === 'removed member') {
                sqlite
                  .prepare(
                    'DELETE FROM board_members WHERE board_id = ? AND user_id = ?',
                  )
                  .run(board.id, peer.id);
              } else if (cause === 'demoted owner') {
                sqlite
                  .prepare(
                    "UPDATE board_members SET role = 'member' WHERE board_id = ? AND user_id = ?",
                  )
                  .run(board.id, coOwner.id);
              } else {
                sqlite
                  .prepare('DELETE FROM attachments WHERE id = ?')
                  .run(cover.id);
              }
            }
            return originalBatch(statements);
          });
        try {
          const response = await request(actor, `/api/attachments/${cover.id}`, {
            method: 'DELETE',
          });
          expect(raced).toBe(true);
          if (cause === 'demoted owner') {
            await expectError(
              response,
              403,
              'FORBIDDEN',
              'Only the uploader or a board owner can delete this attachment.',
            );
          } else {
            await expectError(response, 404, 'NOT_FOUND', 'Not found.');
          }
          if (cause === 'already deleted') {
            checkStorage([], [key], [key]);
          } else {
            checkStorage([key], [], [key]);
            expect(
              sqlite
                .prepare('SELECT cover_attachment_id FROM cards WHERE id = ?')
                .get(card.id),
            ).toEqual({ cover_attachment_id: cover.id });
          }
        } finally {
          batchSpy.mockRestore();
        }
      },
    );
  });

  describe('card comments', () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';

    async function discussion() {
      const board = await createBoard(owner, 'Discussion');
      const list = await createList(owner, board.id, 'Ideas');
      const card = await createCard(owner, list.id, 'Draft');
      const path = `/api/cards/${card.id}`;
      const post = (body: string, email = owner) =>
        request(email, path + '/comments', jsonRequest('POST', { body }));
      return { board, list, card, path, post };
    }

    it('validates both writes and keeps edited comments in creation order', async () => {
      const { path, post } = await discussion();
      const createdAt = '2026-01-01T00:00:00.000Z';
      const updatedAt = '2026-01-03T00:00:00.000Z';
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date(createdAt));
        const first = await readJson<Comment>(await post('  First  '));
        expect(first).toMatchObject({ body: 'First', createdAt, updatedAt: null });
        const edit = (body: string) =>
          request(owner, `/api/comments/${first.id}`, jsonRequest('PATCH', { body }));
        for (const body of ['', '   ', 'x'.repeat(5001)]) {
          expect((await post(body)).status).toBe(400);
          expect((await edit(body)).status).toBe(400);
        }
        vi.setSystemTime(new Date('2026-01-02T00:00:00Z'));
        const second = await post('x'.repeat(5000));
        expect(second.status).toBe(201);
        vi.setSystemTime(new Date(updatedAt));
        const edited = await readJson<Comment>(await edit('  Edited  '));
        expect(edited).toMatchObject({ id: first.id, body: 'Edited', createdAt, updatedAt });
        const detail = await readJson<CardDetail>(await request(owner, path));
        expect(detail.comments).toEqual([await readJson<Comment>(second), edited]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('enforces author-only edit and delete across owner, co-owner, member, and outsider roles', async () => {
      const coOwner = 'co-owner@example.invalid';
      const otherMember = 'other-member@example.invalid';
      const outsider = 'outsider@example.invalid';
      const { board, path, post } = await discussion();
      await addMember(owner, board.id, coOwner, 'owner');
      await addMember(owner, board.id, member, 'member');
      await addMember(owner, board.id, otherMember, 'member');
      // Outsider owns an unrelated board to ensure membership checks stay board-scoped.
      await createBoard(outsider, 'Unrelated');

      const ownerComment = await readJson<Comment>(await post('Owner note', owner));
      const memberComment = await readJson<Comment>(await post('Member note', member));

      // Non-authors on the board (including owners/co-owners and other members) get 403.
      for (const [actor, target, originalBody] of [
        [owner, memberComment, 'Member note'],
        [coOwner, ownerComment, 'Owner note'],
        [coOwner, memberComment, 'Member note'],
        [member, ownerComment, 'Owner note'],
        [otherMember, ownerComment, 'Owner note'],
        [otherMember, memberComment, 'Member note'],
      ] as const) {
        const url = `/api/comments/${target.id}`;
        await expectError(
          await request(actor, url, jsonRequest('PATCH', { body: 'Tampered' })),
          403,
          'FORBIDDEN',
          'Only the author can edit this comment.',
        );
        await expectError(
          await request(actor, url, { method: 'DELETE' }),
          403,
          'FORBIDDEN',
          'Only the author can delete this comment.',
        );
        expect(
          sqlite.prepare('SELECT body, updated_at FROM comments WHERE id = ?').get(target.id),
        ).toEqual({ body: originalBody, updated_at: null });
      }

      // Outsiders cannot post, edit, or delete comments and receive 404.
      expect((await post('Outsider note', outsider)).status).toBe(404);
      for (const target of [ownerComment, memberComment]) {
        const url = `/api/comments/${target.id}`;
        expect((await request(outsider, url, jsonRequest('PATCH', { body: 'Nope' }))).status).toBe(404);
        expect((await request(outsider, url, { method: 'DELETE' })).status).toBe(404);
      }

      // Nonexistent comment IDs return 404 for both PATCH and DELETE.
      expect(
        (await request(owner, '/api/comments/missing-comment', jsonRequest('PATCH', { body: 'Edit' }))).status,
      ).toBe(404);
      expect((await request(owner, '/api/comments/missing-comment', { method: 'DELETE' })).status).toBe(404);

      // Both regular member and owner authors can edit and delete their own comments.
      const editedMember = await readJson<Comment>(
        await request(member, `/api/comments/${memberComment.id}`, jsonRequest('PATCH', { body: '  Member revised  ' })),
      );
      expect(editedMember).toMatchObject({
        id: memberComment.id,
        body: 'Member revised',
        createdAt: memberComment.createdAt,
        email: member,
      });
      expect(editedMember.updatedAt).toBeTruthy();

      expect((await request(member, `/api/comments/${memberComment.id}`, { method: 'DELETE' })).status).toBe(204);
      expect((await request(owner, `/api/comments/${ownerComment.id}`, { method: 'DELETE' })).status).toBe(204);

      const detail = await readJson<CardDetail>(await request(owner, path));
      expect(detail.comments).toEqual([]);
      expect(sqlite.prepare('SELECT id FROM comments').all()).toEqual([]);
    });

    it.each([
      'removed member',
      'archived card',
      'archived list',
      'archived board',
      'deleted card',
      'deleted board',
    ])(
      'hides the discussion even from its author after a change in access (%s)',
      async (scenario) => {
        const { board, list, path, post } = await discussion();
        const author = await addMember(owner, board.id, member);
        const { id } = await readJson<Comment>(await post('Note', member));
        if (scenario === 'removed member') {
          const url = `/api/boards/${board.id}/members/${author.id}`;
          expect((await request(owner, url, { method: 'DELETE' })).status).toBe(204);
        } else if (scenario === 'archived card') {
          expect((await request(owner, path, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
        } else if (scenario === 'archived list') {
          expect((await request(owner, `/api/lists/${list.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
        } else if (scenario === 'archived board') {
          expect((await request(owner, `/api/boards/${board.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
        } else if (scenario === 'deleted card') {
          expect((await request(owner, path, { method: 'DELETE' })).status).toBe(204);
        } else {
          // Boards have no permanent delete route. Exercise the storage cascade.
          sqlite.prepare('DELETE FROM boards WHERE id = ?').run(board.id);
        }

        expect((await request(member, path)).status).toBe(404);
        expect((await post('Another', member)).status).toBe(404);
        const url = `/api/comments/${id}`;
        expect((await request(member, url, jsonRequest('PATCH', { body: 'Edit' }))).status).toBe(404);
        expect((await request(member, url, { method: 'DELETE' })).status).toBe(404);
        const row = sqlite.prepare('SELECT body FROM comments WHERE id = ?').get(id);
        expect(row).toEqual(scenario.startsWith('deleted') ? undefined : { body: 'Note' });
      },
    );

    it('restores author edit/delete access when a removed member rejoins the board', async () => {
      const { board, path, post } = await discussion();
      const author = await addMember(owner, board.id, member);
      const comment = await readJson<Comment>(await post('Preserved note', member));

      expect((await request(owner, `/api/boards/${board.id}/members/${author.id}`, { method: 'DELETE' })).status).toBe(204);
      expect((await request(member, `/api/comments/${comment.id}`, jsonRequest('PATCH', { body: 'While away' }))).status).toBe(404);

      const detailWhileRemoved = await readJson<CardDetail>(await request(owner, path));
      expect(detailWhileRemoved.comments).toMatchObject([{ id: comment.id, email: member, body: 'Preserved note' }]);

      await addMember(owner, board.id, member);
      const edited = await readJson<Comment>(
        await request(member, `/api/comments/${comment.id}`, jsonRequest('PATCH', { body: 'Updated after return' })),
      );
      expect(edited).toMatchObject({ id: comment.id, body: 'Updated after return', email: member });
      expect(edited.updatedAt).toBeTruthy();

      // Board owner still cannot delete the rejoined member's comment.
      await expectError(
        await request(owner, `/api/comments/${comment.id}`, { method: 'DELETE' }),
        403,
        'FORBIDDEN',
        'Only the author can delete this comment.',
      );
      expect((await request(member, `/api/comments/${comment.id}`, { method: 'DELETE' })).status).toBe(204);
    });

    it('keeps deterministic comment order across repeated edits, tied timestamps, card moves, and badge counts', async () => {
      const { board, list, card, path, post } = await discussion();
      const secondList = await createList(owner, board.id, 'In Progress');
      const thirdList = await createList(owner, board.id, 'Done');
      const badgeCount = async () => {
        const detail = await readJson<BoardDetail>(await request(owner, `/api/boards/${board.id}`));
        const found = detail.lists.flatMap((l) => l.cards).find((c) => c.id === card.id);
        return found?.badges?.comments;
      };

      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-02-01T10:00:00.000Z'));
        const oldest = await readJson<Comment>(await post('Oldest'));

        // Three comments sharing the exact same millisecond sort deterministically by id DESC.
        vi.setSystemTime(new Date('2026-02-01T11:00:00.000Z'));
        const tied = [
          await readJson<Comment>(await post('Tied A')),
          await readJson<Comment>(await post('Tied B')),
          await readJson<Comment>(await post('Tied C')),
        ];
        const sortedTiedIds = [...tied].sort((a, b) => b.id.localeCompare(a.id)).map((c) => c.id);

        vi.setSystemTime(new Date('2026-02-01T12:00:00.000Z'));
        const newest = await readJson<Comment>(await post('Newest'));

        const expectedOrder = [newest.id, ...sortedTiedIds, oldest.id];
        for (let i = 0; i < 3; i++) {
          const detail = await readJson<CardDetail>(await request(owner, path));
          expect(detail.comments.map((c) => c.id)).toEqual(expectedOrder);
        }
        expect(await badgeCount()).toBe(5);

        // Editing the oldest comment and a tied comment repeatedly must never shift their order.
        const middleTiedId = sortedTiedIds[1];
        vi.setSystemTime(new Date('2026-02-02T09:00:00.000Z'));
        const editedOldest = await readJson<Comment>(
          await request(owner, `/api/comments/${oldest.id}`, jsonRequest('PATCH', { body: 'Oldest v2' })),
        );
        expect(editedOldest.createdAt).toBe(oldest.createdAt);
        expect(editedOldest.updatedAt).toBe('2026-02-02T09:00:00.000Z');

        vi.setSystemTime(new Date('2026-02-02T10:00:00.000Z'));
        const tiedEdit1 = await readJson<Comment>(
          await request(owner, `/api/comments/${middleTiedId}`, jsonRequest('PATCH', { body: 'Tied v2' })),
        );
        vi.setSystemTime(new Date('2026-02-02T11:00:00.000Z'));
        const tiedEdit2 = await readJson<Comment>(
          await request(owner, `/api/comments/${middleTiedId}`, jsonRequest('PATCH', { body: 'Tied v3' })),
        );
        expect(tiedEdit2.createdAt).toBe(tiedEdit1.createdAt);
        expect(tiedEdit2.updatedAt).toBe('2026-02-02T11:00:00.000Z');

        const afterEdits = await readJson<CardDetail>(await request(owner, path));
        expect(afterEdits.comments.map((c) => c.id)).toEqual(expectedOrder);
        expect(await badgeCount()).toBe(5);

        // Deleting one tied comment leaves the remaining comments in identical relative order.
        expect((await request(owner, `/api/comments/${middleTiedId}`, { method: 'DELETE' })).status).toBe(204);
        const remainingOrder = expectedOrder.filter((id) => id !== middleTiedId);
        expect((await readJson<CardDetail>(await request(owner, path))).comments.map((c) => c.id)).toEqual(
          remainingOrder,
        );
        expect(await badgeCount()).toBe(4);

        // Moving the card (single move and bulk list move) preserves comments and their order.
        expect(
          (
            await request(
              owner,
              `${path}/move`,
              jsonRequest('PATCH', { listId: secondList.id, previousCardId: null, nextCardId: null }),
            )
          ).status,
        ).toBe(200);
        expect((await readJson<CardDetail>(await request(owner, path))).comments.map((c) => c.id)).toEqual(
          remainingOrder,
        );

        expect(
          (
            await request(
              owner,
              `/api/lists/${secondList.id}/move-cards`,
              jsonRequest('POST', { targetListId: thirdList.id }),
            )
          ).status,
        ).toBe(204);
        expect((await readJson<CardDetail>(await request(owner, path))).comments.map((c) => c.id)).toEqual(
          remainingOrder,
        );
        expect(list.id).not.toBe(thirdList.id);
      } finally {
        vi.useRealTimers();
      }
    });

    it('paginates mixed distinct and tied comment timestamps without duplicates or gaps', async () => {
      const { card, path } = await discussion();
      const ownerRow = sqlite.prepare('SELECT id FROM users WHERE email = ?').get(owner) as { id: string };
      const insert = sqlite.prepare(
        'INSERT INTO comments (id, card_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)',
      );
      const seeded: Array<{ id: string; createdAt: string }> = [];
      for (let i = 0; i < 125; i++) {
        // Groups of 5 share identical timestamps across 25 distinct buckets.
        const bucket = Math.floor(i / 5);
        const createdAt = `2026-03-01T00:${String(bucket).padStart(2, '0')}:00.000Z`;
        const id = `c-${String((i * 37) % 125).padStart(3, '0')}-${String(i).padStart(3, '0')}`;
        insert.run(id, card.id, ownerRow.id, `Body ${i}`, createdAt);
        seeded.push({ id, createdAt });
      }
      const expected = seeded
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .map((c) => c.id);

      const page1Res = await request(owner, `${path}?offset=0`);
      expect(page1Res.status).toBe(200);
      expect(page1Res.headers.get('X-Next-Offset')).toBe('100');
      const page1 = await readJson<CardDetail>(page1Res);

      const page2Res = await request(owner, `${path}?offset=100`);
      expect(page2Res.status).toBe(200);
      expect(page2Res.headers.get('X-Next-Offset')).toBeNull();
      const page2 = await readJson<CardDetail>(page2Res);

      const combined = [...page1.comments, ...page2.comments].map((c) => c.id);
      expect(combined).toEqual(expected);
      expect(new Set(combined).size).toBe(125);
    });

    it('cascades comments cleanly on active card, archived card, list, and board deletion without orphans', async () => {
      const { board, list, card, path, post } = await discussion();
      const author = await addMember(owner, board.id, member);

      // Active card with comments by both owner and a subsequently removed member.
      const c1 = await readJson<Comment>(await post('Owner comment', owner));
      const c2 = await readJson<Comment>(await post('Former member comment', member));
      expect((await request(owner, `/api/boards/${board.id}/members/${author.id}`, { method: 'DELETE' })).status).toBe(204);

      // Copy card before delete: copy must not inherit comments or share references.
      const copyRes = await request(owner, `${path}/copy`, jsonRequest('POST', {}));
      expect(copyRes.status).toBe(201);
      const copiedCard = await readJson<Card>(copyRes);
      const copiedDetail = await readJson<CardDetail>(await request(owner, `/api/cards/${copiedCard.id}`));
      expect(copiedDetail.comments).toEqual([]);

      // Sibling card in the same list keeps its comment when the active card is deleted.
      const siblingCard = await createCard(owner, list.id, 'Sibling');
      const siblingComment = await readJson<Comment>(
        await request(owner, `/api/cards/${siblingCard.id}/comments`, jsonRequest('POST', { body: 'Sibling note' })),
      );

      expect((await request(owner, path, { method: 'DELETE' })).status).toBe(204);
      expect(sqlite.prepare('SELECT id FROM comments WHERE card_id = ?').all(card.id)).toEqual([]);
      expect(sqlite.prepare('SELECT id FROM comments WHERE id IN (?, ?)').all(c1.id, c2.id)).toEqual([]);
      expect(sqlite.prepare('SELECT id FROM comments WHERE card_id = ?').all(siblingCard.id)).toEqual([
        { id: siblingComment.id },
      ]);
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

      // Archived card on an active list can be permanently deleted and cascades its comments.
      const archivedCard = await createCard(owner, list.id, 'To archive and delete');
      const archivedComment = await readJson<Comment>(
        await request(owner, `/api/cards/${archivedCard.id}/comments`, jsonRequest('POST', { body: 'Archived card note' })),
      );
      expect((await request(owner, `/api/cards/${archivedCard.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
      expect((await request(owner, `/api/cards/${archivedCard.id}`, { method: 'DELETE' })).status).toBe(204);
      expect(sqlite.prepare('SELECT id FROM comments WHERE id = ?').all(archivedComment.id)).toEqual([]);
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

      // Storage-level list deletion (no HTTP DELETE route) cascades comments on active and archived cards
      // while leaving a sibling list on the same board untouched.
      const secondList = await createList(owner, board.id, 'Second list');
      const listActiveCard = await createCard(owner, secondList.id, 'List active card');
      const listArchivedCard = await createCard(owner, secondList.id, 'List archived card');
      await request(owner, `/api/cards/${listActiveCard.id}/comments`, jsonRequest('POST', { body: 'In active card' }));
      await request(owner, `/api/cards/${listArchivedCard.id}/comments`, jsonRequest('POST', { body: 'In archived card' }));
      expect((await request(owner, `/api/cards/${listArchivedCard.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);

      sqlite.prepare('DELETE FROM lists WHERE id = ?').run(secondList.id);
      expect(
        sqlite.prepare('SELECT id FROM comments WHERE card_id IN (?, ?)').all(listActiveCard.id, listArchivedCard.id),
      ).toEqual([]);
      expect(sqlite.prepare('SELECT id FROM comments WHERE card_id = ?').all(siblingCard.id)).toEqual([
        { id: siblingComment.id },
      ]);
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

      // Storage-level board deletion (no HTTP DELETE route) cascades comments across multiple lists,
      // active and archived cards, and former-member authors while leaving another board untouched.
      const thirdList = await createList(owner, board.id, 'Third list');
      const boardArchivedCard = await createCard(owner, thirdList.id, 'Board archived card');
      const rejoined = await addMember(owner, board.id, member);
      await request(member, `/api/cards/${boardArchivedCard.id}/comments`, jsonRequest('POST', { body: 'Board note' }));
      expect((await request(owner, `/api/boards/${board.id}/members/${rejoined.id}`, { method: 'DELETE' })).status).toBe(204);
      expect((await request(owner, `/api/cards/${boardArchivedCard.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);

      const otherBoard = await createBoard(owner, 'Survivor');
      const otherList = await createList(owner, otherBoard.id, 'Keep');
      const otherCard = await createCard(owner, otherList.id, 'Keep card');
      const otherComment = await readJson<Comment>(
        await request(owner, `/api/cards/${otherCard.id}/comments`, jsonRequest('POST', { body: 'Survives' })),
      );

      sqlite.prepare('DELETE FROM boards WHERE id = ?').run(board.id);
      expect(sqlite.prepare('SELECT id FROM comments').all()).toEqual([{ id: otherComment.id }]);
      expect(
        sqlite.prepare('SELECT count(*) AS orphans FROM comments WHERE card_id NOT IN (SELECT id FROM cards)').get(),
      ).toEqual({ orphans: 0 });
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    it('enforces database foreign keys against dangling card or user comment references', async () => {
      const { board, path, post } = await discussion();
      const author = await addMember(owner, board.id, member);
      await post('Anchored comment', member);

      // Cannot insert a comment referencing a nonexistent card.
      expect(() =>
        sqlite
          .prepare("INSERT INTO comments (id, card_id, user_id, body, created_at) VALUES ('orphan', 'missing-card', ?, 'x', 't')")
          .run(author.id),
      ).toThrow(/FOREIGN KEY constraint failed/);

      // Cannot delete a user who still has comments (ON DELETE NO ACTION prevents dangling user_id).
      expect(() => sqlite.prepare('DELETE FROM users WHERE id = ?').run(author.id)).toThrow(
        /FOREIGN KEY constraint failed/,
      );

      // Once the card is deleted (cascading its comments), deleting the non-owner user succeeds cleanly.
      expect((await request(owner, path, { method: 'DELETE' })).status).toBe(204);
      sqlite.prepare('DELETE FROM users WHERE id = ?').run(author.id);
      expect(sqlite.prepare('SELECT id FROM comments').all()).toEqual([]);
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    it.each([
      ['PATCH', 'deleted comment'],
      ['PATCH', 'deleted card'],
      ['PATCH', 'archived list'],
      ['PATCH', 'removed member'],
      ['PATCH', 'archived card'],
      ['DELETE', 'deleted comment'],
      ['DELETE', 'deleted card'],
      ['DELETE', 'archived list'],
      ['DELETE', 'removed member'],
      ['DELETE', 'archived card'],
    ] as const)(
      'rejects comment %s when the target disappears or access ends concurrently (%s)',
      async (method, cause) => {
        const { board, list, card, post } = await discussion();
        const author = await addMember(owner, board.id, member);
        const comment = await readJson<Comment>(await post('Original', member));
        const prepare = database.prepare.bind(database);
        let raced = false;
        const pattern = method === 'PATCH' ? /^update "comments"/i : /^delete from "comments"/i;
        const spy = vi.spyOn(database, 'prepare').mockImplementation((query) => {
          if (!raced && pattern.test(query)) {
            raced = true;
            if (cause === 'deleted comment') {
              sqlite.prepare('DELETE FROM comments WHERE id = ?').run(comment.id);
            } else if (cause === 'deleted card') {
              sqlite.prepare('DELETE FROM cards WHERE id = ?').run(card.id);
            } else if (cause === 'archived list') {
              sqlite.prepare("UPDATE lists SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(list.id);
            } else if (cause === 'removed member') {
              sqlite
                .prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?')
                .run(board.id, author.id);
            } else {
              sqlite.prepare("UPDATE cards SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(card.id);
            }
          }
          return prepare(query);
        });
        try {
          const response = await request(
            member,
            `/api/comments/${comment.id}`,
            method === 'PATCH' ? jsonRequest('PATCH', { body: 'Late edit' }) : { method: 'DELETE' },
          );
          expect(raced).toBe(true);
          await expectError(response, 404, 'NOT_FOUND', 'Not found.');
          const stored = sqlite.prepare('SELECT body, updated_at FROM comments WHERE id = ?').get(comment.id);
          if (cause === 'deleted comment' || cause === 'deleted card') {
            expect(stored).toBeUndefined();
          } else {
            expect(stored).toEqual({ body: 'Original', updated_at: null });
          }
        } finally {
          spy.mockRestore();
        }
      },
    );
  });

  it.each(['card', 'list', 'board'])('round-trips an archived %s across active views and export', async kind => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const outsider = 'outsider@example.invalid';
    const board = await createBoard(owner, 'Project');
    await addMember(owner, board.id, member);
    const list = await createList(owner, board.id, 'Ideas');
    const card = await createCard(owner, list.id, 'Needle');
    const boardPath = `/api/boards/${board.id}`;
    const cardPath = `/api/cards/${card.id}`;
    const target = kind === 'board' ? boardPath : kind === 'list' ? `/api/lists/${list.id}` : cardPath;
    const actor = kind === 'board' ? owner : member;
    const archive = (email: string) => request(email, target, jsonRequest('PATCH', { archived: true }));
    const restore = (email: string) => request(email, target + '/restore', { method: 'POST' });
    const detail = async () => readJson<CardDetail>(await request(member, cardPath));
    const search = async () => (await readJson<SearchPage>(await request(member, '/api/search?q=needle'))).results;
    const snapshot = async () => readJson(await request(member, boardPath + '/export'));

    for (const body of ['First', 'Second']) {
      expect((await request(member, cardPath + '/comments', jsonRequest('POST', { body }))).status).toBe(201);
    }
    const group = await readJson<ChecklistGroup>(await request(owner, cardPath + '/checklists',
      jsonRequest('POST', { title: 'Review' })));
    expect((await request(owner, cardPath + '/checklist',
      jsonRequest('POST', { title: 'Read', checklistId: group.id }))).status).toBe(201);
    expect((await uploadAttachment(owner, card.id, 'note.txt', 'hello', 'text/plain')).status).toBe(201);
    const before = await detail();
    const { comments, checklists, checklist, attachments } = before;
    expect(comments).toHaveLength(2);
    expect(checklists).toHaveLength(1);
    expect(checklist).toHaveLength(1);
    expect(attachments).toHaveLength(1);
    const children = { comments, checklists, checklist, attachments };
    const original = await readJson<BoardDetail>(await request(member, boardPath));
    expect(await search()).toMatchObject([{ id: card.id }]);
    expect((await archive(outsider)).status).toBe(404);
    if (kind === 'board') expect((await archive(member)).status).toBe(403);
    if (kind === 'card') expect((await request(outsider, cardPath, { method: 'DELETE' })).status).toBe(404);
    expect((await archive(actor)).status).toBe(204);
    const archived = await snapshot();
    expect(archived).toMatchObject({
      archived: kind === 'board',
      lists: [{ id: list.id, archived: kind === 'list', cards: [
        { id: card.id, archived: kind === 'card', ...children },
      ] }],
    });
    expect((await archive(actor)).status).toBe(404);
    expect((await restore(outsider)).status).toBe(404);
    if (kind === 'board') expect((await restore(member)).status).toBe(403);
    expect(await snapshot()).toEqual(archived);
    expect(await search()).toEqual([]);
    expect((await request(member, cardPath)).status).toBe(404);
    const view = await request(member, boardPath);
    if (kind === 'board') {
      expect(view.status).toBe(404);
      expect(await readJson(await request(member, '/api/boards'))).toEqual([]);
    } else {
      expect(await readJson<BoardDetail>(view)).toMatchObject({
        lists: kind === 'card' ? [{ id: list.id, cards: [] }] : [],
      });
    }

    expect((await restore(actor)).status).toBe(200);
    const restored = await snapshot();
    expect((await restore(actor)).status).toBe(404);
    expect(await snapshot()).toEqual(restored);
    expect(await search()).toMatchObject([{ id: card.id }]);
    expect(await detail()).toMatchObject({ id: card.id, position: card.position, ...children });
    const active = await readJson<BoardDetail>(await request(member, boardPath));
    expect(active.lists).toMatchObject([{ id: list.id, position: list.position, cards: [
      { id: card.id, position: card.position, badges: original.lists[0].cards[0].badges },
    ] }]);
    if (kind === 'card') expect((await request(member, cardPath, { method: 'DELETE' })).status).toBe(204);
  });

  it('preserves v1 details across independent card and list archives', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Release');
    const peer = await addMember(owner, board.id, 'peer@example.invalid');
    const boardPath = `/api/boards/${board.id}`;
    const list = await createList(owner, board.id, 'Review');
    const other = await createList(owner, board.id, 'Later');
    const card = await createCard(owner, list.id, 'Draft', 'First version');
    const sibling = await createCard(owner, other.id, 'Draft', 'Second version');
    const path = `/api/cards/${card.id}`;
    const post = async <T>(email: string, suffix: string, body: object) =>
      readJson<T>(await request(email, path + suffix, jsonRequest('POST', body)));
    const first = await post<Comment>(owner, '/comments', { body: 'Review\n**today**' });
    const reply = await post<Comment>(peer.email, '/comments', { body: 'Schváleno ✓' });
    const fields = { assigneeId: first.userId, dueDate: '2027-01-02' };
    expect((await request(owner, path, jsonRequest('PATCH', fields))).status).toBe(200);
    expect((await request(owner, path + '/members/' + peer.id, { method: 'PUT' })).ok).toBe(true);
    const label = await readJson<Label>(await request(owner, boardPath + '/labels',
      jsonRequest('POST', { name: 'Ready', color: '#f87462' })));
    expect((await request(owner, path + '/labels/' + label.id, { method: 'PUT' })).ok).toBe(true);
    const group = await post<ChecklistGroup>(owner, '/checklists', { title: 'Release' });
    const done = await post<ChecklistItem>(owner, '/checklist', { title: 'Read', checklistId: group.id });
    const open = await post<ChecklistItem>(owner, '/checklist', { title: 'Ship', checklistId: group.id });
    expect((await request(owner, '/api/checklist/' + done.id, jsonRequest('PATCH', { completed: true }))).ok).toBe(true);
    const files: Attachment[] = [];
    for (const [email, target, bytes] of [[owner, card.id, 'draft one'], [peer.email, sibling.id, 'draft two']]) {
      files.push(await readJson<Attachment>(await uploadAttachment(email, target, 'draft.txt', bytes, 'text/plain')));
    }

    // No JSON importer exists. Compare the entire wire payload across archive writes.
    const snapshot = async () => {
      const response = await request(owner, boardPath + '/export');
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toMatch(/draft one|draft two/);
      return JSON.parse(text);
    };
    const before = await snapshot();
    const exported = before.lists[0].cards[0];
    const ids = [first.userId, peer.id].sort();
    expect([...exported.assigneeIds].sort()).toEqual(ids);
    expect([...exported.cardMemberIds].sort()).toEqual(ids);
    expect(exported.comments).toHaveLength(2);
    for (const comment of exported.comments) {
      expect(comment).toMatchObject(sqlite.prepare(
        'SELECT created_at AS createdAt, updated_at AS updatedAt FROM comments WHERE id=?',
      ).get(comment.id)!);
    }
    const reference = (file: Attachment) => ({
      ...file, objectKey: `cards/${file.cardId}/${file.id}`, url: `/api/attachments/${file.id}/download`,
    });
    expect(before).toMatchObject({
      formatVersion: 1, omissions: { attachmentBytes: expect.stringMatching(/download/i) },
      availableLabels: [label], members: [{ id: first.userId, email: owner, role: 'owner' }, peer],
      lists: [
        { id: list.id, archived: false, cards: [{
          id: card.id, description: 'First version', archived: false, dueDate: fields.dueDate,
          assigneeId: sqlite.prepare('SELECT assignee_id FROM cards WHERE id=?').get(card.id)?.assignee_id,
          badges: { labels: [label] },
          comments: expect.arrayContaining([
            expect.objectContaining({ ...first, email: owner, body: 'Review\n**today**' }),
            expect.objectContaining({ ...reply, email: peer.email, userId: peer.id, body: 'Schváleno ✓' }),
          ]),
          checklists: [group], checklist: [{ ...done, completed: true }, { ...open, completed: false }],
          attachments: [reference(files[0])],
        }] },
        { id: other.id, archived: false, cards: [{
          id: sibling.id, description: 'Second version', archived: false, attachments: [reference(files[1])],
        }] },
      ],
    });
    for (const [index, bytes] of ['draft one', 'draft two'].entries()) {
      const download = await request(owner, before.lists[index].cards[0].attachments[0].url);
      expect(await download.text()).toBe(bytes);
    }
    for (const resource of [path, '/api/lists/' + other.id]) {
      expect((await request(owner, resource, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    }
    const after = await snapshot();
    for (const row of [before.lists[0].cards[0], before.lists[1]]) {
      Object.assign(row, { archived: true, archivedAt: expect.any(String), updatedAt: expect.any(String) });
    }
    expect(after).toEqual(before);
  });

  it('exports complete board details and independent archive states', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Příprava vydání');
    const list = await createList(owner, board.id, 'Nápady');
    const card = await createCard(owner, list.id, 'Návrh', 'Žluťoučký kůň');
    const empty = await createList(owner, board.id, 'Hotovo');
    const active = await createCard(owner, list.id, 'Active');
    const path = `/api/cards/${card.id}`;
    const boardPath = `/api/boards/${board.id}`;
    const post = (suffix: string, body: object) =>
      request(owner, path + suffix, jsonRequest('POST', body));
    const comment = await readJson<Comment>(await post('/comments', { body: 'Příliš žluťoučký kůň úpěl.' }));
    const group = await readJson<ChecklistGroup>(await post('/checklists', { title: 'Review' }));
    const items: ChecklistItem[] = [];
    for (const title of ['Read', 'Approve']) {
      const item = await readJson<ChecklistItem>(
        await post('/checklist', { title, checklistId: group.id }),
      );
      items.push(item);
      if (title === 'Read') {
        await request(owner, `/api/checklist/${item.id}`, jsonRequest('PATCH', { completed: true }));
      }
    }
    const file = await readJson<Attachment>(
      await uploadAttachment(owner, card.id, 'draft.txt', 'original bytes', 'text/plain'),
    );
    const label = await readJson<Label>(await request(
      owner, boardPath + '/labels', jsonRequest('POST', { name: 'Urgent', color: '#f87462' }),
    ));
    await request(owner, path + '/labels/' + label.id, { method: 'PUT' });
    const fields = {
      assigneeId: comment.userId, startDate: '2026-12-01', dueDate: '2026-12-15',
      completed: true, coverColor: '#355e4b',
    };
    expect((await request(owner, path, jsonRequest('PATCH', fields))).status).toBe(200);
    // Distinguish a legacy-only assignment from the dual-written one above.
    sqlite.exec(`
      INSERT INTO users VALUES ('peer','peer@example.invalid','private-account-time'),
        ('unrelated','unrelated@example.invalid','private-account-time');
      INSERT INTO pending_file_deletes VALUES ('private-cleanup-key');
    `);
    const joined = '2025-01-01T00:00:00.000Z';
    sqlite.prepare("INSERT INTO board_members(board_id,user_id,role,starred,created_at) VALUES (?,'peer','member',1,?)")
      .run(board.id, joined);
    sqlite.prepare("UPDATE cards SET assignee_id='peer' WHERE id=?").run(active.id);
    sqlite.prepare('UPDATE comments SET updated_at=? WHERE id=?').run(joined, comment.id);
    sqlite.prepare('UPDATE cards SET cover_attachment_id=? WHERE id=?').run(file.id, card.id);
    sqlite.prepare("UPDATE attachments SET object_key='stored/draft' WHERE id=?").run(file.id);
    const original = await readJson<BoardDetail>(await request(owner, boardPath));
    const snapshot = async () => {
      const response = await request(owner, boardPath + '/export');
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toMatch(/original bytes|private-account-time|private-cleanup-key|unrelated@example|"(?:token|secret|password)"/i);
      const result = runExportVerifier(text);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('lists=2 cards=2 checklists=1 checklistItems=2 comments=1 attachments=1');
      const data = JSON.parse(text);
      const timestamps = (table: 'boards' | 'lists' | 'cards', id: string) =>
        sqlite.prepare(`SELECT created_at AS createdAt, updated_at AS updatedAt, archived_at AS archivedAt
          FROM ${table} WHERE id=?`).get(id)!;
      expect(data.formatVersion).toBe(1);
      expect(data.omissions).toEqual({
        attachmentBytes: expect.any(String),
        otherMemberStars: expect.any(String),
        userAccounts: expect.any(String),
      });
      expect(data).toMatchObject(timestamps('boards', board.id));
      for (const column of data.lists) {
        expect(column).toMatchObject(timestamps('lists', column.id));
        for (const row of column.cards) expect(row).toMatchObject(timestamps('cards', row.id));
      }
      expect(data.members).toEqual([
        { id: comment.userId, email: owner, role: 'owner', createdAt: sqlite.prepare(
          'SELECT created_at FROM board_members WHERE board_id=? AND user_id=?',
        ).get(board.id, comment.userId)?.created_at },
        { id: 'peer', email: 'peer@example.invalid', role: 'member', createdAt: joined },
      ]);
      return data;
    };
    const first = await snapshot();
    expect(first).toMatchObject(original);
    expect(first).toMatchObject({
      title: 'Příprava vydání', archived: false, availableLabels: [label],
      starred: false,
    });
    const details = {
      ...fields, id: card.id, listId: list.id, position: card.position,
      cardMemberIds: [comment.userId], coverAttachmentId: file.id,
      title: 'Návrh', description: 'Žluťoučký kůň', assigneeIds: [comment.userId],
      badges: {
        comments: 1, attachments: 1, total: 2, done: 1,
        labels: [label],
        assignees: [{ email: owner }],
      },
      comments: [{ ...comment, updatedAt: joined, body: 'Příliš žluťoučký kůň úpěl.', email: owner }],
      checklists: [group],
      checklist: [
        { ...items[0], completed: true },
        { ...items[1], completed: false },
      ],
      attachments: [{
        ...file, objectKey: 'stored/draft', filename: 'draft.txt', size: 14, contentType: 'text/plain',
        url: `/api/attachments/${file.id}/download`,
      }],
    };
    expect(first.lists[0].cards[0]).toMatchObject({ ...details, archived: false });
    expect(first.lists[0].cards[1]).toMatchObject({
      assigneeId: 'peer', assigneeIds: ['peer'], cardMemberIds: [],
    });
    for (const resource of [path, `/api/lists/${list.id}`, boardPath]) {
      expect((await request(owner, resource, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
      expect(await snapshot()).toMatchObject({
        archived: resource === boardPath,
        lists: [{
          id: list.id, position: list.position, archived: resource !== path,
          cards: [{ ...details, archived: true }, { id: active.id, position: active.position, archived: false }],
        }, { id: empty.id, position: empty.position, archived: false, cards: [] }],
      });
    }
    // With no importer, compare two reads of the unchanged archived board.
    // Every JSON value (including IDs and timestamps) and array order must match.
    const archivedExport = await snapshot();
    // Pin the wire shape independently of generated IDs and timestamps.
    // This fixture includes both archived and active rows, plus an empty list.
    function shape(value: unknown): unknown {
      if (value === null) return null;
      if (Array.isArray(value)) return value.map(shape);
      if (typeof value !== 'object') return typeof value;
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shape(child)]));
    }
    expect(shape(archivedExport)).toMatchSnapshot('board JSON v1');
    expect(await snapshot()).toStrictEqual(archivedExport);
    const restore = (resource: string) => request(owner, resource + '/restore', { method: 'POST' });
    expect((await restore(path)).status).toBe(404);
    expect((await restore(boardPath)).status).toBe(200);
    expect(await readJson(await request(owner, boardPath))).toMatchObject({ lists: [{ id: empty.id }] });
    expect(await readJson(await request(owner, boardPath + '/archived'))).toMatchObject({
      lists: [{ id: list.id }], cards: [{ id: card.id }],
    });
    // Restoring the card also reopens its list, including its active sibling.
    expect((await restore(path)).status).toBe(200);
    expect(await snapshot()).toMatchObject({
      archived: false,
      lists: [{ id: list.id, archived: false, cards: [
        { ...details, archived: false }, { id: active.id, position: active.position, archived: false },
      ] }, { id: empty.id, cards: [] }],
    });
    expect(await readJson(await request(owner, boardPath + '/archived'))).toMatchObject({
      lists: [], cards: [],
    });
  });

  it('denies non-members the export even after archival', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Private');
    const path = `/api/boards/${board.id}`;
    const attempt = () => request('outsider@example.invalid', path + '/export');
    expect((await attempt()).status).toBe(404);
    expect((await request(owner, path, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    expect((await attempt()).status).toBe(404);
  });

  it('preserves independent archive flags, comments and file bytes across nested restores', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Archive');
    const list = await createList(owner, board.id, 'Ideas');
    const card = await createCard(owner, list.id, 'Draft');
    const path = `/api/cards/${card.id}`;
    const comment = await request(owner, path + '/comments', jsonRequest('POST', { body: 'Keep me' }));
    expect(comment.status).toBe(201);
    const { id } = await readJson<{ id: string }>(comment);
    const upload = await uploadAttachment(owner, card.id, 'draft.txt', 'original bytes', 'text/plain');
    expect(upload.status).toBe(201);
    const file = await readJson<Attachment>(upload);
    const download = `/api/attachments/${file.id}/download`;
    const paths = [path, `/api/lists/${list.id}`, `/api/boards/${board.id}`];
    const active = await createCard(owner, list.id, 'Active');
    const activePath = `/api/cards/${active.id}`;
    for (const resource of paths) {
      expect((await request(owner, resource, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    }
    expect((await request(owner, `/api/boards/${board.id}`)).status).toBe(404);
    for (const resource of paths.reverse()) {
      expect((await request(owner, activePath)).status).toBe(resource === path ? 200 : 404);
      expect((await request(owner, path)).status).toBe(404);
      expect((await request(owner, download)).status).toBe(404);
      expect((await request(owner, resource + '/restore', { method: 'POST' })).status).toBe(200);
    }
    const detail = await readJson<CardDetail>(await request(owner, path));
    expect(detail.comments).toMatchObject([{ id, body: 'Keep me' }]);
    expect(detail.attachments.map(item => item.id)).toEqual([file.id]);
    expect(await (await request(owner, download)).text()).toBe('original bytes');
  });

  it('keeps global and board search aligned on Czech spelling, card fields and archives', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Metadata board');
    const boardPath = `/api/boards/${board.id}`;
    const list = await createList(owner, board.id, 'Metadata list');
    const accented = await createCard(owner, list.id, 'PŘÍLOHY');
    const plain = await createCard(owner, list.id, 'Draft', 'See PRILOHY here');
    const path = `/api/cards/${accented.id}`;
    const label = await readJson<Label>(await request(owner, boardPath + '/labels',
      jsonRequest('POST', { name: 'Metadata label', color: '#f87462' })));
    expect((await request(owner, path + '/labels/' + label.id, { method: 'PUT' })).status).toBe(204);
    expect((await request(owner, path + '/comments',
      jsonRequest('POST', { body: 'Metadata comment ŘEKA' }))).status).toBe(201);
    const group = await readJson<ChecklistGroup>(await request(owner, path + '/checklists',
      jsonRequest('POST', { title: 'Metadata group' })));
    expect((await request(owner, path + '/checklist',
      jsonRequest('POST', { title: 'Metadata item', checklistId: group.id }))).status).toBe(201);
    expect((await uploadAttachment(owner, accented.id, 'metadata.txt', 'hello', 'text/plain')).status).toBe(201);

    async function expectMatches(keyword: string, ids: string[]) {
      const page = await readJson<SearchPage>(await request(owner,
        '/api/search?' + new URLSearchParams({ q: keyword })));
      expect(page.results.map(card => card.id)).toEqual(ids);
      const detail = await readJson<BoardDetail>(await request(owner, boardPath));
      const filtered = filterBoard(detail, { ...emptyFilter, keyword });
      expect(filtered.lists.flatMap(list => list.cards.map(card => card.id))).toEqual(ids);
    }

    await expectMatches(' přílohy ', [accented.id]);
    await expectMatches('prilohy', [plain.id]);
    await expectMatches('metadata', []);
    await expectMatches('řeka', []);
    await expectMatches('reka', []);
    expect((await request(owner, path, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    await expectMatches('přílohy', []);
    await expectMatches('prilohy', [plain.id]);
    expect((await request(owner, path + '/restore', { method: 'POST' })).status).toBe(200);
    await expectMatches('přílohy', [accented.id]);
  });

  it('intersects board filters and clears back to active cards in list order', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'River');
    const path = '/api/boards/' + board.id;
    const member = await addMember(owner, board.id, 'member@example.invalid');
    const label = await readJson<Label>(await request(owner, path + '/labels',
      jsonRequest('POST', { name: 'Water', color: '#f87462' })));
    const a = await createList(owner, board.id, 'A');
    const b = await createList(owner, board.id, 'B');
    const [first, second] = a.id < b.id ? [a, b] : [b, a];
    sqlite.prepare('UPDATE lists SET position = 1 WHERE board_id = ?').run(board.id);
    const title = await createCard(owner, first.id, 'ŘEKA');
    const description = await createCard(owner, first.id, 'Draft', 'ŘEKA');
    const plain = await createCard(owner, first.id, 'Reka');
    const unassigned = await createCard(owner, second.id, 'Řeka');
    const unlabeled = await createCard(owner, second.id, 'řeka');
    const archived = await createCard(owner, second.id, 'Řeka');
    for (const card of [title, description, plain, unassigned, unlabeled, archived]) {
      const url = '/api/cards/' + card.id;
      if (card !== unlabeled) {
        expect((await request(owner, url + '/labels/' + label.id, { method: 'PUT' })).status).toBe(204);
      }
      if (card !== unassigned) {
        expect((await request(owner, url, jsonRequest('PATCH', {
          assigneeId: member.id, dueDate: card === description ? null : '2026-01-01',
        }))).status).toBe(200);
      }
    }
    expect((await request(owner, '/api/cards/' + archived.id,
      jsonRequest('PATCH', { archived: true }))).status).toBe(204);

    const detail = await readJson<BoardDetail>(await request(owner, path));
    const ids = (filter: typeof emptyFilter) => filterBoard(detail, filter, '2026-01-02')
      .lists.flatMap(list => list.cards.map(card => card.id));
    const combined = { ...emptyFilter, keyword: '  řEkA ', labelIds: [label.id], memberIds: [member.id] };
    expect(ids(combined)).toEqual([title.id, description.id]);
    expect(ids({ ...combined, due: 'overdue' })).toEqual([title.id]);
    expect(ids({ ...combined, keyword: 'reka' })).toEqual([plain.id]);
    const active = [title.id, description.id, plain.id, unassigned.id, unlabeled.id];
    expect(ids(emptyFilter)).toEqual(active);
    expect(ids({ ...emptyFilter, keyword: '   ' })).toEqual(active);

    const page = await readJson<SearchPage>(await request(owner, '/api/search?q=' + encodeURIComponent('řeka')));
    expect(page.results.map(card => card.id)).toEqual(ids({ ...emptyFilter, keyword: 'řeka' }));
  });

  it('searches across accessible boards, paginates results, and validates queries', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const outsider = 'outsider@example.invalid';

    const b1 = await createBoard(owner, 'Alpha Board');
    const b2 = await createBoard(owner, 'Beta Board');
    const memberRec = await addMember(owner, b1.id, member);

    const l1 = await createList(owner, b1.id, 'Backlog');
    const l2 = await createList(owner, b2.id, 'Private');

    const titleHit = await createCard(owner, l1.id, 'Searchable Rocket');
    const descHit = await createCard(
      owner,
      l1.id,
      'Plain title',
      'Contains searchable ROCKET details in body',
    );
    const privateHit = await createCard(owner, l2.id, 'Private Rocket');

    // Owner sees matches from both boards in board-title / list / card order
    const ownerRes = await request(owner, '/api/search?q=rocket');
    expect(ownerRes.status).toBe(200);
    const ownerPage = await readJson<SearchPage>(ownerRes);
    expect(ownerPage).toEqual({
      results: [
        {
          id: titleHit.id,
          title: 'Searchable Rocket',
          boardId: b1.id,
          boardTitle: 'Alpha Board',
          listTitle: 'Backlog',
        },
        {
          id: descHit.id,
          title: 'Plain title',
          boardId: b1.id,
          boardTitle: 'Alpha Board',
          listTitle: 'Backlog',
        },
        {
          id: privateHit.id,
          title: 'Private Rocket',
          boardId: b2.id,
          boardTitle: 'Beta Board',
          listTitle: 'Private',
        },
      ],
      nextOffset: null,
    });

    // Member sees only the shared board; outsider sees nothing
    const memberPage = await readJson<SearchPage>(
      await request(member, '/api/search?q=rocket'),
    );
    expect(memberPage.results.map((r) => r.id)).toEqual([
      titleHit.id,
      descHit.id,
    ]);

    const outsiderPage = await readJson<SearchPage>(
      await request(outsider, '/api/search?q=rocket'),
    );
    expect(outsiderPage).toEqual({ results: [], nextOffset: null });

    // Removed member immediately loses search access
    expect(
      (
        await request(owner, `/api/boards/${b1.id}/members/${memberRec.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(204);
    const afterRemoval = await readJson<SearchPage>(
      await request(member, '/api/search?q=rocket'),
    );
    expect(afterRemoval).toEqual({ results: [], nextOffset: null });

    // Query parameter validation
    expect((await request(owner, '/api/search?q=')).status).toBe(400);
    expect((await request(owner, '/api/search?q=%20%20')).status).toBe(400);
    expect(
      (await request(owner, `/api/search?q=${'x'.repeat(201)}`)).status,
    ).toBe(400);
    expect(
      (await request(owner, '/api/search?q=rocket&offset=-1')).status,
    ).toBe(400);
    expect(
      (await request(owner, '/api/search?q=rocket&offset=abc')).status,
    ).toBe(400);

    // Pagination over >50 matching cards
    const now = new Date().toISOString();
    const insertCard = sqlite.prepare(
      `INSERT INTO cards (id, list_id, title, description, completed, position, created_at, updated_at)
       VALUES (?, ?, ?, '', 0, ?, ?, ?)`,
    );
    sqlite.exec('BEGIN');
    for (let i = 1; i <= 55; i++) {
      insertCard.run(
        crypto.randomUUID(),
        l1.id,
        `PageToken ${i}`,
        (i + 10) * 1024,
        now,
        now,
      );
    }
    sqlite.exec('COMMIT');

    const page1 = await readJson<SearchPage>(
      await request(owner, '/api/search?q=PageToken&offset=0'),
    );
    expect(page1.results).toHaveLength(50);
    expect(page1.nextOffset).toBe(50);

    const page2 = await readJson<SearchPage>(
      await request(owner, '/api/search?q=PageToken&offset=50'),
    );
    expect(page2.results).toHaveLength(5);
    expect(page2.nextOffset).toBeNull();
  });

  it('opens, edits, and saves card details including labels, checklists, and comments with ownership checks', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const outsider = 'outsider@example.invalid';

    const board = await createBoard(owner, 'Details Board');
    const otherBoard = await createBoard(owner, 'Other Board');
    await addMember(owner, board.id, member);

    const list = await createList(owner, board.id, 'Todo');
    const card = await createCard(owner, list.id, 'Original title');
    const secondCard = await createCard(owner, list.id, 'Second card');

    // Edit core card fields and verify persistence via GET /api/cards/:id
    const patchedRes = await request(
      member,
      `/api/cards/${card.id}`,
      jsonRequest('PATCH', {
        title: 'Updated title',
        description: 'Markdown **body**',
        startDate: '2026-12-01',
        dueDate: '2026-12-15',
        completed: true,
        coverColor: '#355e4b',
      }),
    );
    expect(patchedRes.status).toBe(200);
    expect(await readJson<Card>(patchedRes)).toMatchObject({
      id: card.id,
      title: 'Updated title',
      description: 'Markdown **body**',
      startDate: '2026-12-01',
      dueDate: '2026-12-15',
      completed: true,
      coverColor: '#355e4b',
    });

    // Empty PATCH is rejected
    expect(
      (await request(owner, `/api/cards/${card.id}`, jsonRequest('PATCH', {})))
        .status,
    ).toBe(400);

    // Clear nullable fields
    const clearedRes = await request(
      owner,
      `/api/cards/${card.id}`,
      jsonRequest('PATCH', {
        startDate: null,
        dueDate: null,
        coverColor: null,
        completed: false,
      }),
    );
    expect(clearedRes.status).toBe(200);
    expect(await readJson<Card>(clearedRes)).toMatchObject({
      startDate: null,
      dueDate: null,
      coverColor: null,
      completed: false,
    });

    // Labels: create, rename, attach, reject cross-board label, detach, delete
    const label = await readJson<Label>(
      await request(
        owner,
        `/api/boards/${board.id}/labels`,
        jsonRequest('POST', { name: 'Urgent', color: '#f87462' }),
      ),
    );
    const foreignLabel = await readJson<Label>(
      await request(
        owner,
        `/api/boards/${otherBoard.id}/labels`,
        jsonRequest('POST', { name: 'Foreign', color: '#579dff' }),
      ),
    );

    expect(
      (
        await request(owner, `/api/cards/${card.id}/labels/${label.id}`, {
          method: 'PUT',
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await request(
          owner,
          `/api/cards/${card.id}/labels/${foreignLabel.id}`,
          { method: 'PUT' },
        )
      ).status,
    ).toBe(404);

    const renamedLabel = await readJson<Label>(
      await request(
        member,
        `/api/labels/${label.id}`,
        jsonRequest('PATCH', { name: 'P0' }),
      ),
    );
    expect(renamedLabel.name).toBe('P0');

    // Checklists & items: create, rename, toggle, reject foreign checklistId
    const group = await readJson<ChecklistGroup>(
      await request(
        owner,
        `/api/cards/${card.id}/checklists`,
        jsonRequest('POST', { title: 'Verification' }),
      ),
    );
    const renamedGroup = await readJson<ChecklistGroup>(
      await request(
        member,
        `/api/checklists/${group.id}`,
        jsonRequest('PATCH', { title: 'QA Steps' }),
      ),
    );
    expect(renamedGroup.title).toBe('QA Steps');

    const item = await readJson<ChecklistItem>(
      await request(
        member,
        `/api/cards/${card.id}/checklist`,
        jsonRequest('POST', { title: 'Audit routes', checklistId: group.id }),
      ),
    );
    const toggledItem = await readJson<ChecklistItem>(
      await request(
        owner,
        `/api/checklist/${item.id}`,
        jsonRequest('PATCH', { completed: true }),
      ),
    );
    expect(toggledItem.completed).toBe(true);

    // Cannot attach checklist item to a checklist group belonging to another card
    expect(
      (
        await request(
          owner,
          `/api/cards/${secondCard.id}/checklist`,
          jsonRequest('POST', { title: 'Cross-card', checklistId: group.id }),
        )
      ).status,
    ).toBe(404);

    // Comments: author can edit/delete; other member gets 403; outsider gets 404
    const comment = await readJson<Comment>(
      await request(
        member,
        `/api/cards/${card.id}/comments`,
        jsonRequest('POST', { body: 'Member note' }),
      ),
    );
    await expectError(
      await request(
        owner,
        `/api/comments/${comment.id}`,
        jsonRequest('PATCH', { body: 'Hijack' }),
      ),
      403,
      'FORBIDDEN',
      'Only the author can edit this comment.',
    );
    await expectError(
      await request(owner, `/api/comments/${comment.id}`, {
        method: 'DELETE',
      }),
      403,
      'FORBIDDEN',
      'Only the author can delete this comment.',
    );
    expect(
      (
        await request(outsider, `/api/comments/${comment.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(404);

    const detail = await readJson<CardDetail>(
      await request(owner, `/api/cards/${card.id}`),
    );
    expect(detail.labels.map((l) => l.name)).toEqual(['P0']);
    expect(detail.checklists.map((g) => g.title)).toEqual(['QA Steps']);
    expect(detail.checklist).toHaveLength(1);
    expect(detail.checklist[0]).toMatchObject({
      id: item.id,
      completed: true,
    });
    expect(detail.comments).toHaveLength(1);
    expect(detail.comments[0]).toMatchObject({
      id: comment.id,
      body: 'Member note',
      email: member,
    });

    // Author deletes own comment; outsider cannot access card detail or mutate
    expect(
      (
        await request(member, `/api/comments/${comment.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await request(
          outsider,
          `/api/cards/${card.id}`,
          jsonRequest('PATCH', { title: 'Nope' }),
        )
      ).status,
    ).toBe(404);

    // Archived card cannot be opened or edited via card detail routes
    expect(
      (
        await request(
          owner,
          `/api/cards/${card.id}`,
          jsonRequest('PATCH', { archived: true }),
        )
      ).status,
    ).toBe(204);
    expect((await request(owner, `/api/cards/${card.id}`)).status).toBe(404);
    expect(
      (
        await request(
          owner,
          `/api/cards/${card.id}`,
          jsonRequest('PATCH', { title: 'After archive' }),
        )
      ).status,
    ).toBe(404);
  });

  it('blocks direct card and file access while a list is archived and restores the searchable card intact', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Projects');
    const list = await createList(owner, board.id, 'Drafts');
    const card = await createCard(owner, list.id, 'Blueprint');
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const upload = await uploadAttachment(
      owner,
      card.id,
      'plan.png',
      bytes,
      'image/png',
    );
    expect(upload.status).toBe(201);
    const file = await readJson<Attachment>(upload);
    const listPath = `/api/lists/${list.id}`;
    const cardPath = `/api/cards/${card.id}`;
    const filePath = `/api/attachments/${file.id}`;

    const archived = await request(owner, listPath, jsonRequest('PATCH', { archived: true }));
    expect(archived.status).toBe(204);
    for (const path of [cardPath, filePath + '/download', filePath + '/preview']) {
      expect((await request(owner, path)).status).toBe(404);
    }
    expect((await request(owner, filePath, { method: 'DELETE' })).status).toBe(404);

    const deletion = await request(owner, cardPath, { method: 'DELETE' });
    expect(deletion.status).toBe(404);
    expect(await deletion.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found.' } });

    const restored = await request(owner, listPath + '/restore', { method: 'POST' });
    expect(restored.status).toBe(200);
    const page = await readJson<SearchPage>(await request(owner, '/api/search?q=blueprint'));
    expect(page.results.map((result) => result.id)).toEqual([card.id]);
    const detail = await readJson<CardDetail>(await request(owner, cardPath));
    expect(detail.attachments.map((item) => item.id)).toEqual([file.id]);
    for (const action of ['download', 'preview']) {
      const response = await request(owner, filePath + '/' + action);
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    }
  });

  it('rejects extra file fields and oversized multipart envelopes before storage', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Files');
    const list = await createList(owner, board.id, 'Assets');
    const card = await createCard(owner, list.id, 'Upload');
    const path = `/api/cards/${card.id}/attachments`;
    const body = new FormData();
    body.set('file', new File(['a'], 'a.txt'));
    body.set('extra', new File(['b'], 'b.txt'));
    await expectError(await request(owner, path, { method: 'POST', body }),
      400, 'VALIDATION_ERROR', 'Choose one file.');
    body.set('extra', new Blob([new Uint8Array(MAX_ATTACHMENT_BYTES + 32768)]));
    await expectError(await request(owner, path, { method: 'POST', body }),
      413, 'FILE_TOO_LARGE', 'Files must be 10 MB or smaller.');
    expect(bucket.objects.size).toBe(0);
  });

  it('keeps only 100 attachments when uploads compete for the last slot', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Files');
    const list = await createList(owner, board.id, 'Assets');
    const card = await createCard(owner, list.id, 'Upload');
    const upload = () => uploadAttachment(owner, card.id, 'a.txt', 'a', 'text/plain');
    for (let i = 0; i < 99; i++) expect((await upload()).status).toBe(201);
    const results = await Promise.all([upload(), upload()]);
    expect(results.map(r => r.status).sort()).toEqual([201, 400]);
    for (const response of [results.find(r => r.status === 400)!, await upload()]) {
      await expectError(response, 400, 'VALIDATION_ERROR', 'Cards may have at most 100 attachments.');
    }
    expect(bucket.objects.size).toBe(100);
  });

  it('accepts exactly 10 MiB without using the filename for storage or preview eligibility', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Files');
    const list = await createList(owner, board.id, 'Assets');
    const card = await createCard(owner, list.id, 'Upload');
    const response = await uploadAttachment(
      owner,
      card.id,
      '../../photo.png',
      new Uint8Array(MAX_ATTACHMENT_BYTES),
      'application/octet-stream',
    );
    expect(response.status).toBe(201);
    const file = await readJson<Attachment>(response);
    expect(file.size).toBe(MAX_ATTACHMENT_BYTES);
    expect([...bucket.objects.keys()]).toEqual([`cards/${card.id}/${file.id}`]);
    expect((await request(owner, `/api/attachments/${file.id}/preview`)).status).toBe(404);
  });

  it('keeps mislabeled images download-only, including legacy previews', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Files');
    const list = await createList(owner, board.id, 'Assets');
    const card = await createCard(owner, list.id, 'Artwork');
    const bytes = new TextEncoder().encode('<svg/>');
    const file = await readJson<Attachment>(
      await uploadAttachment(owner, card.id, 'art.png', bytes, 'image/png'),
    );
    expect(file.contentType).toBe('application/octet-stream');
    const path = `/api/attachments/${file.id}`;
    expect((await request(owner, path + '/download')).status).toBe(200);
    const cover = await request(owner, `/api/cards/${card.id}`,
      jsonRequest('PATCH', { coverAttachmentId: file.id }));
    expect(cover.status).toBe(400);
    sqlite.prepare("UPDATE attachments SET content_type='image/png' WHERE id=?").run(file.id);
    expect((await request(owner, path + '/preview')).status).toBe(404);
  });

  it('uploads, downloads, previews, validates covers, and cleans up attachments with authorization checks', async () => {
    const owner = 'owner@example.invalid';
    const member = 'member@example.invalid';
    const outsider = 'outsider@example.invalid';

    const board = await createBoard(owner, 'Files Board');
    await addMember(owner, board.id, member);
    const list = await createList(owner, board.id, 'Assets');
    const card = await createCard(owner, list.id, 'Design spec');
    const otherCard = await createCard(owner, list.id, 'Other card');

    // Upload image with parameterized/uppercase MIME type -> normalized to image/png
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const pngRes = await uploadAttachment(
      owner,
      card.id,
      '../../hero.png',
      pngBytes,
      'IMAGE/PNG; charset=binary',
    );
    expect(pngRes.status).toBe(201);
    const png = await readJson<Attachment>(pngRes);
    expect(png).toMatchObject({
      cardId: card.id,
      filename: 'hero.png',
      contentType: 'image/png',
      size: pngBytes.byteLength,
    });
    expect('objectKey' in png).toBe(false);

    // Upload text and SVG attachments
    const txtRes = await uploadAttachment(
      member,
      card.id,
      'notes.txt',
      'hello world',
      'text/plain',
    );
    expect(txtRes.status).toBe(201);
    const txt = await readJson<Attachment>(txtRes);

    const svgRes = await uploadAttachment(
      owner,
      card.id,
      'vector.svg',
      '<svg></svg>',
      'image/svg+xml',
    );
    expect(svgRes.status).toBe(201);
    const svg = await readJson<Attachment>(svgRes);

    // Download returns safe security headers and exact bytes
    const dlRes = await request(member, `/api/attachments/${txt.id}/download`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(dlRes.headers.get('content-disposition')).toContain(
      'filename="notes.txt"',
    );
    expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dlRes.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );
    expect(dlRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await dlRes.text()).toBe('hello world');

    // Preview allows safe images and rejects non-images and SVG
    const previewRes = await request(
      member,
      `/api/attachments/${png.id}/preview`,
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get('content-type')).toBe('image/png');
    expect(previewRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await previewRes.arrayBuffer())).toEqual(pngBytes);

    expect(
      (await request(owner, `/api/attachments/${txt.id}/preview`)).status,
    ).toBe(404);
    expect(
      (await request(owner, `/api/attachments/${svg.id}/preview`)).status,
    ).toBe(404);

    // Cover validation: reject non-image, SVG, and cross-card attachments; accept safe image
    await expectError(
      await request(
        owner,
        `/api/cards/${card.id}`,
        jsonRequest('PATCH', { coverAttachmentId: txt.id }),
      ),
      400,
      'VALIDATION_ERROR',
      'Cover attachments must be images.',
    );
    await expectError(
      await request(
        owner,
        `/api/cards/${card.id}`,
        jsonRequest('PATCH', { coverAttachmentId: svg.id }),
      ),
      400,
      'VALIDATION_ERROR',
      'Cover attachments must be images.',
    );
    await expectError(
      await request(
        owner,
        `/api/cards/${otherCard.id}`,
        jsonRequest('PATCH', { coverAttachmentId: png.id }),
      ),
      400,
      'VALIDATION_ERROR',
      'Choose an attachment on this card.',
    );

    const setCoverRes = await request(
      owner,
      `/api/cards/${card.id}`,
      jsonRequest('PATCH', { coverAttachmentId: png.id }),
    );
    expect(setCoverRes.status).toBe(200);
    expect((await readJson<Card>(setCoverRes)).coverAttachmentId).toBe(png.id);

    // Outsider cannot upload, download, preview, or delete attachments
    expect(
      (
        await uploadAttachment(
          outsider,
          card.id,
          'nope.txt',
          'nope',
          'text/plain',
        )
      ).status,
    ).toBe(404);
    expect(
      (await request(outsider, `/api/attachments/${png.id}/download`)).status,
    ).toBe(404);
    expect(
      (await request(outsider, `/api/attachments/${png.id}/preview`)).status,
    ).toBe(404);
    expect(
      (
        await request(outsider, `/api/attachments/${png.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(404);

    // Deleting the active cover attachment clears cards.coverAttachmentId and cleans up R2
    expect(
      (
        await request(owner, `/api/attachments/${png.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(204);
    const detailAfterDelete = await readJson<CardDetail>(
      await request(owner, `/api/cards/${card.id}`),
    );
    expect(detailAfterDelete.coverAttachmentId).toBeNull();
    expect(detailAfterDelete.attachments.map((a) => a.id)).not.toContain(
      png.id,
    );
    expect(bucket.objects.has(`cards/${card.id}/${png.id}`)).toBe(false);

    // Storage errors on R2 get return 503 STORAGE_ERROR
    bucket.failGet = true;
    await expectError(
      await request(owner, `/api/attachments/${txt.id}/download`),
      503,
      'STORAGE_ERROR',
      'File storage is unavailable.',
    );
    bucket.failGet = false;

    // Upload validation: missing file, multiple files, and >10 MB file
    const emptyForm = new FormData();
    await expectError(
      await request(owner, `/api/cards/${card.id}/attachments`, {
        method: 'POST',
        body: emptyForm,
      }),
      400,
      'VALIDATION_ERROR',
      'Choose one file.',
    );

    const multiForm = new FormData();
    multiForm.append('file', new File(['a'], 'a.txt', { type: 'text/plain' }));
    multiForm.append('file', new File(['b'], 'b.txt', { type: 'text/plain' }));
    await expectError(
      await request(owner, `/api/cards/${card.id}/attachments`, {
        method: 'POST',
        body: multiForm,
      }),
      400,
      'VALIDATION_ERROR',
      'Choose one file.',
    );

    const oversized = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
    await expectError(
      await uploadAttachment(
        owner,
        card.id,
        'huge.bin',
        oversized,
        'application/octet-stream',
      ),
      413,
      'FILE_TOO_LARGE',
      'Files must be 10 MB or smaller.',
    );

    // Permanently deleting the card removes its remaining R2 objects
    expect(bucket.objects.size).toBe(2);
    expect(
      (await request(outsider, `/api/cards/${card.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(404);
    expect(
      (await request(owner, `/api/cards/${card.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(204);
    expect(bucket.objects.size).toBe(0);
  });
});
