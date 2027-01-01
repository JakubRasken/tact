import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  POSITION_STEP,
  type ArchivedItems,
  type Board,
  type BoardDetail,
  type CardDetail,
  type TrelloImportResult,
} from '@tact/shared';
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

function assertD1Limits(sql: string, params: readonly SqlValue[]) {
  if (params.length > D1_MAX_BOUND_PARAMS) {
    throw new Error(
      `D1_ERROR: too many SQL variables (${params.length} > ${D1_MAX_BOUND_PARAMS})`,
    );
  }
  void sql;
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
    assertD1Limits(this.sql, this.params);
    const row = this.sqlite.prepare(this.sql).get(...this.params) as Row | undefined;
    if (!row) return null;
    if (columnName !== undefined) return (row[columnName] as T | null) ?? null;
    return row as unknown as T;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    assertD1Limits(this.sql, this.params);
    const statement = this.sqlite.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement.all(...this.params) as unknown as T[];
  }

  async all<T = Row>(): Promise<TestD1Result<T>> {
    return this.executeAll<T>();
  }

  async run<T = Row>(): Promise<TestD1Result<T>> {
    assertD1Limits(this.sql, this.params);
    const { changes, lastInsertRowid } = this.sqlite.prepare(this.sql).run(...this.params);
    return makeResult<T>([], Number(changes), Number(lastInsertRowid));
  }

  executeAll<T = Row>(): TestD1Result<T> {
    assertD1Limits(this.sql, this.params);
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
  for (const sql of migrationSql) {
    sqlite.exec(sql);
  }
  return sqlite;
}

type ExportSnapshot = NonNullable<Awaited<ReturnType<typeof boardExport>>>;

/**
 * Synthetic Trello board JSON fixture constructed solely from Trello's
 * documented board export structure (no real board data).
 */
