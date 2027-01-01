import { createHmac, pbkdf2Sync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ApiErrorSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_BOARD_IMPORT_BYTES,
  exceedsJsonDepth,
  type Attachment,
  type Board,
  type BoardImportResult,
  type BoardImportV1,
  type Card,
  type ChecklistGroup,
  type ChecklistItem,
  type Comment,
  type Label,
  type List,
} from '@tact/shared';
import type { Env } from '../apps/api/src/env';
import app from '../apps/api/src/index';
import { runExportVerifier } from './run-export-verifier';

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

const D1_MAX_BOUND_PARAMS = 100;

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

let failOnSql: RegExp | undefined;
let failedSqlCount = 0;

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

  private assertLimits() {
    if (this.params.length > D1_MAX_BOUND_PARAMS) {
      throw new Error(
        `D1_ERROR: too many SQL variables (${this.params.length} > ${D1_MAX_BOUND_PARAMS})`,
      );
    }
    if (failOnSql && failOnSql.test(this.sql)) {
      failedSqlCount++;
      throw new Error(`Injected mid-import failure on: ${this.sql.slice(0, 48)}`);
    }
  }

  async first<T = Row>(columnName?: string): Promise<T | null> {
    this.assertLimits();
    const row = this.sqlite.prepare(this.sql).get(...this.params) as Row | undefined;
    if (!row) return null;
    if (columnName !== undefined) return (row[columnName] as T | null) ?? null;
    return row as unknown as T;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    this.assertLimits();
    const statement = this.sqlite.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement.all(...this.params) as unknown as T[];
  }

  async all<T = Row>(): Promise<TestD1Result<T>> {
    return this.executeAll<T>();
  }

  async run<T = Row>(): Promise<TestD1Result<T>> {
    this.assertLimits();
    const { changes, lastInsertRowid } = this.sqlite.prepare(this.sql).run(...this.params);
    return {
      results: [],
      success: true,
      meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) },
    };
  }

  executeAll<T = Row>(): TestD1Result<T> {
    this.assertLimits();
    const statement = this.sqlite.prepare(this.sql);
    if (!returnsRows(this.sql)) {
      const { changes, lastInsertRowid } = statement.run(...this.params);
      return {
        results: [],
        success: true,
        meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) },
      };
    }
    const rows = statement.all(...this.params) as unknown as T[];
    return {
      results: rows,
      success: true,
      meta: { changes: 0, last_row_id: 0 },
    };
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

class MemoryR2Bucket {
  readonly objects = new Map<string, { body: Uint8Array; customMetadata?: Record<string, string> }>();

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob,
    options?: { customMetadata?: Record<string, string> },
  ) {
    const body = new Uint8Array(await new Response(value as BodyInit).arrayBuffer());
    this.objects.set(key, { body, customMetadata: options?.customMetadata });
  }

  async get(key: string) {
    const entry = this.objects.get(key);
    if (!entry) return null;
    return {
      size: entry.body.byteLength,
      customMetadata: entry.customMetadata,
      body: new Response(entry.body.slice()).body,
    };
  }

  async delete(keys: string | string[]) {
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

const ALL_TABLES = [
  'users',
  'boards',
  'board_members',
  'lists',
  'cards',
  'card_members',
  'labels',
  'card_labels',
  'checklists',
  'checklist_items',
  'comments',
  'attachments',
  'pending_file_deletes',
] as const;

let sqlite: DatabaseSync;
let database: Env['DB'];
let r2: MemoryR2Bucket;

function createSqlite(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const sql of migrationSql) {
    db.exec(sql);
  }
  return db;
}

function tableCounts(db: DatabaseSync): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of ALL_TABLES) {
    const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number };
    counts[table] = row.n;
  }
  return counts;
}

function devEnv(email: string): Env {
  return {
    APP_ENV: 'development',
    DEV_USER_EMAIL: email,
    DB: database,
    ATTACHMENTS: r2 as unknown as Env['ATTACHMENTS'],
  };
}

function request(email: string, path: string, init?: RequestInit): Promise<Response> {
  return Promise.resolve(
    app.fetch(new Request(`http://localhost${path}`, init), devEnv(email)),
  );
}

