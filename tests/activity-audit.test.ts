import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Attachment,
  Board,
  BoardMember,
  Card,
  CardDetail,
  ChecklistGroup,
  ChecklistItem,
  Comment,
  Label,
  List,
} from '@tact/shared';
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

const D1_MAX_BOUND_PARAMS = 100;

function assertD1Limits(params: readonly SqlValue[]) {
  if (params.length > D1_MAX_BOUND_PARAMS) {
    throw new Error(
      `D1_ERROR: too many SQL variables (${params.length} > ${D1_MAX_BOUND_PARAMS})`,
    );
  }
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
    assertD1Limits(this.params);
    const statement = this.sqlite.prepare(this.sql);
    const row = statement.get(...this.params) as Row | undefined;
    if (!row) return null;
    if (columnName !== undefined) {
      return (row[columnName] as T | null) ?? null;
    }
    return row as unknown as T;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    assertD1Limits(this.params);
    const statement = this.sqlite.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement.all(...this.params) as unknown as T[];
  }

  async all<T = Row>(): Promise<TestD1Result<T>> {
    return this.executeAll<T>();
  }

  async run<T = Row>(): Promise<TestD1Result<T>> {
    assertD1Limits(this.params);
    const statement = this.sqlite.prepare(this.sql);
    const { changes, lastInsertRowid } = statement.run(...this.params);
    return makeResult<T>([], Number(changes), Number(lastInsertRowid));
  }

  executeAll<T = Row>(): TestD1Result<T> {
    assertD1Limits(this.params);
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

  async put(
    key: string,
    value:
      | ReadableStream<Uint8Array>
      | Uint8Array
      | ArrayBuffer
      | string
      | null,
  ): Promise<void> {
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

function request(email: string, path: string, init?: RequestInit): Promise<Response> {
  const env: Env = {
    APP_ENV: 'development',
    DEV_USER_EMAIL: email,
    DB: database,
    ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'],
  };
  return Promise.resolve(app.request(`http://localhost${path}`, init, env));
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

async function createBoard(email: string, title: string): Promise<Board> {
  const res = await request(email, '/api/boards', jsonRequest('POST', { title }));
  expect(res.status).toBe(201);
  return readJson<Board>(res);
}

async function createList(email: string, boardId: string, title: string): Promise<List> {
  const res = await request(email, `/api/boards/${boardId}/lists`, jsonRequest('POST', { title }));
  expect(res.status).toBe(201);
  return readJson<List>(res);
}

async function createCard(email: string, listId: string, title: string): Promise<Card> {
  const res = await request(email, `/api/lists/${listId}/cards`, jsonRequest('POST', { title }));
  expect(res.status).toBe(201);
  return readJson<Card>(res);
}

async function addMember(
  ownerEmail: string,
  boardId: string,
  email: string,
  role: 'owner' | 'member' = 'member',
): Promise<BoardMember> {
  const res = await request(
    ownerEmail,
    `/api/boards/${boardId}/members`,
    jsonRequest('POST', { email, role }),
  );
  expect(res.status).toBe(201);
  return readJson<BoardMember>(res);
}

describe('activity and audit trail invariants', () => {
  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
    bucket = new TestR2Bucket();
  });

  afterEach(() => {
    vi.useRealTimers();
    sqlite.close();
  });

  it('confirms no dedicated activity table exists yet and accounts for every mutating API route', () => {
    const tables = (
      sqlite
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);

    expect(tables).toEqual([
      'attachments',
      'board_members',
      'boards',
      'card_labels',
      'card_members',
      'cards',
      'checklist_items',
      'checklists',
      'comments',
      'labels',
      'lists',
      'login_limits',
      'owner_sessions',
      'pending_file_deletes',
      'users',
    ]);

    const signature = (method: string, path: string) =>
      `${method} ${path.replace(/:\w+/g, ':id')}`;
    const registered = new Set(
      app.routes
        .filter(({ method }) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
        .map(({ method, path }) => signature(method, path)),
    );

    const audited = new Set([
      'POST /api/auth/login',
      'POST /api/auth/logout',
      'POST /api/agents/tasks/:id/approve',
      'POST /api/imports/trello',
      'POST /api/boards',
      'PATCH /api/boards/:id',
      'PATCH /api/boards/:id/star',
      'POST /api/boards/:id/restore',
      'POST /api/boards/:id/members',
      'PATCH /api/boards/:id/members/:id',
      'DELETE /api/boards/:id/members/:id',
      'POST /api/boards/:id/lists',
      'PATCH /api/lists/:id',
      'PATCH /api/lists/:id/move',
      'POST /api/lists/:id/restore',
      'POST /api/lists/:id/copy',
      'POST /api/lists/:id/sort',
      'POST /api/lists/:id/move-cards',
      'POST /api/lists/:id/archive-cards',
      'POST /api/lists/:id/cards',
      'PATCH /api/cards/:id',
      'PUT /api/cards/:id/members/:id',
      'DELETE /api/cards/:id/members/:id',
      'POST /api/cards/:id/restore',
      'POST /api/cards/:id/copy',
      'PATCH /api/cards/:id/move',
      'POST /api/boards/:id/labels',
      'PATCH /api/labels/:id',
      'DELETE /api/labels/:id',
      'PUT /api/cards/:id/labels/:id',
      'DELETE /api/cards/:id/labels/:id',
      'POST /api/cards/:id/checklists',
      'PATCH /api/checklists/:id',
      'DELETE /api/checklists/:id',
      'POST /api/cards/:id/checklist',
      'PATCH /api/checklist/:id',
      'DELETE /api/checklist/:id',
      'POST /api/cards/:id/comments',
      'PATCH /api/comments/:id',
      'DELETE /api/comments/:id',
      'POST /api/cards/:id/attachments',
      'DELETE /api/attachments/:id',
      'DELETE /api/cards/:id',
    ]);

    expect(registered).toEqual(audited);
    expect(audited.size).toBe(43);
  });

  it('advances cards.updated_at monotonically under a frozen clock across member assignments, sort, move-cards, and rebalanced moves', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));

    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Audit Timestamps');
    const member = await addMember(owner, board.id, 'member@example.invalid');
    const source = await createList(owner, board.id, 'Source');
    const target = await createList(owner, board.id, 'Target');
    const card = await createCard(owner, source.id, 'Zeta');
    const sibling = await createCard(owner, source.id, 'Alpha');

    const cardPath = `/api/cards/${card.id}`;
    const readUpdatedAt = async () => {
      const detail = await readJson<CardDetail>(await request(owner, cardPath));
      expect(detail.updatedAt).toBeTruthy();
      return detail.updatedAt!;
    };
    const assertStaleRejected = async (staleVersion: string) => {
      const res = await request(
        owner,
        cardPath,
        jsonRequest('PATCH', { title: 'Stale write', expectedUpdatedAt: staleVersion }),
      );
      expect(res.status).toBe(409);
    };

    // 1. Same-tick PATCH (title + dueDate) moves updatedAt past wall clock.
    const edited = await request(
      owner,
      cardPath,
      jsonRequest('PATCH', { title: 'Zeta edited', dueDate: '2026-06-15' }),
    );
    expect(edited.status).toBe(200);
    const v1 = (await readJson<Card>(edited)).updatedAt!;
    expect(v1 > card.updatedAt!).toBe(true);

    // 2. PUT /cards/:cardId/members/:userId must advance, not regress to wall clock.
    expect(
      (await request(owner, `/api/cards/${card.id}/members/${member.id}`, { method: 'PUT' }))
        .status,
    ).toBe(204);
    const v2 = await readUpdatedAt();
    expect(v2 > v1).toBe(true);
    await assertStaleRejected(v1);

    // 3. DELETE /cards/:cardId/members/:userId must advance monotonically.
    expect(
      (await request(owner, `/api/cards/${card.id}/members/${member.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(204);
    const v3 = await readUpdatedAt();
    expect(v3 > v2).toBe(true);
    await assertStaleRejected(v2);

    // 4. POST /lists/:id/sort (applyRebalance) must advance monotonically.
    expect(
      (await request(owner, `/api/lists/${source.id}/sort`, jsonRequest('POST', { by: 'title' })))
        .status,
    ).toBe(204);
    const v4 = await readUpdatedAt();
    expect(v4 > v3).toBe(true);
    await assertStaleRejected(v3);

    // 5. POST /lists/:id/move-cards must advance monotonically.
    expect(
      (
        await request(
          owner,
          `/api/lists/${source.id}/move-cards`,
          jsonRequest('POST', { targetListId: target.id }),
        )
      ).status,
    ).toBe(204);
    const v5 = await readUpdatedAt();
    expect(v5 > v4).toBe(true);
    await assertStaleRejected(v4);

    // 6. Rebalance branch of PATCH /cards/:id/move must advance monotonically
    //    and safely normalize a legacy non-ISO updated_at on a rebalanced neighbor.
    const anchor = await createCard(owner, target.id, 'Anchor');
    sqlite.prepare('UPDATE cards SET position = ? WHERE id = ?').run(1, sibling.id);
    sqlite
      .prepare("UPDATE cards SET position = ?, updated_at = 't' WHERE id = ?")
      .run(1 + Number.EPSILON, anchor.id);

    const moved = await request(
      owner,
      `${cardPath}/move`,
      jsonRequest('PATCH', {
        listId: target.id,
        previousCardId: sibling.id,
        nextCardId: anchor.id,
      }),
    );
    expect(moved.status).toBe(200);
    const v6 = (await readJson<Card>(moved)).updatedAt!;
    expect(v6 > v5).toBe(true);
    await assertStaleRejected(v5);

    const anchorRow = sqlite
      .prepare('SELECT updated_at FROM cards WHERE id = ?')
      .get(anchor.id) as { updated_at: string } | undefined;
    expect(anchorRow?.updated_at).toBe('2026-06-01T12:00:00.000Z');
  });

  it('preserves comment and attachment actor metadata across retries, member removal, archive/restore, and export', async () => {
    const owner = 'owner@example.invalid';
    const memberEmail = 'member@example.invalid';
    const board = await createBoard(owner, 'Audit Trail');
    const member = await addMember(owner, board.id, memberEmail);

    // Deduplicated list and card creation via requestId produces exactly one row.
    const listReqId = crypto.randomUUID();
    const [listA, listB] = await Promise.all([
      request(owner, `/api/boards/${board.id}/lists`, jsonRequest('POST', { title: 'Todo', requestId: listReqId })),
      request(owner, `/api/boards/${board.id}/lists`, jsonRequest('POST', { title: 'Todo', requestId: listReqId })),
    ]);
    expect(listA.status).toBe(201);
    expect(listB.status).toBe(201);
    const list = await readJson<List>(listA);
    expect((await readJson<List>(listB)).id).toBe(list.id);
    expect(sqlite.prepare('SELECT id FROM lists WHERE board_id = ?').all(board.id)).toHaveLength(1);

    const cardReqId = crypto.randomUUID();
    const [cardA, cardB] = await Promise.all([
      request(owner, `/api/lists/${list.id}/cards`, jsonRequest('POST', { title: 'Spec', requestId: cardReqId })),
      request(owner, `/api/lists/${list.id}/cards`, jsonRequest('POST', { title: 'Spec', requestId: cardReqId })),
    ]);
    expect(cardA.status).toBe(201);
    expect(cardB.status).toBe(201);
    const card = await readJson<Card>(cardA);
    expect((await readJson<Card>(cardB)).id).toBe(card.id);
    expect(sqlite.prepare('SELECT id FROM cards WHERE list_id = ?').all(list.id)).toHaveLength(1);

    // Reject forged actor/timestamp fields on comments.
    const forged = await request(
      memberEmail,
      `/api/cards/${card.id}/comments`,
      jsonRequest('POST', {
        body: 'Forged',
        userId: crypto.randomUUID(),
        createdAt: '2000-01-01T00:00:00.000Z',
      }),
    );
    expect(forged.status).toBe(400);

    // Deduplicated comment retries produce exactly one entry with the right actor.
    const commentReqId = crypto.randomUUID();
    const [c1Res, c2Res] = await Promise.all([
      request(memberEmail, `/api/cards/${card.id}/comments`, jsonRequest('POST', { body: 'Initial note', requestId: commentReqId })),
      request(memberEmail, `/api/cards/${card.id}/comments`, jsonRequest('POST', { body: 'Initial note', requestId: commentReqId })),
    ]);
    const c3Res = await request(
      memberEmail,
      `/api/cards/${card.id}/comments`,
      jsonRequest('POST', { body: 'Initial note', requestId: commentReqId }),
    );
    expect([c1Res.status, c2Res.status, c3Res.status]).toEqual([201, 201, 201]);
    const comment = await readJson<Comment>(c1Res);
    expect((await readJson<Comment>(c2Res)).id).toBe(comment.id);
    expect((await readJson<Comment>(c3Res)).id).toBe(comment.id);
    expect(comment).toMatchObject({
      cardId: card.id,
      userId: member.id,
      email: memberEmail,
      body: 'Initial note',
      updatedAt: null,
    });
    expect(sqlite.prepare('SELECT id FROM comments WHERE card_id = ?').all(card.id)).toHaveLength(1);

    // Non-author (even board owner) cannot edit or delete member's comment.
    expect(
      (await request(owner, `/api/comments/${comment.id}`, jsonRequest('PATCH', { body: 'Owner edit' }))).status,
    ).toBe(403);
    expect((await request(owner, `/api/comments/${comment.id}`, { method: 'DELETE' })).status).toBe(403);

    // Author edit preserves userId/createdAt and sets updatedAt.
    const editedRes = await request(
      memberEmail,
      `/api/comments/${comment.id}`,
      jsonRequest('PATCH', { body: 'Revised note' }),
    );
    expect(editedRes.status).toBe(200);
    const edited = await readJson<Comment>(editedRes);
    expect(edited.userId).toBe(member.id);
    expect(edited.createdAt).toBe(comment.createdAt);
    expect(edited.updatedAt).toBeTruthy();

    // Attachment records uploader actor and timestamp.
    const form = new FormData();
    form.set('file', new File(['evidence'], 'evidence.txt', { type: 'text/plain' }));
    const uploadRes = await request(memberEmail, `/api/cards/${card.id}/attachments`, {
      method: 'POST',
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const attachment = await readJson<Attachment>(uploadRes);
    expect(attachment).toMatchObject({
      cardId: card.id,
      userId: member.id,
      filename: 'evidence.txt',
    });

    // Removing the member preserves their comment & attachment authorship without breaking reads,
    // while immediately revoking their ability to edit or delete the comment.
    expect(
      (await request(owner, `/api/boards/${board.id}/members/${member.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(204);
    expect(
      (await request(memberEmail, `/api/comments/${comment.id}`, jsonRequest('PATCH', { body: 'After removal' }))).status,
    ).toBe(404);
    expect((await request(memberEmail, `/api/comments/${comment.id}`, { method: 'DELETE' })).status).toBe(404);

    const afterRemoval = await readJson<CardDetail>(await request(owner, `/api/cards/${card.id}`));
    expect(afterRemoval.comments).toEqual([edited]);
    expect(afterRemoval.attachments).toEqual([attachment]);

    // Comments and attachments survive full archive -> export -> restore.
    expect((await request(owner, `/api/cards/${card.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    expect((await request(owner, `/api/lists/${list.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    expect((await request(owner, `/api/boards/${board.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);

    const exportRes = await request(owner, `/api/boards/${board.id}/export`);
    expect(exportRes.status).toBe(200);
    const exported = await readJson<{
      archived: boolean;
      lists: Array<{
        archived: boolean;
        cards: Array<{
          archived: boolean;
          comments: Comment[];
          attachments: Attachment[];
        }>;
      }>;
    }>(exportRes);
    expect(exported.archived).toBe(true);
    expect(exported.lists[0].archived).toBe(true);
    expect(exported.lists[0].cards[0].archived).toBe(true);
    expect(exported.lists[0].cards[0].comments).toEqual([edited]);
    expect(exported.lists[0].cards[0].attachments).toMatchObject([attachment]);

    expect((await request(owner, `/api/boards/${board.id}/restore`, { method: 'POST' })).status).toBe(200);
    expect((await request(owner, `/api/cards/${card.id}/restore`, { method: 'POST' })).status).toBe(200);

    const restored = await readJson<CardDetail>(await request(owner, `/api/cards/${card.id}`));
    expect(restored.comments).toEqual([edited]);
    expect(restored.attachments).toEqual([attachment]);
  });

  it('rejects concurrent post-revocation writes on labels, checklists, checklist items, and lists', async () => {
    const owner = 'owner@example.invalid';
    const memberEmail = 'member@example.invalid';

    async function setupScenario() {
      const board = await createBoard(owner, 'Revocation');
      const member = await addMember(owner, board.id, memberEmail);
      const list = await createList(owner, board.id, 'Original List');
      const card = await createCard(owner, list.id, 'Card');
      const label = await readJson<Label>(
        await request(
          owner,
          `/api/boards/${board.id}/labels`,
          jsonRequest('POST', { name: 'Original Label', color: '#112233' }),
        ),
      );
      const group = await readJson<ChecklistGroup>(
        await request(
          owner,
          `/api/cards/${card.id}/checklists`,
          jsonRequest('POST', { title: 'Original Group' }),
        ),
      );
      const item = await readJson<ChecklistItem>(
        await request(
          owner,
          `/api/cards/${card.id}/checklist`,
          jsonRequest('POST', { title: 'Original Item', checklistId: group.id }),
        ),
      );
      return { board, member, list, card, label, group, item };
    }

    const writePattern = /^(?:update|delete)\s+(?:from\s+)?"?(?:labels|checklists|checklist_items|lists)"?\b/i;

    async function runWithConcurrentRevocation(
      boardId: string,
      memberId: string,
      action: () => Promise<Response>,
    ) {
      const originalPrepare = database.prepare.bind(database);
      let raced = false;
      database.prepare = (query: string) => {
        if (!raced && writePattern.test(query.trim())) {
          raced = true;
          sqlite
            .prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?')
            .run(boardId, memberId);
        }
        return originalPrepare(query);
      };
      try {
        const res = await action();
        expect(raced).toBe(true);
        return res;
      } finally {
        database.prepare = originalPrepare;
      }
    }

    // PATCH & DELETE /labels/:id
    for (const method of ['PATCH', 'DELETE'] as const) {
      const { board, member, label } = await setupScenario();
      const res = await runWithConcurrentRevocation(board.id, member.id, () =>
        request(
          memberEmail,
          `/api/labels/${label.id}`,
          method === 'PATCH' ? jsonRequest('PATCH', { name: 'Tampered' }) : { method: 'DELETE' },
        ),
      );
      expect(res.status).toBe(404);
      expect(sqlite.prepare('SELECT name FROM labels WHERE id = ?').get(label.id)).toEqual({
        name: 'Original Label',
      });
    }

    // PATCH & DELETE /checklists/:id
    for (const method of ['PATCH', 'DELETE'] as const) {
      const { board, member, group } = await setupScenario();
      const res = await runWithConcurrentRevocation(board.id, member.id, () =>
        request(
          memberEmail,
          `/api/checklists/${group.id}`,
          method === 'PATCH' ? jsonRequest('PATCH', { title: 'Tampered' }) : { method: 'DELETE' },
        ),
      );
      expect(res.status).toBe(404);
      expect(sqlite.prepare('SELECT title FROM checklists WHERE id = ?').get(group.id)).toEqual({
        title: 'Original Group',
      });
    }

    // PATCH & DELETE /checklist/:id
    for (const method of ['PATCH', 'DELETE'] as const) {
      const { board, member, item } = await setupScenario();
      const res = await runWithConcurrentRevocation(board.id, member.id, () =>
        request(
          memberEmail,
          `/api/checklist/${item.id}`,
          method === 'PATCH'
            ? jsonRequest('PATCH', { title: 'Tampered', completed: true })
            : { method: 'DELETE' },
        ),
      );
      expect(res.status).toBe(404);
      expect(
        sqlite.prepare('SELECT title, completed FROM checklist_items WHERE id = ?').get(item.id),
      ).toEqual({
        title: 'Original Item',
        completed: 0,
      });
    }

    // PATCH /lists/:id (rename & archive)
    for (const body of [{ title: 'Tampered' }, { archived: true }] as const) {
      const { board, member, list } = await setupScenario();
      const res = await runWithConcurrentRevocation(board.id, member.id, () =>
        request(memberEmail, `/api/lists/${list.id}`, jsonRequest('PATCH', body)),
      );
      expect(res.status).toBe(404);
      expect(
        sqlite.prepare('SELECT title, archived_at FROM lists WHERE id = ?').get(list.id),
      ).toEqual({
        title: 'Original List',
        archived_at: null,
      });
    }
  });

  it('keeps PR #95 pagination caps intact on card details and board members', async () => {
    const owner = 'owner@example.invalid';
    const board = await createBoard(owner, 'Pagination');
    const list = await createList(owner, board.id, 'List');
    const card = await createCard(owner, list.id, 'Card');
    const ownerRow = sqlite
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(owner) as { id: string };

    const insertComment = sqlite.prepare(
      "INSERT INTO comments(id, card_id, user_id, body, created_at) VALUES (?, ?, ?, 'Note', '2026-06-01T12:00:00.000Z')",
    );
    const insertUser = sqlite.prepare(
      "INSERT INTO users(id, email, created_at) VALUES (?, ?, '2026-06-01T12:00:00.000Z')",
    );
    const insertBoardMember = sqlite.prepare(
      "INSERT INTO board_members(board_id, user_id, role, created_at) VALUES (?, ?, 'member', '2026-06-01T12:00:00.000Z')",
    );
    for (let i = 0; i < 101; i++) {
      const key = String(i).padStart(3, '0');
      insertComment.run(`c-${key}`, card.id, ownerRow.id);
      if (i < 100) {
        insertUser.run(`u-${key}`, `m${key}@example.invalid`);
        insertBoardMember.run(board.id, `u-${key}`);
      }
    }

    const page1 = await request(owner, `/api/cards/${card.id}`);
    expect(page1.status).toBe(200);
    expect(page1.headers.get('X-Next-Offset')).toBe('100');
    expect((await readJson<CardDetail>(page1)).comments).toHaveLength(100);

    const page2 = await request(owner, `/api/cards/${card.id}?offset=100`);
    expect(page2.status).toBe(200);
    expect(page2.headers.get('X-Next-Offset')).toBeNull();
    expect((await readJson<CardDetail>(page2)).comments).toHaveLength(1);

    const membersPage1 = await request(owner, `/api/boards/${board.id}/members`);
    expect(membersPage1.status).toBe(200);
    expect(membersPage1.headers.get('X-Next-Offset')).toBe('100');
    expect(await readJson<BoardMember[]>(membersPage1)).toHaveLength(100);

    const membersPage2 = await request(owner, `/api/boards/${board.id}/members?offset=100`);
    expect(membersPage2.status).toBe(200);
    expect(membersPage2.headers.get('X-Next-Offset')).toBeNull();
    expect(await readJson<BoardMember[]>(membersPage2)).toHaveLength(1);
  });
});
