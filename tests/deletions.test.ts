import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  Attachment,
  Board,
  BoardDetail,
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

const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

interface Harness {
  sqlite: DatabaseSync;
  database: Env['DB'];
  bucket: TestR2Bucket;
  request: (email: string, path: string, init?: RequestInit) => Promise<Response>;
  me: (email: string) => Promise<{ id: string; email: string }>;
  createBoard: (email: string, title: string) => Promise<Board>;
  createList: (email: string, boardId: string, title: string) => Promise<List>;
  createCard: (email: string, listId: string, title: string) => Promise<Card>;
  addMember: (
    ownerEmail: string,
    boardId: string,
    email: string,
    role?: 'owner' | 'member',
  ) => Promise<{ id: string; email: string; role: 'owner' | 'member' }>;
  createLabel: (
    email: string,
    boardId: string,
    name: string,
    color: string,
  ) => Promise<Label>;
  uploadAttachment: (
    email: string,
    cardId: string,
    filename: string,
    content: BlobPart,
    type: string,
  ) => Promise<Attachment>;
  assertNoOrphans: (checkForeignKeys?: boolean) => void;
  close: () => void;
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

function createHarness(foreignKeys = true): Harness {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys = ${foreignKeys ? 'ON' : 'OFF'};`);
  for (const sql of migrationSql) {
    sqlite.exec(sql);
  }
  const database = new TestD1Database(sqlite) as unknown as Env['DB'];
  const bucket = new TestR2Bucket();

  const request = async (email: string, path: string, init?: RequestInit) =>
    app.request(`http://localhost${path}`, init, {
      APP_ENV: 'development',
      DEV_USER_EMAIL: email,
      DB: database,
      ATTACHMENTS: bucket as unknown as Env['ATTACHMENTS'],
    });

  const me = async (email: string) => {
    const res = await request(email, '/api/me');
    expect(res.status).toBe(200);
    return readJson<{ id: string; email: string }>(res);
  };

  const createBoard = async (email: string, title: string) => {
    const res = await request(email, '/api/boards', jsonRequest('POST', { title }));
    expect(res.status).toBe(201);
    return readJson<Board>(res);
  };

  const createList = async (email: string, boardId: string, title: string) => {
    const res = await request(
      email,
      `/api/boards/${boardId}/lists`,
      jsonRequest('POST', { title }),
    );
    expect(res.status).toBe(201);
    return readJson<List>(res);
  };

  const createCard = async (email: string, listId: string, title: string) => {
    const res = await request(
      email,
      `/api/lists/${listId}/cards`,
      jsonRequest('POST', { title }),
    );
    expect(res.status).toBe(201);
    return readJson<Card>(res);
  };

  const addMember = async (
    ownerEmail: string,
    boardId: string,
    email: string,
    role: 'owner' | 'member' = 'member',
  ) => {
    const res = await request(
      ownerEmail,
      `/api/boards/${boardId}/members`,
      jsonRequest('POST', { email, role }),
    );
    expect(res.status).toBe(201);
    return readJson<{ id: string; email: string; role: 'owner' | 'member' }>(res);
  };

  const createLabel = async (
    email: string,
    boardId: string,
    name: string,
    color: string,
  ) => {
    const res = await request(
      email,
      `/api/boards/${boardId}/labels`,
      jsonRequest('POST', { name, color }),
    );
    expect(res.status).toBe(201);
    return readJson<Label>(res);
  };

  const uploadAttachment = async (
    email: string,
    cardId: string,
    filename: string,
    content: BlobPart,
    type: string,
  ) => {
    const form = new FormData();
    form.set('file', new File([content], filename, { type }));
    const res = await request(email, `/api/cards/${cardId}/attachments`, {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(201);
    return readJson<Attachment>(res);
  };

  const assertNoOrphans = (checkForeignKeys = foreignKeys) => {
    const checks: Array<[string, string]> = [
      [
        'board_members.board_id',
        'SELECT count(*) AS n FROM board_members WHERE board_id NOT IN (SELECT id FROM boards)',
      ],
      [
        'lists.board_id',
        'SELECT count(*) AS n FROM lists WHERE board_id NOT IN (SELECT id FROM boards)',
      ],
      [
        'labels.board_id',
        'SELECT count(*) AS n FROM labels WHERE board_id NOT IN (SELECT id FROM boards)',
      ],
      [
        'cards.list_id',
        'SELECT count(*) AS n FROM cards WHERE list_id NOT IN (SELECT id FROM lists)',
      ],
      [
        'card_members.card_id',
        'SELECT count(*) AS n FROM card_members WHERE card_id NOT IN (SELECT id FROM cards)',
      ],
      [
        'card_members.board_membership',
        `SELECT count(*) AS n FROM card_members cm
         JOIN cards c ON c.id = cm.card_id
         JOIN lists l ON l.id = c.list_id
         WHERE NOT EXISTS (
           SELECT 1 FROM board_members bm
           WHERE bm.board_id = l.board_id AND bm.user_id = cm.user_id
         )`,
      ],
      [
        'cards.assignee_id.board_membership',
        `SELECT count(*) AS n FROM cards c
         JOIN lists l ON l.id = c.list_id
         WHERE c.assignee_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM board_members bm
             WHERE bm.board_id = l.board_id AND bm.user_id = c.assignee_id
           )`,
      ],
      [
        'card_labels.card_id',
        'SELECT count(*) AS n FROM card_labels WHERE card_id NOT IN (SELECT id FROM cards)',
      ],
      [
        'card_labels.label_id',
        'SELECT count(*) AS n FROM card_labels WHERE label_id NOT IN (SELECT id FROM labels)',
      ],
      [
        'checklists.card_id',
        'SELECT count(*) AS n FROM checklists WHERE card_id NOT IN (SELECT id FROM cards)',
      ],
      [
        'checklist_items.card_id',
        'SELECT count(*) AS n FROM checklist_items WHERE card_id NOT IN (SELECT id FROM cards)',
      ],
      [
        'checklist_items.checklist_id',
        'SELECT count(*) AS n FROM checklist_items WHERE checklist_id IS NOT NULL AND checklist_id NOT IN (SELECT id FROM checklists)',
      ],
      [
        'comments.card_id',
        'SELECT count(*) AS n FROM comments WHERE card_id NOT IN (SELECT id FROM cards)',
      ],
      [
        'attachments.card_id',
        'SELECT count(*) AS n FROM attachments WHERE card_id NOT IN (SELECT id FROM cards)',
      ],
      [
        'cards.cover_attachment_id',
        'SELECT count(*) AS n FROM cards WHERE cover_attachment_id IS NOT NULL AND cover_attachment_id NOT IN (SELECT id FROM attachments)',
      ],
    ];
    for (const [name, query] of checks) {
      expect(sqlite.prepare(query).get(), name).toEqual({ n: 0 });
    }
    if (checkForeignKeys) {
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    }
  };

  return {
    sqlite,
    database,
    bucket,
    request,
    me,
    createBoard,
    createList,
    createCard,
    addMember,
    createLabel,
    uploadAttachment,
    assertNoOrphans,
    close: () => sqlite.close(),
  };
}

async function populateCard(
  h: Harness,
  opts: {
    owner: string;
    member: string;
    memberId: string;
    ownerId: string;
    cardId: string;
    labelId: string;
  },
) {
  const { owner, member, memberId, ownerId, cardId, labelId } = opts;
  expect(
    (
      await h.request(
        owner,
        `/api/cards/${cardId}`,
        jsonRequest('PATCH', { assigneeId: memberId }),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.request(owner, `/api/cards/${cardId}/members/${ownerId}`, {
        method: 'PUT',
      })
    ).status,
  ).toBe(204);
  expect(
    (
      await h.request(owner, `/api/cards/${cardId}/labels/${labelId}`, {
        method: 'PUT',
      })
    ).status,
  ).toBe(204);
  const group = await readJson<ChecklistGroup>(
    await h.request(
      owner,
      `/api/cards/${cardId}/checklists`,
      jsonRequest('POST', { title: 'Checklist group' }),
    ),
  );
  const groupedItem = await readJson<ChecklistItem>(
    await h.request(
      owner,
      `/api/cards/${cardId}/checklist`,
      jsonRequest('POST', { title: 'Grouped task', checklistId: group.id }),
    ),
  );
  const ungroupedItem = await readJson<ChecklistItem>(
    await h.request(
      owner,
      `/api/cards/${cardId}/checklist`,
      jsonRequest('POST', { title: 'Legacy ungrouped task' }),
    ),
  );
  const ownerComment = await readJson<Comment>(
    await h.request(
      owner,
      `/api/cards/${cardId}/comments`,
      jsonRequest('POST', { body: 'Owner comment' }),
    ),
  );
  const memberComment = await readJson<Comment>(
    await h.request(
      member,
      `/api/cards/${cardId}/comments`,
      jsonRequest('POST', { body: 'Member comment' }),
    ),
  );
  const cover = await h.uploadAttachment(
    owner,
    cardId,
    'cover.png',
    pngBytes,
    'image/png',
  );
  expect(
    (
      await h.request(
        owner,
        `/api/cards/${cardId}`,
        jsonRequest('PATCH', { coverAttachmentId: cover.id }),
      )
    ).status,
  ).toBe(200);
  const memberFile = await h.uploadAttachment(
    member,
    cardId,
    'spec.txt',
    'spec',
    'text/plain',
  );
  return {
    group,
    groupedItem,
    ungroupedItem,
    ownerComment,
    memberComment,
    cover,
    memberFile,
  };
}

describe('Deletion cascade audit regressions', () => {
  const owner = 'owner@example.invalid';
  const member = 'member@example.invalid';
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.close();
    harness = undefined;
  });

  describe('board member removal', () => {
    it('promotes a remaining assignee into legacy cards.assignee_id across active and archived cards while leaving sibling boards and authorship intact', async () => {
      harness = createHarness(true);
      const h = harness;
      const ownerUser = await h.me(owner);

      const boardA = await h.createBoard(owner, 'Board A');
      const peer = await h.addMember(owner, boardA.id, member);
      const listA = await h.createList(owner, boardA.id, 'Todo');
      const labelA = await h.createLabel(owner, boardA.id, 'P1', '#e53e3e');

      const sharedActive = await h.createCard(owner, listA.id, 'Shared active');
      const sharedArchived = await h.createCard(
        owner,
        listA.id,
        'Shared archived',
      );
      const soloMemberCard = await h.createCard(owner, listA.id, 'Solo member');

      const activeData = await populateCard(h, {
        owner,
        member,
        memberId: peer.id,
        ownerId: ownerUser.id,
        cardId: sharedActive.id,
        labelId: labelA.id,
      });
      await populateCard(h, {
        owner,
        member,
        memberId: peer.id,
        ownerId: ownerUser.id,
        cardId: sharedArchived.id,
        labelId: labelA.id,
      });

      // Pin legacy cards.assignee_id explicitly to the member being removed on both multi-assignee cards.
      h.sqlite
        .prepare('UPDATE cards SET assignee_id = ? WHERE id IN (?, ?)')
        .run(peer.id, sharedActive.id, sharedArchived.id);
      expect(
        (
          await h.request(
            owner,
            `/api/cards/${sharedArchived.id}`,
            jsonRequest('PATCH', { archived: true }),
          )
        ).status,
      ).toBe(204);
      expect(
        (
          await h.request(
            owner,
            `/api/cards/${soloMemberCard.id}`,
            jsonRequest('PATCH', { assigneeId: peer.id }),
          )
        ).status,
      ).toBe(200);

      // Sibling board where the same member is also assigned must remain untouched.
      const boardB = await h.createBoard(owner, 'Board B');
      await h.addMember(owner, boardB.id, member);
      const listB = await h.createList(owner, boardB.id, 'Sibling');
      const siblingCard = await h.createCard(owner, listB.id, 'Sibling card');
      expect(
        (
          await h.request(
            owner,
            `/api/cards/${siblingCard.id}`,
            jsonRequest('PATCH', { assigneeId: peer.id }),
          )
        ).status,
      ).toBe(200);

      const res = await h.request(
        owner,
        `/api/boards/${boardA.id}/members/${peer.id}`,
        { method: 'DELETE' },
      );
      expect(res.status).toBe(204);

      // Both multi-assignee cards promote owner into legacy cards.assignee_id.
      expect(
        h.sqlite
          .prepare('SELECT assignee_id FROM cards WHERE id = ?')
          .get(sharedActive.id),
      ).toEqual({ assignee_id: ownerUser.id });
      expect(
        h.sqlite
          .prepare('SELECT assignee_id FROM cards WHERE id = ?')
          .get(sharedArchived.id),
      ).toEqual({ assignee_id: ownerUser.id });
      expect(
        h.sqlite
          .prepare('SELECT assignee_id FROM cards WHERE id = ?')
          .get(soloMemberCard.id),
      ).toEqual({ assignee_id: null });

      // API reads expose consistent assigneeId, assigneeIds, and badges.
      const detail = await readJson<CardDetail>(
        await h.request(owner, `/api/cards/${sharedActive.id}`),
      );
      expect(detail.assigneeId).toBe(ownerUser.id);
      expect(detail.assigneeIds).toEqual([ownerUser.id]);
      expect(detail.comments.map((c) => c.id)).toContain(
        activeData.memberComment.id,
      );
      expect(detail.attachments.map((a) => a.id)).toContain(
        activeData.memberFile.id,
      );

      const boardDetail = await readJson<BoardDetail>(
        await h.request(owner, `/api/boards/${boardA.id}`),
      );
      const boardCard = boardDetail.lists[0].cards.find(
        (c) => c.id === sharedActive.id,
      );
      expect(boardCard?.assigneeId).toBe(ownerUser.id);
      expect(boardCard?.assigneeIds).toEqual([ownerUser.id]);
      expect(boardCard?.badges?.assigneeEmail).toBe(owner);
      expect(boardCard?.badges?.assignees).toEqual([
        { id: ownerUser.id, email: owner },
      ]);

      // Sibling board membership and assignment are completely untouched.
      const siblingDetail = await readJson<CardDetail>(
        await h.request(owner, `/api/cards/${siblingCard.id}`),
      );
      expect(siblingDetail.assigneeId).toBe(peer.id);
      expect(siblingDetail.assigneeIds).toEqual([peer.id]);

      h.assertNoOrphans(true);
    });

    it('rejects self-leave with 404 when the board is concurrently archived without mutating memberships or assignments', async () => {
      harness = createHarness(true);
      const h = harness;
      const board = await h.createBoard(owner, 'Archive Race');
      const peer = await h.addMember(owner, board.id, member);
      const list = await h.createList(owner, board.id, 'Todo');
      const card = await h.createCard(owner, list.id, 'Assigned');
      expect(
        (
          await h.request(
            owner,
            `/api/cards/${card.id}`,
            jsonRequest('PATCH', { assigneeId: peer.id }),
          )
        ).status,
      ).toBe(200);

      const originalBatch = h.database.batch.bind(h.database);
      let raced = false;
      const spy = vi
        .spyOn(h.database, 'batch')
        .mockImplementation(async (statements) => {
          if (!raced) {
            raced = true;
            h.sqlite
              .prepare(
                "UPDATE boards SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
              )
              .run(board.id);
          }
          return originalBatch(statements);
        });
      try {
        const res = await h.request(
          member,
          `/api/boards/${board.id}/members/${peer.id}`,
          { method: 'DELETE' },
        );
        expect(raced).toBe(true);
        expect(res.status).toBe(404);
      } finally {
        spy.mockRestore();
      }

      // Membership and assignment remain untouched.
      expect(
        h.sqlite
          .prepare(
            'SELECT role FROM board_members WHERE board_id = ? AND user_id = ?',
          )
          .get(board.id, peer.id),
      ).toEqual({ role: 'member' });
      expect(
        h.sqlite
          .prepare('SELECT assignee_id FROM cards WHERE id = ?')
          .get(card.id),
      ).toEqual({ assignee_id: peer.id });
      expect(
        h.sqlite
          .prepare(
            'SELECT user_id FROM card_members WHERE card_id = ? AND user_id = ?',
          )
          .get(card.id, peer.id),
      ).toEqual({ user_id: peer.id });
      h.assertNoOrphans(true);
    });

    it('preserves assignments when the last owner is blocked from leaving', async () => {
      harness = createHarness(true);
      const h = harness;
      const ownerUser = await h.me(owner);
      const board = await h.createBoard(owner, 'Solo Owner');
      const list = await h.createList(owner, board.id, 'Todo');
      const card = await h.createCard(owner, list.id, 'Owned card');
      expect(
        (
          await h.request(
            owner,
            `/api/cards/${card.id}`,
            jsonRequest('PATCH', { assigneeId: ownerUser.id }),
          )
        ).status,
      ).toBe(200);

      const res = await h.request(
        owner,
        `/api/boards/${board.id}/members/${ownerUser.id}`,
        { method: 'DELETE' },
      );
      expect(res.status).toBe(409);

      expect(
        h.sqlite
          .prepare('SELECT assignee_id FROM cards WHERE id = ?')
          .get(card.id),
      ).toEqual({ assignee_id: ownerUser.id });
      expect(
        h.sqlite
          .prepare('SELECT user_id FROM card_members WHERE card_id = ?')
          .all(card.id),
      ).toEqual([{ user_id: ownerUser.id }]);
      h.assertNoOrphans(true);
    });
  });

  describe('label deletion', () => {
    it.each([true, false])(
      'explicitly deletes card_labels links across active and archived cards while leaving sibling labels and boards intact (foreignKeys=%s)',
      async (foreignKeys) => {
        harness = createHarness(foreignKeys);
        const h = harness;
        const boardA = await h.createBoard(owner, 'Board A');
        const listA = await h.createList(owner, boardA.id, 'Todo');
        const targetLabel = await h.createLabel(owner, boardA.id, 'Bug', '#e53e3e');
        const siblingLabel = await h.createLabel(
          owner,
          boardA.id,
          'Keep',
          '#38a169',
        );
        const activeCard = await h.createCard(owner, listA.id, 'Active card');
        const archivedCard = await h.createCard(
          owner,
          listA.id,
          'Archived card',
        );
        const siblingCard = await h.createCard(owner, listA.id, 'Sibling card');

        for (const [cardId, labelId] of [
          [activeCard.id, targetLabel.id],
          [activeCard.id, siblingLabel.id],
          [archivedCard.id, targetLabel.id],
          [siblingCard.id, siblingLabel.id],
        ] as const) {
          expect(
            (
              await h.request(
                owner,
                `/api/cards/${cardId}/labels/${labelId}`,
                { method: 'PUT' },
              )
            ).status,
          ).toBe(204);
        }
        expect(
          (
            await h.request(
              owner,
              `/api/cards/${archivedCard.id}`,
              jsonRequest('PATCH', { archived: true }),
            )
          ).status,
        ).toBe(204);

        const boardB = await h.createBoard(owner, 'Board B');
        const listB = await h.createList(owner, boardB.id, 'Other');
        const otherLabel = await h.createLabel(
          owner,
          boardB.id,
          'Other',
          '#3182ce',
        );
        const otherCard = await h.createCard(owner, listB.id, 'Other card');
        expect(
          (
            await h.request(
              owner,
              `/api/cards/${otherCard.id}/labels/${otherLabel.id}`,
              { method: 'PUT' },
            )
          ).status,
        ).toBe(204);

        expect(
          (
            await h.request(owner, `/api/labels/${targetLabel.id}`, {
              method: 'DELETE',
            })
          ).status,
        ).toBe(204);

        // Deleted label and all its card_labels links are gone (even when FK cascades are off).
        expect(
          h.sqlite
            .prepare('SELECT id FROM labels WHERE id = ?')
            .get(targetLabel.id),
        ).toBeUndefined();
        expect(
          h.sqlite
            .prepare('SELECT card_id FROM card_labels WHERE label_id = ?')
            .all(targetLabel.id),
        ).toEqual([]);

        // Sibling labels, cards, and boards remain intact.
        expect(
          h.sqlite
            .prepare('SELECT card_id, label_id FROM card_labels ORDER BY card_id')
            .all(),
        ).toEqual(
          [
            { card_id: activeCard.id, label_id: siblingLabel.id },
            { card_id: siblingCard.id, label_id: siblingLabel.id },
            { card_id: otherCard.id, label_id: otherLabel.id },
          ].sort((a, b) => (a.card_id < b.card_id ? -1 : a.card_id > b.card_id ? 1 : 0)),
        );
        expect(
          h.sqlite
            .prepare('SELECT count(*) AS n FROM cards')
            .get(),
        ).toEqual({ n: 4 });

        h.assertNoOrphans(foreignKeys);
      },
    );

    it.each(['removed member', 'archived board'] as const)(
      'blocks DELETE /api/labels/:id when %s happens concurrently between lookup and write',
      async (cause) => {
        harness = createHarness(true);
        const h = harness;
        const board = await h.createBoard(owner, 'Race Labels');
        const peer = await h.addMember(owner, board.id, member);
        const list = await h.createList(owner, board.id, 'Todo');
        const card = await h.createCard(owner, list.id, 'Card');
        const label = await h.createLabel(owner, board.id, 'Tag', '#dd6b20');
        expect(
          (
            await h.request(
              owner,
              `/api/cards/${card.id}/labels/${label.id}`,
              { method: 'PUT' },
            )
          ).status,
        ).toBe(204);

        const originalBatch = h.database.batch.bind(h.database);
        let raced = false;
        const spy = vi
          .spyOn(h.database, 'batch')
          .mockImplementation(async (statements) => {
            if (!raced) {
              raced = true;
              if (cause === 'removed member') {
                h.sqlite
                  .prepare(
                    'DELETE FROM board_members WHERE board_id = ? AND user_id = ?',
                  )
                  .run(board.id, peer.id);
              } else {
                h.sqlite
                  .prepare(
                    "UPDATE boards SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
                  )
                  .run(board.id);
              }
            }
            return originalBatch(statements);
          });
        try {
          const res = await h.request(member, `/api/labels/${label.id}`, {
            method: 'DELETE',
          });
          expect(raced).toBe(true);
          expect(res.status).toBe(404);
        } finally {
          spy.mockRestore();
        }

        expect(
          h.sqlite.prepare('SELECT id FROM labels WHERE id = ?').get(label.id),
        ).toEqual({ id: label.id });
        expect(
          h.sqlite
            .prepare(
              'SELECT card_id, label_id FROM card_labels WHERE label_id = ?',
            )
            .all(label.id),
        ).toEqual([{ card_id: card.id, label_id: label.id }]);
        h.assertNoOrphans(true);
      },
    );
  });

  describe('card and checklist deletion', () => {
    it.each([true, false])(
      'explicitly deletes every dependent card row type while leaving sibling cards, lists, labels, and boards untouched (foreignKeys=%s)',
      async (foreignKeys) => {
        harness = createHarness(foreignKeys);
        const h = harness;
        const ownerUser = await h.me(owner);

        const boardA = await h.createBoard(owner, 'Board A');
        const peer = await h.addMember(owner, boardA.id, member);
        const listA1 = await h.createList(owner, boardA.id, 'List 1');
        const listA2 = await h.createList(owner, boardA.id, 'List 2');
        const labelA = await h.createLabel(owner, boardA.id, 'Core', '#3182ce');

        const targetCard = await h.createCard(owner, listA1.id, 'Delete me');
        const siblingCard = await h.createCard(owner, listA1.id, 'Keep same list');
        const otherListCard = await h.createCard(
          owner,
          listA2.id,
          'Keep other list',
        );

        await populateCard(h, {
          owner,
          member,
          memberId: peer.id,
          ownerId: ownerUser.id,
          cardId: targetCard.id,
          labelId: labelA.id,
        });
        await populateCard(h, {
          owner,
          member,
          memberId: peer.id,
          ownerId: ownerUser.id,
          cardId: siblingCard.id,
          labelId: labelA.id,
        });
        await populateCard(h, {
          owner,
          member,
          memberId: peer.id,
          ownerId: ownerUser.id,
          cardId: otherListCard.id,
          labelId: labelA.id,
        });

        const boardB = await h.createBoard(owner, 'Board B');
        await h.addMember(owner, boardB.id, member);
        const listB = await h.createList(owner, boardB.id, 'Board B list');
        const labelB = await h.createLabel(owner, boardB.id, 'Other', '#805ad5');
        const boardBCard = await h.createCard(owner, listB.id, 'Board B card');
        await populateCard(h, {
          owner,
          member,
          memberId: peer.id,
          ownerId: ownerUser.id,
          cardId: boardBCard.id,
          labelId: labelB.id,
        });

        expect(
          (
            await h.request(owner, `/api/cards/${targetCard.id}`, {
              method: 'DELETE',
            })
          ).status,
        ).toBe(204);

        // Target card and all 6 dependent row types are completely removed.
        expect(
          h.sqlite
            .prepare('SELECT id FROM cards WHERE id = ?')
            .get(targetCard.id),
        ).toBeUndefined();
        for (const table of [
          'card_members',
          'card_labels',
          'checklists',
          'checklist_items',
          'comments',
          'attachments',
        ] as const) {
          expect(
            h.sqlite
              .prepare(`SELECT count(*) AS n FROM ${table} WHERE card_id = ?`)
              .get(targetCard.id),
            table,
          ).toEqual({ n: 0 });
        }

        // All 3 sibling cards keep every single dependent row intact.
        for (const survivorId of [
          siblingCard.id,
          otherListCard.id,
          boardBCard.id,
        ]) {
          expect(
            h.sqlite
              .prepare('SELECT count(*) AS n FROM card_members WHERE card_id = ?')
              .get(survivorId),
          ).toEqual({ n: 2 });
          expect(
            h.sqlite
              .prepare('SELECT count(*) AS n FROM card_labels WHERE card_id = ?')
              .get(survivorId),
          ).toEqual({ n: 1 });
          expect(
            h.sqlite
              .prepare('SELECT count(*) AS n FROM checklists WHERE card_id = ?')
              .get(survivorId),
          ).toEqual({ n: 1 });
          expect(
            h.sqlite
              .prepare(
                'SELECT count(*) AS n FROM checklist_items WHERE card_id = ?',
              )
              .get(survivorId),
          ).toEqual({ n: 2 });
          expect(
            h.sqlite
              .prepare('SELECT count(*) AS n FROM comments WHERE card_id = ?')
              .get(survivorId),
          ).toEqual({ n: 2 });
          expect(
            h.sqlite
              .prepare('SELECT count(*) AS n FROM attachments WHERE card_id = ?')
              .get(survivorId),
          ).toEqual({ n: 2 });
        }

        // Board labels and memberships remain untouched.
        expect(
          h.sqlite
            .prepare('SELECT id FROM labels WHERE board_id = ?')
            .all(boardA.id),
        ).toEqual([{ id: labelA.id }]);
        expect(
          h.sqlite
            .prepare('SELECT count(*) AS n FROM board_members WHERE board_id = ?')
            .get(boardA.id),
        ).toEqual({ n: 2 });

        h.assertNoOrphans(foreignKeys);
      },
    );

    it.each([true, false])(
      'explicitly deletes checklist items belonging to a deleted checklist group without touching sibling groups or ungrouped items (foreignKeys=%s)',
      async (foreignKeys) => {
        harness = createHarness(foreignKeys);
        const h = harness;
        const board = await h.createBoard(owner, 'Checklists');
        const list = await h.createList(owner, board.id, 'Todo');
        const card = await h.createCard(owner, list.id, 'Tasks');

        const group1 = await readJson<ChecklistGroup>(
          await h.request(
            owner,
            `/api/cards/${card.id}/checklists`,
            jsonRequest('POST', { title: 'Delete group' }),
          ),
        );
        const group2 = await readJson<ChecklistGroup>(
          await h.request(
            owner,
            `/api/cards/${card.id}/checklists`,
            jsonRequest('POST', { title: 'Keep group' }),
          ),
        );
        await h.request(
          owner,
          `/api/cards/${card.id}/checklist`,
          jsonRequest('POST', { title: 'G1 item 1', checklistId: group1.id }),
        );
        await h.request(
          owner,
          `/api/cards/${card.id}/checklist`,
          jsonRequest('POST', { title: 'G1 item 2', checklistId: group1.id }),
        );
        const keepGrouped = await readJson<ChecklistItem>(
          await h.request(
            owner,
            `/api/cards/${card.id}/checklist`,
            jsonRequest('POST', { title: 'G2 item', checklistId: group2.id }),
          ),
        );
        const keepUngrouped = await readJson<ChecklistItem>(
          await h.request(
            owner,
            `/api/cards/${card.id}/checklist`,
            jsonRequest('POST', { title: 'Legacy item' }),
          ),
        );

        expect(
          (
            await h.request(owner, `/api/checklists/${group1.id}`, {
              method: 'DELETE',
            })
          ).status,
        ).toBe(204);

        expect(
          h.sqlite
            .prepare('SELECT id FROM checklists WHERE card_id = ?')
            .all(card.id),
        ).toEqual([{ id: group2.id }]);
        expect(
          h.sqlite
            .prepare(
              'SELECT id FROM checklist_items WHERE card_id = ? ORDER BY position',
            )
            .all(card.id),
        ).toEqual([{ id: keepGrouped.id }, { id: keepUngrouped.id }]);

        h.assertNoOrphans(foreignKeys);
      },
    );

    it.each(['removed member', 'archived card'] as const)(
      'blocks DELETE /api/checklists/:id when %s happens concurrently between lookup and write',
      async (cause) => {
        harness = createHarness(true);
        const h = harness;
        const board = await h.createBoard(owner, 'Race Checklists');
        const peer = await h.addMember(owner, board.id, member);
        const list = await h.createList(owner, board.id, 'Todo');
        const card = await h.createCard(owner, list.id, 'Card');
        const group = await readJson<ChecklistGroup>(
          await h.request(
            owner,
            `/api/cards/${card.id}/checklists`,
            jsonRequest('POST', { title: 'Group' }),
          ),
        );
        const item = await readJson<ChecklistItem>(
          await h.request(
            owner,
            `/api/cards/${card.id}/checklist`,
            jsonRequest('POST', { title: 'Step', checklistId: group.id }),
          ),
        );

        const originalBatch = h.database.batch.bind(h.database);
        let raced = false;
        const spy = vi
          .spyOn(h.database, 'batch')
          .mockImplementation(async (statements) => {
            if (!raced) {
              raced = true;
              if (cause === 'removed member') {
                h.sqlite
                  .prepare(
                    'DELETE FROM board_members WHERE board_id = ? AND user_id = ?',
                  )
                  .run(board.id, peer.id);
              } else {
                h.sqlite
                  .prepare(
                    "UPDATE cards SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
                  )
                  .run(card.id);
              }
            }
            return originalBatch(statements);
          });
        try {
          const res = await h.request(member, `/api/checklists/${group.id}`, {
            method: 'DELETE',
          });
          expect(raced).toBe(true);
          expect(res.status).toBe(404);
        } finally {
          spy.mockRestore();
        }

        expect(
          h.sqlite
            .prepare('SELECT id FROM checklists WHERE id = ?')
            .get(group.id),
        ).toEqual({ id: group.id });
        expect(
          h.sqlite
            .prepare('SELECT id FROM checklist_items WHERE id = ?')
            .get(item.id),
        ).toEqual({ id: item.id });
        h.assertNoOrphans(true);
      },
    );
  });

  describe('list and board cascades (archive-only API + storage cascade)', () => {
    it('confirms lists and boards have no HTTP DELETE routes and proves storage-level cascades leave zero orphans while preserving siblings and users', async () => {
      harness = createHarness(true);
      const h = harness;
      const ownerUser = await h.me(owner);

      const boardA = await h.createBoard(owner, 'Board A');
      const peer = await h.addMember(owner, boardA.id, member);
      const listA1 = await h.createList(owner, boardA.id, 'List A1');
      const listA2 = await h.createList(owner, boardA.id, 'List A2');
      const labelA = await h.createLabel(owner, boardA.id, 'Urgent', '#e53e3e');

      const a1Active = await h.createCard(owner, listA1.id, 'A1 active');
      const a1Archived = await h.createCard(owner, listA1.id, 'A1 archived');
      const a2Card = await h.createCard(owner, listA2.id, 'A2 active');

      for (const cardId of [a1Active.id, a1Archived.id, a2Card.id]) {
        await populateCard(h, {
          owner,
          member,
          memberId: peer.id,
          ownerId: ownerUser.id,
          cardId,
          labelId: labelA.id,
        });
      }
      expect(
        (
          await h.request(
            owner,
            `/api/cards/${a1Archived.id}`,
            jsonRequest('PATCH', { archived: true }),
          )
        ).status,
      ).toBe(204);

      const boardB = await h.createBoard(owner, 'Board B');
      await h.addMember(owner, boardB.id, member);
      const listB = await h.createList(owner, boardB.id, 'List B');
      const labelB = await h.createLabel(owner, boardB.id, 'Safe', '#38a169');
      const bCard = await h.createCard(owner, listB.id, 'B active');
      await populateCard(h, {
        owner,
        member,
        memberId: peer.id,
        ownerId: ownerUser.id,
        cardId: bCard.id,
        labelId: labelB.id,
      });

      // HTTP API does not expose permanent board or list deletion (archive-only).
      expect(
        (await h.request(owner, `/api/lists/${listA1.id}`, { method: 'DELETE' }))
          .status,
      ).toBe(404);
      expect(
        (await h.request(owner, `/api/boards/${boardA.id}`, { method: 'DELETE' }))
          .status,
      ).toBe(404);

      // Storage-level list deletion cascades active and archived cards + all 6 child tables
      // while preserving List A2, Board A labels/memberships, and Board B.
      h.sqlite.prepare('DELETE FROM lists WHERE id = ?').run(listA1.id);
      expect(
        h.sqlite
          .prepare('SELECT id FROM cards WHERE id IN (?, ?)')
          .all(a1Active.id, a1Archived.id),
      ).toEqual([]);
      expect(
        h.sqlite.prepare('SELECT id FROM cards WHERE list_id = ?').all(listA2.id),
      ).toEqual([{ id: a2Card.id }]);
      expect(
        h.sqlite
          .prepare('SELECT id FROM labels WHERE board_id = ?')
          .all(boardA.id),
      ).toEqual([{ id: labelA.id }]);
      expect(
        h.sqlite
          .prepare('SELECT count(*) AS n FROM board_members WHERE board_id = ?')
          .get(boardA.id),
      ).toEqual({ n: 2 });
      h.assertNoOrphans(true);

      // Storage-level board deletion cascades every Board A table (including the last owner
      // in board_members) while leaving Board B and user accounts completely untouched.
      h.sqlite.prepare('DELETE FROM boards WHERE id = ?').run(boardA.id);
      expect(
        h.sqlite.prepare('SELECT id FROM boards').all(),
      ).toEqual([{ id: boardB.id }]);
      expect(
        h.sqlite.prepare('SELECT id FROM lists').all(),
      ).toEqual([{ id: listB.id }]);
      expect(
        h.sqlite.prepare('SELECT id FROM cards').all(),
      ).toEqual([{ id: bCard.id }]);
      expect(
        h.sqlite.prepare('SELECT id FROM labels').all(),
      ).toEqual([{ id: labelB.id }]);
      expect(
        h.sqlite
          .prepare('SELECT board_id, user_id FROM board_members ORDER BY user_id')
          .all(),
      ).toEqual(
        [
          { board_id: boardB.id, user_id: ownerUser.id },
          { board_id: boardB.id, user_id: peer.id },
        ].sort((a, b) => (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0)),
      );
      expect(
        h.sqlite.prepare('SELECT count(*) AS n FROM users').get(),
      ).toEqual({ n: 2 });
      expect(
        h.sqlite.prepare('SELECT count(*) AS n FROM card_members').get(),
      ).toEqual({ n: 2 });
      expect(
        h.sqlite.prepare('SELECT count(*) AS n FROM card_labels').get(),
      ).toEqual({ n: 1 });
      expect(
        h.sqlite.prepare('SELECT count(*) AS n FROM checklists').get(),
      ).toEqual({ n: 1 });
      expect(
        h.sqlite.prepare('SELECT count(*) AS n FROM checklist_items').get(),
      ).toEqual({ n: 2 });
      expect(
        h.sqlite.prepare('SELECT count(*) AS n FROM comments').get(),
      ).toEqual({ n: 2 });
      expect(
        h.sqlite.prepare('SELECT count(*) AS n FROM attachments').get(),
      ).toEqual({ n: 2 });
      h.assertNoOrphans(true);
    });
  });
});