function jsonRequest(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function expectError(
  response: Response,
  status: number,
  code: string,
  message?: string,
) {
  expect(response.status).toBe(status);
  const raw: unknown = await response.json();
  const parsed = ApiErrorSchema.safeParse(raw);
  expect(parsed.success).toBe(true);
  if (!parsed.success) throw parsed.error;
  expect(parsed.data.error.code).toBe(code);
  if (message !== undefined) {
    expect(parsed.data.error.message).toBe(message);
  }
  return parsed.data.error;
}

const ts = '2026-04-01T10:00:00.000Z';

function makeValidPayload(): BoardImportV1 {
  return {
    formatVersion: 1,
    omissions: {
      attachmentBytes: 'Metadata only. Download files separately.',
      otherMemberStars: 'Only the requesting member’s star is included.',
      userAccounts: 'Private account metadata is excluded. Uploaders are referenced by user ID.',
    },
    id: 'board-1',
    title: 'Imported Board',
    description: 'Board description',
    role: 'owner',
    starred: true,
    createdAt: ts,
    updatedAt: ts,
    archivedAt: null,
    archived: false,
    members: [
      { id: 'u-owner', email: 'owner@example.invalid', role: 'owner', createdAt: ts },
      { id: 'u-peer', email: 'peer@example.invalid', role: 'member', createdAt: ts },
    ],
    availableLabels: [
      { id: 'lbl-1', boardId: 'board-1', name: 'Urgent', color: '#f87462' },
    ],
    lists: [
      {
        id: 'list-1',
        boardId: 'board-1',
        title: 'Todo',
        position: 1024,
        createdAt: ts,
        updatedAt: ts,
        archivedAt: null,
        archived: false,
        cards: [
          {
            id: 'card-1',
            listId: 'list-1',
            title: 'First card',
            description: 'Details',
            position: 1024,
            createdAt: ts,
            updatedAt: ts,
            archivedAt: null,
            archived: false,
            completed: false,
            startDate: '2026-04-02',
            dueDate: '2026-04-10',
            coverColor: '#355e4b',
            coverAttachmentId: 'att-1',
            assigneeId: 'u-owner',
            assigneeIds: ['u-owner', 'u-peer'],
            cardMemberIds: ['u-owner', 'u-peer'],
            badges: {
              total: 2,
              done: 1,
              comments: 1,
              attachments: 1,
              assigneeEmail: 'owner@example.invalid',
              assignees: [
                { id: 'u-owner', email: 'owner@example.invalid' },
                { id: 'u-peer', email: 'peer@example.invalid' },
              ],
              labels: [
                { id: 'lbl-1', boardId: 'board-1', name: 'Urgent', color: '#f87462' },
              ],
            },
            checklists: [
              { id: 'grp-1', cardId: 'card-1', title: 'Checklist', position: 1 },
            ],
            checklist: [
              { id: 'item-1', cardId: 'card-1', checklistId: 'grp-1', title: 'Done step', completed: true, position: 1 },
              { id: 'item-2', cardId: 'card-1', checklistId: null, title: 'Ungrouped step', completed: false, position: 2 },
            ],
            comments: [
              {
                id: 'com-1',
                cardId: 'card-1',
                userId: 'u-former',
                email: 'former@example.invalid',
                body: 'Former member note',
                createdAt: ts,
                updatedAt: null,
              },
            ],
            attachments: [
              {
                id: 'att-1',
                cardId: 'card-1',
                userId: 'u-owner',
                filename: 'spec.txt',
                contentType: 'text/plain',
                size: 16,
                createdAt: ts,
                objectKey: 'cards/card-1/att-1',
                url: '/api/attachments/att-1/download',
              },
            ],
          },
        ],
      },
    ],
  };
}

function clonePayload<T>(value: T): T {
  return structuredClone(value);
}

beforeEach(() => {
  sqlite = createSqlite();
  database = new TestD1Database(sqlite) as unknown as Env['DB'];
  r2 = new MemoryR2Bucket();
  failOnSql = undefined;
  failedSqlCount = 0;
});

afterEach(() => {
  failOnSql = undefined;
  sqlite.close();
});

describe('JSON nesting depth scanner', () => {
  it('enforces depth limits without false positives on strings with braces or escapes', () => {
    expect(exceedsJsonDepth('{"a":"[[[[[[[[[[[[[[[[[[[[[[[[[["}', 4)).toBe(false);
    expect(exceedsJsonDepth('{"a":"\\\\\\"{{{{{{{{{{{{{{{{{{{{{"}', 4)).toBe(false);
    expect(exceedsJsonDepth('['.repeat(16) + ']'.repeat(16), 16)).toBe(false);
    expect(exceedsJsonDepth('['.repeat(17) + ']'.repeat(17), 16)).toBe(true);
    expect(exceedsJsonDepth('{"a":'.repeat(50_000) + '1' + '}'.repeat(50_000), 20)).toBe(true);
  });

  it('rejects deeply nested JSON on regular API routes before JSON.parse', async () => {
    const deep = '{"a":'.repeat(25) + '1' + '}'.repeat(25);
    const res = await request('owner@example.invalid', '/api/boards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: deep,
    });
    await expectError(res, 400, 'VALIDATION_ERROR', 'JSON nesting exceeds maximum depth.');
  });
});