function buildSyntheticTrelloBoard() {
  return {
    id: '5f0000000000000000000001',
    name: 'Product Launch (Synthetic)',
    desc: 'Synthetic Trello board export covering documented export fields.',
    closed: false,
    starred: true,
    idOrganization: '5f0000000000000000000099',
    shortLink: 'AbCdEf12',
    prefs: { permissionLevel: 'private', background: 'blue' },
    labelNames: { red: 'Urgent', blue: 'Backend' },
    members: [
      {
        id: '5f0000000000000000000101',
        fullName: 'Alice Example',
        username: 'alice_ex',
        initials: 'AE',
      },
      {
        id: '5f0000000000000000000102',
        fullName: 'Bob Example',
        username: 'bob_ex',
        initials: 'BE',
      },
    ],
    // Supplied intentionally out of `pos` order to verify Trello position sorting.
    lists: [
      { id: 'list-done', name: 'Done', closed: false, pos: 131072, idBoard: '5f0000000000000000000001' },
      { id: 'list-todo', name: 'To Do', closed: false, pos: 16384.5, idBoard: '5f0000000000000000000001' },
      { id: 'list-archived', name: 'Legacy Backlog', closed: true, pos: 65536, idBoard: '5f0000000000000000000001' },
    ],
    labels: [
      { id: 'lbl-red', name: 'Urgent', color: 'red' },
      { id: 'lbl-dup-blue', name: 'Backend', color: 'blue' },
      { id: 'lbl-dup-green', name: 'Backend', color: 'Green_Dark' },
      { id: 'lbl-unnamed-shade', name: '', color: 'yellow_light' },
      { id: 'lbl-colorless', name: null, color: null },
      { id: 'lbl-blank-color', name: '', color: '   ' },
    ],
    cards: [
      {
        id: 'card-active-2',
        idList: 'list-todo',
        name: 'Second active card',
        desc: null,
        closed: false,
        pos: 49152.25,
        start: null,
        due: null,
        dueComplete: true,
        cover: { color: null, idAttachment: 'att-upload-1', idUploadedBackground: null },
        idLabels: ['lbl-dup-green'],
        labels: [],
        idMembers: ['5f0000000000000000000103'],
        idChecklists: ['cl-empty'],
        attachments: [],
        customFieldItems: [{ id: 'cfi-2', idCustomField: 'cf-2', value: { number: '8' } }],
      },
      {
        id: 'card-archived-mid',
        idList: 'list-todo',
        name: 'Archived middle card',
        desc: 'Keep archived in middle slot',
        closed: true,
        pos: 32768,
        due: '2026-04-05T10:00:00.000Z',
        dueComplete: false,
        idLabels: ['lbl-colorless'],
        labels: [],
        idMembers: [],
        idChecklists: [],
      },
      {
        id: 'card-active-1',
        idList: 'list-todo',
        name: 'First active card',
        desc: 'Markdown **spec** with Czech text: Příliš žluťoučký kůň.',
        closed: false,
        pos: 16384,
        start: '2026-04-01T08:00:00.000Z',
        due: '2026-04-10T23:30:00-05:00',
        dueComplete: true,
        cover: { color: 'sky_dark', idAttachment: null, idUploadedBackground: null },
        idLabels: ['lbl-red', 'lbl-dup-blue'],
        labels: [
          { id: 'lbl-red', name: 'Urgent', color: 'red' },
          { id: 'lbl-inline', name: 'Inline Tag', color: 'purple_dark' },
        ],
        idMembers: ['5f0000000000000000000101', '5f0000000000000000000102'],
        idChecklists: ['cl-second', 'cl-first'],
        attachments: [
          {
            id: 'att-url-2',
            name: 'Wiki (Kanban) [v2]',
            url: 'https://example.org/wiki/Kanban_(v2)',
            isUpload: false,
            mimeType: '',
            bytes: null,
            pos: 32768,
          },
          {
            id: 'att-upload-1',
            name: 'mockup.png',
            url: 'https://trello.com/1/cards/card-active-1/attachments/att-upload-1/download/mockup.png',
            isUpload: true,
            mimeType: 'image/png',
            bytes: 48120,
            fileName: 'mockup.png',
            pos: 16384,
          },
          {
            id: 'att-url-1',
            name: 'Design Spec',
            url: 'https://example.com/spec',
            isUpload: false,
            mimeType: '',
            bytes: null,
            pos: 8192,
          },
          {
            id: 'att-bad-url',
            name: 'Disallowed Script',
            url: 'javascript:alert(1)',
            isUpload: false,
            mimeType: '',
            bytes: null,
            pos: 49152,
          },
        ],
        customFieldItems: [{ id: 'cfi-1', idCustomField: 'cf-1', idValue: 'opt-1' }],
      },
      {
        id: 'card-in-archived-closed',
        idList: 'list-archived',
        name: 'Closed card in archived list',
        desc: '',
        closed: true,
        pos: 32768,
      },
      {
        id: 'card-in-archived-open',
        idList: 'list-archived',
        name: 'Open card in archived list',
        desc: '',
        closed: false,
        pos: 16384,
      },
    ],
    checklists: [
      {
        id: 'cl-second',
        idCard: 'card-active-1',
        name: 'Release',
        pos: 32768,
        checkItems: [
          {
            id: 'ci-4',
            name: 'Announce',
            state: 'incomplete',
            pos: 200,
            due: '2026-04-12T10:00:00.000Z',
            idMember: '5f0000000000000000000104',
          },
          { id: 'ci-3', name: 'Deploy', state: 'complete', pos: 100 },
        ],
      },
      {
        id: 'cl-first',
        idCard: 'card-active-1',
        name: 'Preparation',
        pos: 16384,
        checkItems: [
          { id: 'ci-2', name: 'Write tests', state: 'incomplete', pos: 200 },
          { id: 'ci-1', name: 'Audit mapping', state: 'complete', pos: 100 },
        ],
      },
      {
        id: 'cl-empty',
        idCard: 'card-active-2',
        name: 'Empty Group',
        pos: 16384,
      },
    ],
    customFields: [
      {
        id: 'cf-1',
        name: 'Priority',
        type: 'list',
        options: [{ id: 'opt-1', value: { text: 'P0' }, color: 'red' }],
      },
      { id: 'cf-2', name: 'Points', type: 'number' },
    ],
    actions: [
      {
        id: 'act-c2',
        type: 'commentCard',
        date: '2026-04-02T14:00:00.000Z',
        idMemberCreator: '5f0000000000000000000101',
        memberCreator: {
          id: '5f0000000000000000000101',
          fullName: 'Alice Example',
          username: 'alice_ex',
        },
        data: {
          text: 'Edited second comment',
          dateLastEdited: '2026-04-02T15:00:00.000Z',
          card: { id: 'card-active-1', name: 'First active card' },
        },
      },
      // Duplicate comment action ID should be deduplicated.
      {
        id: 'act-c2',
        type: 'commentCard',
        date: '2026-04-02T14:00:00.000Z',
        data: {
          text: 'Edited second comment',
          card: { id: 'card-active-1', name: 'First active card' },
        },
      },
      // Earlier UTC instant (13:30Z) expressed with +02:00 offset; resolves author from board.members.
      {
        id: 'act-c1',
        type: 'commentCard',
        date: '2026-04-02T15:30:00+02:00',
        idMemberCreator: '5f0000000000000000000102',
        data: {
          text: 'First comment with offset',
          card: { id: 'card-active-1', name: 'First active card' },
        },
      },
      // Comment referencing a card that no longer exists in the export.
      {
        id: 'act-orphan',
        type: 'commentCard',
        date: '2026-04-01T10:00:00.000Z',
        data: {
          text: 'Orphan note',
          card: { id: 'deleted-card-id', name: 'Deleted' },
        },
      },
      { id: 'act-create', type: 'createCard', date: '2026-04-01T08:00:00.000Z', data: {} },
      { id: 'act-move', type: 'updateCard', date: '2026-04-01T09:00:00.000Z', data: {} },
    ],
  };
}

describe('Trello board import mapping audit', () => {
  const ownerEmail = 'owner@example.invalid';
  let sqlite: DatabaseSync;
  let database: Env['DB'];
  const attachments = {} as unknown as Env['ATTACHMENTS'];

  function env(email = ownerEmail): Env {
    return {
      APP_ENV: 'development',
      DEV_USER_EMAIL: email,
      DB: database,
      ATTACHMENTS: attachments,
    };
  }

  function request(path: string, init?: RequestInit, email = ownerEmail) {
    return app.request(`http://localhost${path}`, init, env(email));
  }

  function postJson(path: string, body: unknown, email = ownerEmail) {
    return request(
      path,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      email,
    );
  }

  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
  });

  afterEach(() => {
    sqlite.close();
  });

  it('maps lists, cards, labels, checklists, dates, covers, URL links, comments, archives, and reports every omission explicitly', async () => {
    const fixture = buildSyntheticTrelloBoard();
    const res = await postJson('/api/imports/trello', fixture);
    expect(res.status).toBe(201);
    const imported = (await res.json()) as TrelloImportResult;

    expect(imported.created).toBe(true);
    expect(imported.archived).toBe(false);
    expect(imported.summary).toEqual({
      imported: {
        lists: 3,
        archivedLists: 1,
        cards: 5,
        archivedCards: 2,
        labels: 7,
        checklists: 3,
        checklistItems: 4,
        comments: 2,
        urlAttachments: 2,
      },
      omitted: {
        members: 4,
        cardAssignments: 3,
        uploadedAttachments: 1,
        urlAttachments: 1,
        coverImages: 1,
        customFields: 2,
        customFieldValues: 2,
        checklistItemDueDates: 1,
        checklistItemAssignees: 1,
        orphanedComments: 1,
        truncatedComments: 0,
        activityActions: 2,
      },
    });

    expect(imported.warnings).toEqual([
      '4 Trello members and 3 card assignments were not imported (Trello exports do not include email addresses).',
      '2 URL attachments were appended to card descriptions as Markdown links.',
      '1 uploaded file attachment could not be imported (Trello JSON exports do not include file contents).',
      '1 URL attachment could not be imported (unsupported URL scheme or 20,000-character description limit).',
      '1 card cover image could not be imported (attachment files are not included in Trello JSON exports).',
      '2 custom field definitions and 2 card custom field values were not imported (custom fields are not supported by Tact).',
      '1 checklist item due date and 1 checklist item assignee were not imported (not supported by Tact).',
      '2 imported comments were saved under your account with the Trello author name prefixed.',
      '1 comment on deleted or missing cards was skipped.',
      '2 non-comment activity entries were skipped.',
    ]);

    // 1. Active board view preserves board metadata, starred state, list/card order, and hides archived items.
    const boardRes = await request(`/api/boards/${imported.id}`);
    expect(boardRes.status).toBe(200);
    const board = (await boardRes.json()) as BoardDetail;
    expect(board).toMatchObject({
      id: imported.id,
      title: 'Product Launch (Synthetic)',
      description: 'Synthetic Trello board export covering documented export fields.',
      role: 'owner',
      starred: true,
    });
    expect(board.lists.map((l) => ({ title: l.title, position: l.position }))).toEqual([
      { title: 'To Do', position: 1 * POSITION_STEP },
      { title: 'Done', position: 3 * POSITION_STEP },
    ]);
    expect(board.lists[0].cards.map((c) => ({ title: c.title, position: c.position }))).toEqual([
      { title: 'First active card', position: 1 * POSITION_STEP },
      { title: 'Second active card', position: 3 * POSITION_STEP },
    ]);

    // 2. Archived items stay archived and keep their original non-colliding positions.
    const archivedRes = await request(`/api/boards/${imported.id}/archived`);
    expect(archivedRes.status).toBe(200);
    const archived = (await archivedRes.json()) as ArchivedItems;
    expect(archived.lists.map((l) => ({ title: l.title, position: l.position }))).toEqual([
      { title: 'Legacy Backlog', position: 2 * POSITION_STEP },
    ]);
    expect(archived.cards.map((c) => c.title).sort()).toEqual([
      'Archived middle card',
      'Closed card in archived list',
    ]);

    // 3. Full export verifies labels (including duplicates/shades/unnamed), checklists, dates, covers, URL links, comments, and members.
    const exportRes = await request(`/api/boards/${imported.id}/export`);
    expect(exportRes.status).toBe(200);
    const snapshot = (await exportRes.json()) as ExportSnapshot;

    // Members: only the importing owner exists; unmatched Trello members are never fabricated.
    expect(snapshot.members).toHaveLength(1);
    expect(snapshot.members[0]).toMatchObject({ email: ownerEmail, role: 'owner' });

    // Labels: duplicate names ("Backend") remain distinct with their mapped colors; shades normalize; blank/null fall back safely.
    const backendLabels = snapshot.availableLabels.filter((l) => l.name === 'Backend');
    expect(backendLabels).toHaveLength(2);
    expect(backendLabels.map((l) => l.color).sort()).toEqual(['#0079bf', '#61bd4f']);
    expect(snapshot.availableLabels.map((l) => ({ name: l.name, color: l.color }))).toEqual(
      expect.arrayContaining([
        { name: 'Urgent', color: '#eb5a46' },
        { name: 'Backend', color: '#0079bf' },
        { name: 'Backend', color: '#61bd4f' },
        { name: 'yellow_light', color: '#f2d600' },
        { name: 'Unlabeled', color: '#6b778c' },
        { name: 'Inline Tag', color: '#c377e0' },
      ]),
    );
    expect(snapshot.availableLabels.filter((l) => l.name === 'Unlabeled')).toHaveLength(2);

    // Lists in export preserve full Trello pos order including archived list in slot 2.
    expect(snapshot.lists.map((l) => ({ title: l.title, archived: l.archived, position: l.position }))).toEqual([
      { title: 'To Do', archived: false, position: 1024 },
      { title: 'Legacy Backlog', archived: true, position: 2048 },
      { title: 'Done', archived: false, position: 3072 },
    ]);

    const [todoList, legacyList] = snapshot.lists;
    expect(todoList.cards.map((c) => ({ title: c.title, archived: c.archived, position: c.position }))).toEqual([
      { title: 'First active card', archived: false, position: 1024 },
      { title: 'Archived middle card', archived: true, position: 2048 },
      { title: 'Second active card', archived: false, position: 3072 },
    ]);
    expect(legacyList.cards.map((c) => ({ title: c.title, archived: c.archived, position: c.position }))).toEqual([
      { title: 'Open card in archived list', archived: false, position: 1024 },
      { title: 'Closed card in archived list', archived: true, position: 2048 },
    ]);

    // Card 1: dates, completion, coverColor, labels, checklists, URL links, comments, no uploaded attachment rows, no assignees.
    const firstCard = todoList.cards[0];
    expect(firstCard).toMatchObject({
      title: 'First active card',
      startDate: '2026-04-01',
      dueDate: '2026-04-11',
      completed: true,
      coverColor: '#00c2e0',
      coverAttachmentId: null,
      assigneeId: null,
      assigneeIds: [],
      attachments: [],
    });
    expect(firstCard.description).toBe(
      'Markdown **spec** with Czech text: Příliš žluťoučký kůň.\n\n' +
        '### Attached links\n' +
        '- [Design Spec](https://example.com/spec)\n' +
        '- [Wiki (Kanban) \\[v2\\]](https://example.org/wiki/Kanban_%28v2%29)',
    );
    expect(firstCard.description).not.toContain('javascript:');
    expect(firstCard.description).not.toContain('mockup.png');

    expect(firstCard.badges.labels.map((l) => ({ name: l.name, color: l.color }))).toEqual([
      { name: 'Backend', color: '#0079bf' },
      { name: 'Inline Tag', color: '#c377e0' },
      { name: 'Urgent', color: '#eb5a46' },
    ]);
    expect(firstCard.checklists.map((g) => ({ title: g.title, position: g.position }))).toEqual([
      { title: 'Preparation', position: 1 },
      { title: 'Release', position: 2 },
    ]);
    expect(
      firstCard.checklist.map((i) => ({
        title: i.title,
        completed: i.completed,
        position: i.position,
        checklistId: i.checklistId,
      })),
    ).toEqual([
      { title: 'Audit mapping', completed: true, position: 1, checklistId: firstCard.checklists[0].id },
      { title: 'Write tests', completed: false, position: 2, checklistId: firstCard.checklists[0].id },
      { title: 'Deploy', completed: true, position: 3, checklistId: firstCard.checklists[1].id },
      { title: 'Announce', completed: false, position: 4, checklistId: firstCard.checklists[1].id },
    ]);
    expect(firstCard.badges).toMatchObject({ total: 4, done: 2, comments: 2, attachments: 0 });

    // Card 1 comments: newest UTC first, author attributed, updatedAt preserved, duplicate deduplicated.
    expect(
      firstCard.comments.map((c) => ({
        body: c.body,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        email: c.email,
      })),
    ).toEqual([
      {
        body: 'Alice Example (@alice_ex):\nEdited second comment',
        createdAt: '2026-04-02T14:00:00.000Z',
        updatedAt: '2026-04-02T15:00:00.000Z',
        email: ownerEmail,
      },
      {
        body: 'Bob Example (@bob_ex):\nFirst comment with offset',
        createdAt: '2026-04-02T13:30:00.000Z',
        updatedAt: null,
        email: ownerEmail,
      },
    ]);

    // Card detail route agrees with export for Card 1.
    const detailRes = await request(`/api/cards/${firstCard.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as CardDetail;
    expect(detail.comments).toHaveLength(2);
    expect(detail.checklists).toHaveLength(2);
    expect(detail.checklist).toHaveLength(4);
    expect(detail.assigneeIds).toEqual([]);

    // Card 2: null desc -> '', completed without dueDate, image cover omitted (coverColor null), empty checklist preserved, green Backend label kept distinct.
    const secondCard = todoList.cards[2];
    expect(secondCard).toMatchObject({
      title: 'Second active card',
      description: '',
      startDate: null,
      dueDate: null,
      completed: true,
      coverColor: null,
      assigneeId: null,
      assigneeIds: [],
    });
    expect(secondCard.badges.labels.map((l) => ({ name: l.name, color: l.color }))).toEqual([
      { name: 'Backend', color: '#61bd4f' },
    ]);
    expect(secondCard.checklists.map((g) => ({ title: g.title, position: g.position }))).toEqual([
      { title: 'Empty Group', position: 1 },
    ]);
    expect(secondCard.checklist).toEqual([]);

    // 4. Restoring the archived middle card returns it to its original middle position without colliding.
    const archivedMiddle = todoList.cards[1];
    expect((await request(`/api/cards/${archivedMiddle.id}/restore`, { method: 'POST' })).status).toBe(200);
    const afterCardRestore = (await (await request(`/api/boards/${imported.id}`)).json()) as BoardDetail;
    expect(afterCardRestore.lists[0].cards.map((c) => c.title)).toEqual([
      'First active card',
      'Archived middle card',
      'Second active card',
    ]);

    // 5. Restoring the archived list puts it back in slot 2 and reveals only its open card (keeping its closed card archived).
    expect((await request(`/api/lists/${legacyList.id}/restore`, { method: 'POST' })).status).toBe(200);
    const afterListRestore = (await (await request(`/api/boards/${imported.id}`)).json()) as BoardDetail;
    expect(afterListRestore.lists.map((l) => l.title)).toEqual([
      'To Do',
      'Legacy Backlog',
      'Done',
    ]);
    expect(afterListRestore.lists[1].cards.map((c) => c.title)).toEqual([
      'Open card in archived list',
    ]);

    // 6. Repeat import returns HTTP 200 with created: false and leaves the board untouched.
    const repeatRes = await postJson('/api/imports/trello', fixture);
    expect(repeatRes.status).toBe(200);
    expect(await repeatRes.json()).toEqual({
      id: imported.id,
      archived: false,
      created: false,
    });
  });

  it('keeps archived Trello boards archived and preserves archived children after board restore', async () => {
    const fixture = {
      ...buildSyntheticTrelloBoard(),
      id: '5f0000000000000000000002',
      closed: true,
    };
    const res = await postJson('/api/imports/trello', fixture);
    expect(res.status).toBe(201);
    const imported = (await res.json()) as TrelloImportResult;
    expect(imported.archived).toBe(true);

    const activeBoards = (await (await request('/api/boards')).json()) as Board[];
    expect(activeBoards).toEqual([]);
    const archivedBoards = (await (await request('/api/boards?archived=true')).json()) as Board[];
    expect(archivedBoards.map((b) => b.id)).toEqual([imported.id]);

    expect((await request(`/api/boards/${imported.id}/restore`, { method: 'POST' })).status).toBe(200);
    const restored = (await (await request(`/api/boards/${imported.id}`)).json()) as BoardDetail;
    expect(restored.lists.map((l) => l.title)).toEqual(['To Do', 'Done']);
    expect(restored.lists[0].cards.map((c) => c.title)).toEqual([
      'First active card',
      'Second active card',
    ]);
  });

  it('enforces description and comment ceilings without silent loss and warns on Trello 1,000-action export cap', async () => {
    const actions: Record<string, unknown>[] = Array.from({ length: 1000 }, (_, i) => ({
      id: `act-${i}`,
      type: 'updateCard',
      date: '2026-04-01T00:00:00.000Z',
      data: {},
    }));
    actions[0] = {
      id: 'act-long-comment',
      type: 'commentCard',
      date: '2026-04-02T00:00:00.000Z',
      data: {
        text: 'a'.repeat(5500),
        card: { id: 'c-full' },
      },
    };

    const res = await postJson('/api/imports/trello', {
      id: '5f0000000000000000000003',
      name: 'Limits Board',
      lists: [{ id: 'l-1', name: 'Main', pos: 1 }],
      cards: [
        {
          id: 'c-full',
          idList: 'l-1',
          name: 'Near-ceiling description',
          desc: 'x'.repeat(19990),
          pos: 1,
          attachments: [
            {
              id: 'att-overflow',
              name: 'Link that does not fit',
              url: 'https://example.com/overflow',
              isUpload: false,
            },
          ],
        },
      ],
      actions,
    });
    expect(res.status).toBe(201);
    const imported = (await res.json()) as TrelloImportResult;

    expect(imported.summary?.omitted).toMatchObject({
      urlAttachments: 1,
      truncatedComments: 1,
      activityActions: 999,
    });
    expect(imported.warnings).toEqual(
      expect.arrayContaining([
        '1 URL attachment could not be imported (unsupported URL scheme or 20,000-character description limit).',
        "1 imported comment was truncated to Tact's 5,000-character limit.",
        '999 non-comment activity entries were skipped.',
        'Trello exports include at most 1,000 recent actions; older comments may be absent from the export file.',
      ]),
    );

    const snapshot = (await (await request(`/api/boards/${imported.id}/export`)).json()) as ExportSnapshot;
    const card = snapshot.lists[0].cards[0];
    expect(card.description.length).toBe(19990);
    expect(card.comments).toHaveLength(1);
    expect(card.comments[0].body.length).toBe(5000);
    expect(card.comments[0].body.endsWith('…')).toBe(true);
  });

  it('produces zero warnings for a clean minimal Trello export with no unsupported data', async () => {
    const res = await postJson('/api/imports/trello', {
      id: '5f0000000000000000000004',
      name: 'Clean Board',
      lists: [{ id: 'l1', name: 'Todo', pos: 1 }],
      cards: [{ id: 'c1', idList: 'l1', name: 'Task', desc: 'Notes', pos: 1 }],
    });
    expect(res.status).toBe(201);
    const imported = (await res.json()) as TrelloImportResult;
    expect(imported.warnings).toEqual([]);
    expect(imported.summary?.omitted).toEqual({
      members: 0,
      cardAssignments: 0,
      uploadedAttachments: 0,
      urlAttachments: 0,
      coverImages: 0,
      customFields: 0,
      customFieldValues: 0,
      checklistItemDueDates: 0,
      checklistItemAssignees: 0,
      orphanedComments: 0,
      truncatedComments: 0,
      activityActions: 0,
    });
  });
});