describe('POST /api/boards/import — round-trip fidelity', () => {
  it('round-trips a full v1 export preserving archive states, Unicode, assignments, checklists, comments, and timestamps', async () => {
    const owner = 'owner@example.invalid';
    const peer = 'peer@example.invalid';
    const former = 'former@example.invalid';

    const board = await readJson<Board>(
      await request(owner, '/api/boards', jsonRequest('POST', { title: 'Příprava vydání', description: 'Žluťoučký kůň' })),
    );
    expect((await request(owner, `/api/boards/${board.id}/star`, jsonRequest('PATCH', { starred: true }))).status).toBe(200);
    const peerMember = await readJson<{ id: string }>(
      await request(owner, `/api/boards/${board.id}/members`, jsonRequest('POST', { email: peer, role: 'member' })),
    );
    const formerMember = await readJson<{ id: string }>(
      await request(owner, `/api/boards/${board.id}/members`, jsonRequest('POST', { email: former, role: 'member' })),
    );

    const usedLabel = await readJson<Label>(
      await request(owner, `/api/boards/${board.id}/labels`, jsonRequest('POST', { name: 'Urgent', color: '#f87462' })),
    );
    const unusedLabel = await readJson<Label>(
      await request(owner, `/api/boards/${board.id}/labels`, jsonRequest('POST', { name: 'Later', color: '#355e4b' })),
    );

    const activeList = await readJson<List>(
      await request(owner, `/api/boards/${board.id}/lists`, jsonRequest('POST', { title: 'Nápady' })),
    );
    const archivedList = await readJson<List>(
      await request(owner, `/api/boards/${board.id}/lists`, jsonRequest('POST', { title: 'Archiv' })),
    );
    const emptyList = await readJson<List>(
      await request(owner, `/api/boards/${board.id}/lists`, jsonRequest('POST', { title: 'Prázdný' })),
    );

    const richCard = await readJson<Card>(
      await request(owner, `/api/lists/${activeList.id}/cards`, jsonRequest('POST', { title: 'Hlavní karta', description: 'Popis\n**markdown**' })),
    );
    const archivedCard = await readJson<Card>(
      await request(owner, `/api/lists/${activeList.id}/cards`, jsonRequest('POST', { title: 'Archivovaná karta' })),
    );
    const activeInArchivedList = await readJson<Card>(
      await request(owner, `/api/lists/${archivedList.id}/cards`, jsonRequest('POST', { title: 'Aktivní v archivu' })),
    );

    const ownerComment = await readJson<Comment>(
      await request(owner, `/api/cards/${richCard.id}/comments`, jsonRequest('POST', { body: 'Owner poznámka' })),
    );
    const editedOwnerComment = await readJson<Comment>(
      await request(owner, `/api/comments/${ownerComment.id}`, jsonRequest('PATCH', { body: 'Owner upravená poznámka' })),
    );
    expect(editedOwnerComment.updatedAt).toBeTruthy();

    await readJson<Comment>(
      await request(former, `/api/cards/${richCard.id}/comments`, jsonRequest('POST', { body: 'Komentář bývalého člena' })),
    );
    // Remove former member after commenting to verify former-author round-trip without re-granting board access.
    expect((await request(owner, `/api/boards/${board.id}/members/${formerMember.id}`, { method: 'DELETE' })).status).toBe(204);

    // Dual-written multi-member assignment on richCard; legacy-only assigneeId on activeInArchivedList.
    expect(
      (
        await request(
          owner,
          `/api/cards/${richCard.id}`,
          jsonRequest('PATCH', {
            startDate: '2026-05-01',
            dueDate: '2026-05-15',
            completed: true,
            coverColor: '#355e4b',
            assigneeId: ownerComment.userId,
          }),
        )
      ).status,
    ).toBe(200);
    expect((await request(owner, `/api/cards/${richCard.id}/members/${peerMember.id}`, { method: 'PUT' })).status).toBe(204);
    expect((await request(owner, `/api/cards/${richCard.id}/labels/${usedLabel.id}`, { method: 'PUT' })).status).toBe(204);

    sqlite.prepare('UPDATE cards SET assignee_id = ? WHERE id = ?').run(peerMember.id, activeInArchivedList.id);

    const group = await readJson<ChecklistGroup>(
      await request(owner, `/api/cards/${richCard.id}/checklists`, jsonRequest('POST', { title: 'Kontrola' })),
    );
    const doneItem = await readJson<ChecklistItem>(
      await request(owner, `/api/cards/${richCard.id}/checklist`, jsonRequest('POST', { title: 'Hotovo', checklistId: group.id })),
    );
    await readJson<ChecklistItem>(
      await request(owner, `/api/cards/${richCard.id}/checklist`, jsonRequest('POST', { title: 'Volná položka', checklistId: null })),
    );
    expect((await request(owner, `/api/checklist/${doneItem.id}`, jsonRequest('PATCH', { completed: true }))).status).toBe(200);

    // Upload a real attachment and set it as cover on richCard.
    const form = new FormData();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
    form.append('file', new File([pngBytes], 'cover.png', { type: 'image/png' }));
    const uploaded = await readJson<Attachment>(
      await request(owner, `/api/cards/${richCard.id}/attachments`, { method: 'POST', body: form }),
    );
    expect((await request(owner, `/api/cards/${richCard.id}`, jsonRequest('PATCH', { coverAttachmentId: uploaded.id }))).status).toBe(200);

    // Apply independent archive states across card, list, and board.
    expect((await request(owner, `/api/cards/${archivedCard.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    expect((await request(owner, `/api/lists/${archivedList.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);
    expect((await request(owner, `/api/boards/${board.id}`, jsonRequest('PATCH', { archived: true }))).status).toBe(204);

    const exportRes = await request(owner, `/api/boards/${board.id}/export`);
    expect(exportRes.status).toBe(200);
    const exportedText = await exportRes.text();
    expect(runExportVerifier(exportedText).status).toBe(0);
    const exported = JSON.parse(exportedText) as BoardImportV1;

    // Import into the same database.
    const importRes = await request(owner, '/api/boards/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: exportedText,
    });
    expect(importRes.status).toBe(201);
    const imported = await readJson<BoardImportResult>(importRes);
    expect(imported.id).not.toBe(board.id);
    expect(imported).toMatchObject({
      title: 'Příprava vydání',
      description: 'Žluťoučký kůň',
      role: 'owner',
      starred: true,
      archived: true,
      counts: {
        members: 2,
        labels: 2,
        lists: 3,
        cards: 3,
        checklists: 1,
        checklistItems: 2,
        comments: 2,
        omittedAttachments: 1,
      },
    });

    // Re-export the imported board and verify every field round-tripped cleanly.
    const reExportRes = await request(owner, `/api/boards/${imported.id}/export`);
    expect(reExportRes.status).toBe(200);
    const reExportText = await reExportRes.text();
    const verified = runExportVerifier(reExportText);
    expect(verified.status, verified.stderr).toBe(0);
    const roundTripped = JSON.parse(reExportText) as BoardImportV1;

    // All board/list/card/label/checklist/comment IDs are fresh and never collide with the original.
    expect(roundTripped.id).not.toBe(exported.id);
    expect(roundTripped.lists.map((l) => l.id)).not.toContain(activeList.id);
    expect(roundTripped.lists.flatMap((l) => l.cards.map((c) => c.id))).not.toContain(richCard.id);
    expect(roundTripped.availableLabels.map((l) => l.id)).not.toContain(usedLabel.id);

    // Strip generated IDs (and omitted attachment metadata) to compare full semantic round-trip.
    expect({
      formatVersion: roundTripped.formatVersion,
      title: roundTripped.title,
      description: roundTripped.description,
      role: roundTripped.role,
      starred: roundTripped.starred,
      createdAt: roundTripped.createdAt,
      updatedAt: roundTripped.updatedAt,
      archived: roundTripped.archived,
      archivedAt: roundTripped.archivedAt,
      members: roundTripped.members,
      availableLabels: roundTripped.availableLabels.map(({ name, color }) => ({ name, color })),
      lists: roundTripped.lists.map((list) => ({
        title: list.title,
        position: list.position,
        createdAt: list.createdAt,
        updatedAt: list.updatedAt,
        archived: list.archived,
        archivedAt: list.archivedAt,
        cards: list.cards.map((card) => ({
          title: card.title,
          description: card.description,
          position: card.position,
          createdAt: card.createdAt,
          updatedAt: card.updatedAt,
          archived: card.archived,
          archivedAt: card.archivedAt,
          completed: card.completed,
          startDate: card.startDate,
          dueDate: card.dueDate,
          coverColor: card.coverColor,
          coverAttachmentId: card.coverAttachmentId,
          assigneeId: card.assigneeId,
          assigneeIds: card.assigneeIds,
          cardMemberIds: card.cardMemberIds,
          badges: {
            total: card.badges.total,
            done: card.badges.done,
            comments: card.badges.comments,
            attachments: card.badges.attachments,
            assigneeEmail: card.badges.assigneeEmail,
            assignees: card.badges.assignees,
            labels: card.badges.labels.map(({ name, color }) => ({ name, color })),
          },
          checklists: card.checklists.map(({ title, position }) => ({ title, position })),
          checklist: card.checklist.map((item) => ({
            grouped: item.checklistId !== null,
            title: item.title,
            completed: item.completed,
            position: item.position,
          })),
          comments: card.comments.map(({ userId, email, body, createdAt, updatedAt }) => ({
            userId,
            email,
            body,
            createdAt,
            updatedAt,
          })),
          attachments: card.attachments,
        })),
      })),
    }).toEqual({
      formatVersion: 1,
      title: exported.title,
      description: exported.description,
      role: 'owner',
      starred: true,
      createdAt: exported.createdAt,
      updatedAt: exported.updatedAt,
      archived: true,
      archivedAt: exported.archivedAt,
      members: exported.members,
      availableLabels: [
        { name: unusedLabel.name, color: unusedLabel.color },
        { name: usedLabel.name, color: usedLabel.color },
      ],
      lists: exported.lists.map((list) => ({
        title: list.title,
        position: list.position,
        createdAt: list.createdAt,
        updatedAt: list.updatedAt,
        archived: list.archived,
        archivedAt: list.archivedAt,
        cards: list.cards.map((card) => ({
          title: card.title,
          description: card.description,
          position: card.position,
          createdAt: card.createdAt,
          updatedAt: card.updatedAt,
          archived: card.archived,
          archivedAt: card.archivedAt,
          completed: card.completed,
          startDate: card.startDate,
          dueDate: card.dueDate,
          coverColor: card.coverColor,
          coverAttachmentId: null,
          assigneeId: card.assigneeId,
          assigneeIds: card.assigneeIds,
          cardMemberIds: card.cardMemberIds,
          badges: {
            total: card.badges.total,
            done: card.badges.done,
            comments: card.badges.comments,
            attachments: 0,
            assigneeEmail: card.badges.assigneeEmail,
            assignees: card.badges.assignees,
            labels: card.badges.labels.map(({ name, color }) => ({ name, color })),
          },
          checklists: card.checklists.map(({ title, position }) => ({ title, position })),
          checklist: card.checklist.map((item) => ({
            grouped: item.checklistId !== null,
            title: item.title,
            completed: item.completed,
            position: item.position,
          })),
          comments: card.comments.map(({ userId, email, body, createdAt, updatedAt }) => ({
            userId,
            email,
            body,
            createdAt,
            updatedAt,
          })),
          attachments: [],
        })),
      })),
    });

    // Former member still cannot access the imported board, and original board & R2 blob remain untouched.
    expect((await request(former, `/api/boards/${imported.id}/export`)).status).toBe(404);
    expect(r2.objects.size).toBe(1);
    expect(sqlite.prepare('SELECT count(*) AS n FROM attachments').get()).toEqual({ n: 1 });
    expect(sqlite.prepare('SELECT count(*) AS n FROM pending_file_deletes').get()).toEqual({ n: 0 });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(emptyList.id).toBeTruthy();
  });

  it('grants ownership to an importing caller who was a member or absent in the export', async () => {
    const payload = makeValidPayload();
    // Caller is a brand-new user not listed in payload.members.
    const outsiderImport = await request('importer@example.invalid', '/api/boards/import', jsonRequest('POST', payload));
    expect(outsiderImport.status).toBe(201);
    const created = await readJson<BoardImportResult>(outsiderImport);
    expect(created.role).toBe('owner');
    expect(created.counts.members).toBe(3);

    const exported = await readJson<BoardImportV1>(
      await request('importer@example.invalid', `/api/boards/${created.id}/export`),
    );
    expect(exported.role).toBe('owner');
    expect(exported.members.find((m) => m.email === 'importer@example.invalid')?.role).toBe('owner');

    // Caller listed as member in export is promoted to owner of the newly imported board.
    const peerImport = await request('peer@example.invalid', '/api/boards/import', jsonRequest('POST', payload));
    expect(peerImport.status).toBe(201);
    const peerCreated = await readJson<BoardImportResult>(peerImport);
    expect(peerCreated.counts.members).toBe(2);
    const peerExported = await readJson<BoardImportV1>(
      await request('peer@example.invalid', `/api/boards/${peerCreated.id}/export`),
    );
    expect(peerExported.role).toBe('owner');
    expect(peerExported.members.find((m) => m.email === 'peer@example.invalid')?.role).toBe('owner');
  });

  it('imports a multi-list 60-card board within D1 bound-parameter limits', async () => {
    const payload = makeValidPayload();
    payload.lists = Array.from({ length: 5 }, (_, li) => ({
      id: `list-${li}`,
      boardId: payload.id,
      title: `List ${li}`,
      position: (li + 1) * 1024,
      createdAt: ts,
      updatedAt: ts,
      archivedAt: null,
      archived: false,
      cards: Array.from({ length: 12 }, (_, ci) => {
        const cid = `card-${li}-${ci}`;
        return {
          id: cid,
          listId: `list-${li}`,
          title: `Card ${li}-${ci}`,
          description: '',
          position: (ci + 1) * 1024,
          createdAt: ts,
          updatedAt: ts,
          archivedAt: null,
          archived: false,
          completed: ci % 2 === 0,
          startDate: null,
          dueDate: null,
          coverColor: null,
          coverAttachmentId: null,
          assigneeId: 'u-owner',
          assigneeIds: ['u-owner'],
          cardMemberIds: ['u-owner'],
          badges: {
            total: 1,
            done: 0,
            comments: 1,
            attachments: 0,
            assigneeEmail: 'owner@example.invalid',
            assignees: [{ id: 'u-owner', email: 'owner@example.invalid' }],
            labels: payload.availableLabels,
          },
          checklists: [{ id: `grp-${cid}`, cardId: cid, title: 'Steps', position: 1 }],
          checklist: [{ id: `itm-${cid}`, cardId: cid, checklistId: `grp-${cid}`, title: 'Do', completed: false, position: 1 }],
          comments: [{ id: `com-${cid}`, cardId: cid, userId: 'u-owner', email: 'owner@example.invalid', body: 'Note', createdAt: ts, updatedAt: null }],
          attachments: [],
        };
      }),
    }));

    const res = await request('owner@example.invalid', '/api/boards/import', jsonRequest('POST', payload));
    expect(res.status).toBe(201);
    const created = await readJson<BoardImportResult>(res);
    expect(created.counts).toEqual({
      members: 2,
      labels: 1,
      lists: 5,
      cards: 60,
      checklists: 60,
      checklistItems: 60,
      comments: 60,
      omittedAttachments: 0,
    });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});

describe('POST /api/boards/import — validation & rejection without side effects', () => {
  it('rejects missing/wrong content-type, malformed JSON, truncated JSON, and non-object roots', async () => {
    const before = tableCounts(sqlite);

    const wrongType = await request('owner@example.invalid', '/api/boards/import', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(makeValidPayload()),
    });
    await expectError(wrongType, 415, 'VALIDATION_ERROR', 'Expected application/json.');

    for (const raw of ['', '{bad}', JSON.stringify(makeValidPayload()).slice(0, -10)]) {
      const res = await request('owner@example.invalid', '/api/boards/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
      });
      await expectError(res, 400, 'VALIDATION_ERROR', 'Invalid JSON body.');
    }

    for (const root of [null, 'board', 42, true, []]) {
      const res = await request('owner@example.invalid', '/api/boards/import', jsonRequest('POST', root));
      await expectError(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    }

    expect(tableCounts(sqlite)).toEqual(before);
  });

  it('rejects oversized bodies (> 2 MiB), oversized arrays, card count caps, and deeply nested JSON', async () => {
    const before = tableCounts(sqlite);

    // Byte limit (including multi-byte UTF-8) rejected with 413 before parsing.
    const oversized = JSON.stringify({ title: 'x', pad: 'é'.repeat(MAX_BOARD_IMPORT_BYTES / 2 + 10) });
    const res413 = await request('owner@example.invalid', '/api/boards/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    });
    await expectError(res413, 413, 'VALIDATION_ERROR', 'JSON body exceeds 2 MiB.');

    // Array cap (> 1000 items).
    const hugeArray = await request(
      'owner@example.invalid',
      '/api/boards/import',
      jsonRequest('POST', { ...makeValidPayload(), lists: Array(1001).fill({}) }),
    );
    await expectError(hugeArray, 400, 'VALIDATION_ERROR', 'Arrays may contain at most 1000 items.');

    // Total card cap across multiple lists (> 1000 cards even though each list has <= 1000 cards).
    const manyCards = makeValidPayload();
    const makeEmptyCard = (id: string, listId: string, pos: number) => ({
      id,
      listId,
      title: 'C',
      description: '',
      position: pos,
      createdAt: ts,
      updatedAt: ts,
      archivedAt: null,
      archived: false,
      completed: false,
      startDate: null,
      dueDate: null,
      coverColor: null,
      coverAttachmentId: null,
      assigneeId: null,
      assigneeIds: [],
      cardMemberIds: [],
      badges: { total: 0, done: 0, comments: 0, attachments: 0, assigneeEmail: null, assignees: [], labels: [] },
      checklists: [],
      checklist: [],
      comments: [],
      attachments: [],
    });
    manyCards.lists = [
      { ...manyCards.lists[0], id: 'l1', cards: Array.from({ length: 501 }, (_, i) => makeEmptyCard(`a-${i}`, 'l1', i + 1)) },
      { ...manyCards.lists[0], id: 'l2', cards: Array.from({ length: 500 }, (_, i) => makeEmptyCard(`b-${i}`, 'l2', i + 1)) },
    ];
    const tooManyCards = await request('owner@example.invalid', '/api/boards/import', jsonRequest('POST', manyCards));
    const tooManyErr = await expectError(tooManyCards, 400, 'VALIDATION_ERROR', 'Invalid input.');
    expect(tooManyErr.fields?.lists).toContain('Board may contain at most 1000 cards.');

    // Deeply nested structures (both just over cap and stack-exhausting 50,000 levels).
    for (const depth of [17, 50_000]) {
      const nested = '['.repeat(depth) + ']'.repeat(depth);
      const res = await request('owner@example.invalid', '/api/boards/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: nested,
      });
      await expectError(res, 400, 'VALIDATION_ERROR', 'JSON nesting exceeds maximum depth.');
    }

    expect(tableCounts(sqlite)).toEqual(before);
  });

  const invalidCases: Array<[string, (p: Record<string, unknown>) => void, string]> = [
    ['missing formatVersion', (p) => { delete p.formatVersion; }, 'formatVersion'],
    ['unsupported formatVersion', (p) => { p.formatVersion = 2; }, 'formatVersion'],
    ['wrong type for formatVersion', (p) => { p.formatVersion = '1'; }, 'formatVersion'],
    ['missing omissions', (p) => { delete p.omissions; }, 'omissions'],
    ['missing title', (p) => { delete p.title; }, 'title'],
    ['whitespace title', (p) => { p.title = '   '; }, 'title'],
    ['oversized title', (p) => { p.title = 'a'.repeat(201); }, 'title'],
    ['oversized description', (p) => { p.description = 'd'.repeat(20_001); }, 'description'],
    ['wrong type for starred', (p) => { p.starred = 'yes'; }, 'starred'],
    ['wrong type for lists', (p) => { p.lists = 'none'; }, 'lists'],
    ['extra field on board', (p) => { p.injected = true; }, '_'],
    ['extra field on omissions', (p) => { (p.omissions as Record<string, unknown>).extra = 'x'; }, 'omissions'],
    ['extra field on member', (p) => { ((p.members as Record<string, unknown>[])[0]).admin = true; }, 'members.0'],
    ['extra field on label', (p) => { ((p.availableLabels as Record<string, unknown>[])[0]).extra = 1; }, 'availableLabels.0'],
    ['extra field on list', (p) => { ((p.lists as Record<string, unknown>[])[0]).extra = 1; }, 'lists.0'],
    ['extra field on card', (p) => { (((p.lists as { cards: Record<string, unknown>[] }[])[0]).cards[0]).extra = 1; }, 'lists.0.cards.0'],
    ['extra field on badges', (p) => { (((p.lists as { cards: { badges: Record<string, unknown> }[] }[])[0]).cards[0].badges).extra = 1; }, 'lists.0.cards.0.badges'],
    ['extra field on checklist group', (p) => { (((p.lists as { cards: { checklists: Record<string, unknown>[] }[] }[])[0]).cards[0].checklists[0]).extra = 1; }, 'lists.0.cards.0.checklists.0'],
    ['extra field on checklist item', (p) => { (((p.lists as { cards: { checklist: Record<string, unknown>[] }[] }[])[0]).cards[0].checklist[0]).extra = 1; }, 'lists.0.cards.0.checklist.0'],
    ['extra field on comment', (p) => { (((p.lists as { cards: { comments: Record<string, unknown>[] }[] }[])[0]).cards[0].comments[0]).extra = 1; }, 'lists.0.cards.0.comments.0'],
    ['extra field on attachment', (p) => { (((p.lists as { cards: { attachments: Record<string, unknown>[] }[] }[])[0]).cards[0].attachments[0]).extra = 1; }, 'lists.0.cards.0.attachments.0'],
    ['invalid coverColor', (p) => { (((p.lists as { cards: Record<string, unknown>[] }[])[0]).cards[0]).coverColor = 'red'; }, 'lists.0.cards.0.coverColor'],
    ['invalid dueDate', (p) => { (((p.lists as { cards: Record<string, unknown>[] }[])[0]).cards[0]).dueDate = '2026-99-99'; }, 'lists.0.cards.0.dueDate'],
    ['invalid position type', (p) => { (((p.lists as { cards: Record<string, unknown>[] }[])[0]).cards[0]).position = '1024'; }, 'lists.0.cards.0.position'],
    ['oversized comment body', (p) => { (((p.lists as { cards: { comments: Record<string, unknown>[] }[] }[])[0]).cards[0].comments[0]).body = 'x'.repeat(5001); }, 'lists.0.cards.0.comments.0.body'],
    ['oversized attachment size', (p) => { (((p.lists as { cards: { attachments: Record<string, unknown>[] }[] }[])[0]).cards[0].attachments[0]).size = MAX_ATTACHMENT_BYTES + 1; }, 'lists.0.cards.0.attachments.0.size'],
    ['board archived mismatch', (p) => { p.archived = true; p.archivedAt = null; }, 'archived'],
    ['list archived mismatch', (p) => { ((p.lists as Record<string, unknown>[])[0]).archived = true; }, 'lists.0.archived'],
    ['card archived mismatch', (p) => { (((p.lists as { cards: Record<string, unknown>[] }[])[0]).cards[0]).archived = true; }, 'lists.0.cards.0.archived'],
    ['zero owner members', (p) => { ((p.members as Record<string, unknown>[])[0]).role = 'member'; }, 'members'],
    ['duplicate member id', (p) => { (p.members as Record<string, unknown>[]).push({ id: 'u-owner', email: 'other@example.invalid', role: 'member', createdAt: ts }); }, 'members.2.id'],
    ['duplicate member email (case-insensitive)', (p) => { (p.members as Record<string, unknown>[]).push({ id: 'u-dup', email: 'OWNER@EXAMPLE.INVALID', role: 'member', createdAt: ts }); }, 'members.2.email'],
    ['duplicate label id', (p) => { (p.availableLabels as Record<string, unknown>[]).push({ id: 'lbl-1', boardId: 'board-1', name: 'Other', color: '#000000' }); }, 'availableLabels.1.id'],
    ['label referencing non-existent board', (p) => { ((p.availableLabels as Record<string, unknown>[])[0]).boardId = 'missing-board'; }, 'availableLabels.0.boardId'],
    ['duplicate list id', (p) => { const lists = p.lists as Record<string, unknown>[]; lists.push({ ...clonePayload(lists[0]), cards: [] }); }, 'lists.1.id'],
    ['list referencing non-existent board', (p) => { ((p.lists as Record<string, unknown>[])[0]).boardId = 'missing-board'; }, 'lists.0.boardId'],
    ['duplicate card id across lists', (p) => {
      const lists = p.lists as Array<{ id: string; boardId: string; cards: Array<Record<string, unknown>> }>;
      const clonedCard = clonePayload(lists[0].cards[0]);
      clonedCard.listId = 'list-2';
      lists.push({ ...clonePayload(lists[0]), id: 'list-2', cards: [clonedCard] });
    }, 'lists.1.cards.0.id'],
    ['card referencing non-existent list', (p) => { (((p.lists as { cards: Record<string, unknown>[] }[])[0]).cards[0]).listId = 'missing-list'; }, 'lists.0.cards.0.listId'],
    ['checklist group referencing non-existent card', (p) => { (((p.lists as { cards: { checklists: Record<string, unknown>[] }[] }[])[0]).cards[0].checklists[0]).cardId = 'missing-card'; }, 'lists.0.cards.0.checklists.0.cardId'],
    ['checklist item referencing non-existent card', (p) => { (((p.lists as { cards: { checklist: Record<string, unknown>[] }[] }[])[0]).cards[0].checklist[0]).cardId = 'missing-card'; }, 'lists.0.cards.0.checklist.0.cardId'],
    ['checklist item referencing non-existent group', (p) => { (((p.lists as { cards: { checklist: Record<string, unknown>[] }[] }[])[0]).cards[0].checklist[0]).checklistId = 'missing-group'; }, 'lists.0.cards.0.checklist.0.checklistId'],
    ['duplicate checklist item id', (p) => {
      const card = (p.lists as { cards: { checklist: Record<string, unknown>[] }[] }[])[0].cards[0];
      card.checklist.push(clonePayload(card.checklist[0]));
    }, 'lists.0.cards.0.checklist.2.id'],
    ['comment referencing non-existent card', (p) => { (((p.lists as { cards: { comments: Record<string, unknown>[] }[] }[])[0]).cards[0].comments[0]).cardId = 'missing-card'; }, 'lists.0.cards.0.comments.0.cardId'],
    ['comment with spoofed member email', (p) => {
      const comment = (p.lists as { cards: { comments: Record<string, unknown>[] }[] }[])[0].cards[0].comments[0];
      comment.userId = 'u-owner';
      comment.email = 'spoofed@example.invalid';
    }, 'lists.0.cards.0.comments.0.email'],
    ['attachment referencing non-existent card', (p) => { (((p.lists as { cards: { attachments: Record<string, unknown>[] }[] }[])[0]).cards[0].attachments[0]).cardId = 'missing-card'; }, 'lists.0.cards.0.attachments.0.cardId'],
    ['attachment url mismatch', (p) => { (((p.lists as { cards: { attachments: Record<string, unknown>[] }[] }[])[0]).cards[0].attachments[0]).url = '/api/attachments/other/download'; }, 'lists.0.cards.0.attachments.0.url'],
    ['coverAttachmentId referencing non-existent attachment', (p) => { (((p.lists as { cards: Record<string, unknown>[] }[])[0]).cards[0]).coverAttachmentId = 'missing-att'; }, 'lists.0.cards.0.coverAttachmentId'],
    ['assigneeId referencing non-existent member', (p) => {
      const card = (p.lists as { cards: Record<string, unknown>[] }[])[0].cards[0];
      card.assigneeId = 'missing-user';
    }, 'lists.0.cards.0.assigneeId'],
    ['cardMemberIds referencing non-existent member', (p) => {
      const card = (p.lists as { cards: Record<string, unknown>[] }[])[0].cards[0];
      card.cardMemberIds = ['u-owner', 'missing-user'];
    }, 'lists.0.cards.0.cardMemberIds.1'],
    ['card badge referencing non-existent label', (p) => {
      const badges = (p.lists as { cards: { badges: { labels: Record<string, unknown>[] } }[] }[])[0].cards[0].badges;
      badges.labels = [{ id: 'missing-lbl', boardId: 'board-1', name: 'Ghost', color: '#000000' }];
    }, 'lists.0.cards.0.badges.labels.0'],
    ['badge count mismatch', (p) => {
      const badges = (p.lists as { cards: { badges: Record<string, unknown> }[] }[])[0].cards[0].badges;
      badges.comments = 99;
    }, 'lists.0.cards.0.badges.comments'],
  ];

  it.each(invalidCases)('rejects %s cleanly and leaves zero partial state', async (_, mutate, expectedField) => {
    const before = tableCounts(sqlite);
    const payload = clonePayload(makeValidPayload()) as unknown as Record<string, unknown>;
    mutate(payload);

    const res = await request('owner@example.invalid', '/api/boards/import', jsonRequest('POST', payload));
    const err = await expectError(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    expect(err.fields).toBeDefined();
    expect(err.fields?.[expectedField]?.length).toBeGreaterThan(0);
    // Strict unrecognized-key errors must never echo attacker-supplied key names.
    if (err.fields?.[expectedField]?.includes('Unexpected field.')) {
      expect(JSON.stringify(err)).not.toContain('injected');
    }
    expect(tableCounts(sqlite)).toEqual(before);
  });
});

const origin = 'https://tact.example';
const password = 'import-test-only';
const salt = Buffer.alloc(16, 7);
const key = pbkdf2Sync(password, salt, 100000, 32, 'sha256');
const verifier = createHmac('sha256', key).update('tact-owner-v1').digest('hex');

function ownerPost(path: string, body: unknown, cookie?: string) {
  const init = jsonRequest('POST', body);
  const headers = new Headers(init.headers);
  headers.set('Origin', origin);
  if (cookie) headers.set('Cookie', cookie);
  return app.request(origin + path, { ...init, headers }, {
    APP_ENV: 'production',
    OWNER_EMAIL: 'owner@example.invalid',
    OWNER_PASSWORD_HASH: 'v1:' + salt.toString('hex') + ':' + verifier,
    DB: database,
    ATTACHMENTS: r2 as unknown as Env['ATTACHMENTS'],
  } satisfies Env);
}

async function loginOwner() {
  const login = await ownerPost('/api/auth/login', { password });
  expect(login.status).toBe(204);
  const cookie = login.headers.get('Set-Cookie')?.split(';')[0];
  if (!cookie) throw new Error('Owner login did not issue a session cookie');
  return cookie;
}

describe('POST /api/boards/import with owner sessions', () => {
  it('rejects a missing cookie even when a valid session exists', async () => {
    await loginOwner();
    const before = tableCounts(sqlite);
    const res = await ownerPost('/api/boards/import', makeValidPayload());
    await expectError(res, 401, 'UNAUTHORIZED');
    expect(tableCounts(sqlite)).toEqual(before);
  });

  it('validates before writing and accepts a valid retry with the same cookie', async () => {
    const cookie = await loginOwner();
    const before = tableCounts(sqlite);
    const payload = makeValidPayload();
    const invalid = await ownerPost('/api/boards/import', { ...payload, formatVersion: 2 }, cookie);
    const error = await expectError(invalid, 400, 'VALIDATION_ERROR');
    expect(error.fields?.formatVersion?.length).toBeGreaterThan(0);
    expect(tableCounts(sqlite)).toEqual(before);

    const res = await ownerPost('/api/boards/import', payload, cookie);
    expect(res.status).toBe(201);
    const board = await readJson<BoardImportResult>(res);
    expect(board.role).toBe('owner');
    expect(sqlite.prepare('SELECT id FROM boards').all()).toEqual([{ id: board.id }]);
  });
});

describe('POST /api/boards/import — transactional atomicity on partial failure mid-import', () => {
  it.each([
    ['during list inserts (after users, boards, board_members, labels)', /^\s*insert into "lists"/i],
    ['during card inserts (after lists)', /^\s*insert into "cards"/i],
    ['during checklist inserts (after cards, card_labels, card_members)', /^\s*insert into "checklists"/i],
    ['during comment inserts (final stage of batch)', /^\s*insert into "comments"/i],
  ])('rolls back all tables completely if D1 fails %s', async (_, pattern) => {
    // Seed an existing board owned by caller so we verify caller's pre-existing data stays intact too.
    const cookie = await loginOwner();
    const seed = await ownerPost('/api/boards', { title: 'Existing Board' }, cookie);
    expect(seed.status).toBe(201);
    const existing = await readJson<Board>(seed);
    const before = tableCounts(sqlite);
    expect(before.boards).toBe(1);
    expect(before.users).toBe(1);

    // Payload introduces two brand-new users (peer + former) plus board, labels, list, card, checklists, and comment.
    failOnSql = pattern;
    const res = await ownerPost('/api/boards/import', makeValidPayload(), cookie);
    expect(failedSqlCount).toBe(1);
    await expectError(res, 500, 'INTERNAL_ERROR', 'Something went wrong.');

    // Every single table (including users!) must match the exact pre-import state.
    expect(tableCounts(sqlite)).toEqual(before);
    expect(sqlite.prepare('SELECT id, title FROM boards').all()).toEqual([
      { id: existing.id, title: 'Existing Board' },
    ]);
    expect(sqlite.prepare('SELECT email FROM users').all()).toEqual([
      { email: 'owner@example.invalid' },
    ]);
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
