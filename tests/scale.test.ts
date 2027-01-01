import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchivedItems, BoardDetail, Card, SearchPage } from '@tact/shared';
import type { Env } from '../apps/api/src/env';
import app from '../apps/api/src/index';
import { nextDragTarget, projectMove } from '../apps/web/src/board/drag';
import { emptyFilter, filterBoard } from '../apps/web/src/board/filters';
import { api } from '../apps/web/src/lib/api';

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
const D1_MAX_LIKE_PATTERN_BYTES = 50;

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
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const sql of migrationSql) {
    db.exec(sql);
  }
  return db;
}

function selectClauseOf(sql: string, table?: string): string {
  const lower = sql.toLowerCase();
  const marker = table ? ` from ${table.toLowerCase()}` : ' from ';
  const fromIdx = lower.indexOf(marker);
  return fromIdx >= 0 ? lower.slice(0, fromIdx) : lower;
}

describe('Large board API scale (1,000+ cards across many lists)', () => {
  const email = 'scale@example.invalid';
  const now = '2026-06-01T12:00:00.000Z';
  let sqlite: DatabaseSync;
  let database: Env['DB'];
  const attachments = {} as unknown as Env['ATTACHMENTS'];

  function env(): Env {
    return {
      APP_ENV: 'development',
      DEV_USER_EMAIL: email,
      DB: database,
      ATTACHMENTS: attachments,
    };
  }

  async function request(path: string, init?: RequestInit): Promise<Response> {
    return app.request(`http://localhost${path}`, init, env());
  }

  function stubWorkerFetch() {
    const fetchSpy = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const path =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.pathname + input.search
              : input.url;
        return app.request(`http://localhost${path}`, init, env());
      },
    );
    vi.stubGlobal('fetch', fetchSpy);
    return fetchSpy;
  }

  async function createBoard(title: string): Promise<{ id: string; userId: string }> {
    const meRes = await request('/api/me');
    expect(meRes.status).toBe(200);
    const user = (await meRes.json()) as { id: string };
    const res = await request('/api/boards', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    expect(res.status).toBe(201);
    const board = (await res.json()) as { id: string };
    return { id: board.id, userId: user.id };
  }

  /**
   * Generates a synthetic large board in-memory (no committed fixture file):
   * - 25 populated active lists x 40 active cards = 1,000 active cards
   *   (list-01 includes two tied-position cards inserted in reverse ID order)
   * - 3 empty active lists at start, middle (containing 5 archived cards), and end
   *   -> 28 active lists, 1,003 active slots total
   * - 2 archived lists (with 10 unarchived cards inside) + 135 archived cards total
   * - Labels, assignees, checklists/items, comments, and attachments on every active card
   */
  function seedLargeBoard(boardId: string, userId: string) {
    const insertList = sqlite.prepare(
      `INSERT INTO lists (id, board_id, title, position, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertCard = sqlite.prepare(
      `INSERT INTO cards (id, list_id, title, description, due_date, completed, assignee_id, position, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertLabel = sqlite.prepare(
      `INSERT INTO labels (id, board_id, name, color) VALUES (?, ?, ?, ?)`,
    );
    const insertCardLabel = sqlite.prepare(
      `INSERT INTO card_labels (card_id, label_id) VALUES (?, ?)`,
    );
    const insertCardMember = sqlite.prepare(
      `INSERT INTO card_members (card_id, user_id) VALUES (?, ?)`,
    );
    const insertChecklist = sqlite.prepare(
      `INSERT INTO checklists (id, card_id, title, position) VALUES (?, ?, ?, 1)`,
    );
    const insertItem = sqlite.prepare(
      `INSERT INTO checklist_items (id, card_id, checklist_id, title, completed, position)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const insertComment = sqlite.prepare(
      `INSERT INTO comments (id, card_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)`,
    );
    const insertAttachment = sqlite.prepare(
      `INSERT INTO attachments (id, card_id, user_id, object_key, filename, content_type, size, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const expectedListIds: string[] = [];
    const expectedCardsByList = new Map<string, string[]>();
    const expectedActiveCardIds: string[] = [];
    const expectedArchivedCardIds: string[] = [];

    sqlite.exec('BEGIN');
    try {
      insertLabel.run('lbl-1', boardId, 'Alpha', '#ef4444');
      insertLabel.run('lbl-2', boardId, 'Beta', '#3b82f6');

      // Empty active list at the start
      insertList.run('empty-00', boardId, 'Empty Start', 1024, now, now, null);
      expectedListIds.push('empty-00');
      expectedCardsByList.set('empty-00', []);

      for (let l = 1; l <= 25; l++) {
        const listId = `list-${String(l).padStart(2, '0')}`;
        const listPos = (l + 1) * 1024;
        insertList.run(listId, boardId, `List ${l}`, listPos, now, now, null);
        expectedListIds.push(listId);
        const listCards: string[] = [];

        for (let c = 1; c <= 40; c++) {
          // Exercise deterministic (position ASC, id ASC) tie-breaking on list-01.
          if (l === 1 && c === 5) {
            const cardA = 'c-01-005a';
            const cardB = 'c-01-005b';
            // Insert B before A at the exact same position 5120.
            for (const id of [cardB, cardA]) {
              insertCard.run(
                id,
                listId,
                `Card ${id}`,
                `Details for ${id}`,
                '2026-07-01',
                0,
                userId,
                5 * 1024,
                now,
                now,
                null,
              );
              insertCardLabel.run(id, 'lbl-1');
              insertCardMember.run(id, userId);
              insertChecklist.run(`chk-${id}`, id, 'Steps');
              insertItem.run(`it-${id}-1`, id, `chk-${id}`, 'Step 1', 1, 1);
              insertItem.run(`it-${id}-2`, id, `chk-${id}`, 'Step 2', 0, 2);
              insertItem.run(`it-${id}-3`, id, `chk-${id}`, 'Step 3', 0, 3);
              insertComment.run(`cm-${id}-1`, id, userId, 'Note 1', now);
              insertComment.run(`cm-${id}-2`, id, userId, 'Note 2', now);
              insertAttachment.run(
                `at-${id}`,
                id,
                userId,
                `cards/${id}/at-${id}`,
                'spec.txt',
                'text/plain',
                128,
                now,
              );
            }
            listCards.push(cardA, cardB);
            expectedActiveCardIds.push(cardA, cardB);
            c++; // Consumed slots 5 and 6
            continue;
          }

          const cardId = `c-${String(l).padStart(2, '0')}-${String(c).padStart(3, '0')}`;
          insertCard.run(
            cardId,
            listId,
            `Card ${l}-${c}`,
            c % 5 === 0 ? `Synthetic card body ${cardId}` : '',
            c % 4 === 0 ? '2026-06-15' : null,
            c % 10 === 0 ? 1 : 0,
            userId,
            c * 1024,
            now,
            now,
            null,
          );
          insertCardLabel.run(cardId, 'lbl-1');
          if (c % 2 === 0) insertCardLabel.run(cardId, 'lbl-2');
          insertCardMember.run(cardId, userId);
          insertChecklist.run(`chk-${cardId}`, cardId, 'Steps');
          insertItem.run(`it-${cardId}-1`, cardId, `chk-${cardId}`, 'Step 1', 1, 1);
          insertItem.run(`it-${cardId}-2`, cardId, `chk-${cardId}`, 'Step 2', 0, 2);
          insertItem.run(`it-${cardId}-3`, cardId, `chk-${cardId}`, 'Step 3', 0, 3);
          insertComment.run(`cm-${cardId}-1`, cardId, userId, 'Note 1', now);
          insertComment.run(`cm-${cardId}-2`, cardId, userId, 'Note 2', now);
          insertAttachment.run(
            `at-${cardId}`,
            cardId,
            userId,
            `cards/${cardId}/at-${cardId}`,
            'spec.txt',
            'text/plain',
            128,
            now,
          );

          listCards.push(cardId);
          expectedActiveCardIds.push(cardId);
        }

        // Seed archived cards in each populated list (130 across the 25 lists).
        const archivedCount = l <= 5 ? 6 : 5;
        for (let a = 1; a <= archivedCount; a++) {
          const archId = `arch-${String(l).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
          insertCard.run(
            archId,
            listId,
            `Archived ${archId}`,
            '',
            null,
            0,
            null,
            (40 + a) * 1024,
            now,
            now,
            now,
          );
          expectedArchivedCardIds.push(archId);
        }

        expectedCardsByList.set(listId, listCards);

        // Empty active list in the middle, holding only archived cards.
        if (l === 13) {
          insertList.run('empty-13', boardId, 'Empty Middle', 14848, now, now, null);
          expectedListIds.push('empty-13');
          expectedCardsByList.set('empty-13', []);
          for (let a = 1; a <= 5; a++) {
            const archId = `arch-mid-${a}`;
            insertCard.run(
              archId,
              'empty-13',
              `Archived Mid ${a}`,
              '',
              null,
              0,
              null,
              a * 1024,
              now,
              now,
              now,
            );
            expectedArchivedCardIds.push(archId);
          }
        }
      }

      // Empty active list at the end
      insertList.run('empty-99', boardId, 'Empty End', 27648, now, now, null);
      expectedListIds.push('empty-99');
      expectedCardsByList.set('empty-99', []);

      // Archived lists whose cards must stay invisible on active board loads.
      for (let al = 1; al <= 2; al++) {
        const archListId = `arch-list-${al}`;
        insertList.run(archListId, boardId, `Archived List ${al}`, (30 + al) * 1024, now, now, now);
        for (let c = 1; c <= 5; c++) {
          insertCard.run(
            `hidden-${al}-${c}`,
            archListId,
            `Hidden Card ${al}-${c}`,
            '',
            null,
            0,
            null,
            c * 1024,
            now,
            now,
            null,
          );
        }
      }

      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }

    return {
      expectedListIds,
      expectedCardsByList,
      expectedActiveCardIds,
      expectedArchivedCardIds,
    };
  }

  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    sqlite.close();
  });

  it('truncates board pages explicitly at 250 slots and reassembles all 1,000 ordered cards via api()', async () => {
    const { id: boardId, userId } = await createBoard('1000-Card Scale Board');
    const { expectedListIds, expectedCardsByList, expectedActiveCardIds } =
      seedLargeBoard(boardId, userId);

    expect(expectedListIds).toHaveLength(28);
    expect(expectedActiveCardIds).toHaveLength(1000);

    // Raw paginated endpoint must truncate explicitly via X-Next-Offset (1,003 slots -> 5 pages).
    const pageSpecs = [
      { offset: 0, expectedNext: '250', expectedCards: 249 },
      { offset: 250, expectedNext: '500', expectedCards: 250 },
      { offset: 500, expectedNext: '750', expectedCards: 249 },
      { offset: 750, expectedNext: '1000', expectedCards: 250 },
      { offset: 1000, expectedNext: null, expectedCards: 2 },
    ] as const;

    const seenCards: string[] = [];
    for (const { offset, expectedNext, expectedCards } of pageSpecs) {
      const res = await request(`/api/boards/${boardId}?offset=${offset}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Next-Offset')).toBe(expectedNext);
      const data = (await res.json()) as BoardDetail;
      const pageCardIds = data.lists.flatMap((list) => list.cards.map((c) => c.id));
      expect(pageCardIds).toHaveLength(expectedCards);
      seenCards.push(...pageCardIds);
    }
    expect(seenCards).toEqual(expectedActiveCardIds);

    // Offsets past the end return an empty page with no continuation header.
    const pastEnd = await request(`/api/boards/${boardId}?offset=1250`);
    expect(pastEnd.status).toBe(200);
    expect(pastEnd.headers.get('X-Next-Offset')).toBeNull();
    expect(((await pastEnd.json()) as BoardDetail).lists).toEqual([]);

    // End-to-end web client api() follows X-Next-Offset and merges split lists cleanly.
    const fetchSpy = stubWorkerFetch();
    const assembled = await api<BoardDetail>(`/boards/${boardId}`);
    expect(fetchSpy).toHaveBeenCalledTimes(5);
    expect(assembled.lists.map((l) => l.id)).toEqual(expectedListIds);

    for (const list of assembled.lists) {
      expect(list.cards.map((c) => c.id)).toEqual(expectedCardsByList.get(list.id));
    }

    const allCards = assembled.lists.flatMap((l) => l.cards);
    expect(allCards).toHaveLength(1000);
    expect(new Set(allCards.map((c) => c.id)).size).toBe(1000);
    expect(
      allCards.every(
        (c) =>
          c.badges?.total === 3 &&
          c.badges.done === 1 &&
          c.badges.comments === 2 &&
          c.badges.attachments === 1 &&
          c.badges.labels.length >= 1 &&
          c.assigneeIds?.length === 1,
      ),
    ).toBe(true);
  });

  it('keeps board load query count O(1) per page across board sizes and selects only needed columns', async () => {
    const { id: smallId, userId } = await createBoard('Small Board');
    sqlite.exec('BEGIN');
    for (let l = 1; l <= 2; l++) {
      sqlite
        .prepare(
          `INSERT INTO lists (id, board_id, title, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(`small-l-${l}`, smallId, `S${l}`, l * 1024, now, now);
      for (let c = 1; c <= 5; c++) {
        sqlite
          .prepare(
            `INSERT INTO cards (id, list_id, title, description, position, created_at, updated_at)
             VALUES (?, ?, ?, '', ?, ?, ?)`,
          )
          .run(`small-c-${l}-${c}`, `small-l-${l}`, `C${c}`, c * 1024, now, now);
      }
    }
    sqlite.exec('COMMIT');

    const { id: largeId } = await createBoard('Large Board');
    seedLargeBoard(largeId, userId);

    const prepareSpy = vi.spyOn(sqlite, 'prepare');
    const batchSpy = vi.spyOn(database, 'batch');

    async function measureBoardPage(url: string) {
      prepareSpy.mockClear();
      batchSpy.mockClear();
      const res = await request(url);
      expect(res.status).toBe(200);
      await res.json();
      return {
        sqls: prepareSpy.mock.calls.map(([sql]) => String(sql)),
        batchSizes: batchSpy.mock.calls.map(([stmts]) => stmts.length),
      };
    }

    const small = await measureBoardPage(`/api/boards/${smallId}`);
    const largePage1 = await measureBoardPage(`/api/boards/${largeId}?offset=0`);
    const largePage3 = await measureBoardPage(`/api/boards/${largeId}?offset=500`);

    // Statement count stays flat (6 statements/page) whether the board has 10 or 1,000 cards.
    expect(small.sqls.length).toBeLessThanOrEqual(6);
    expect(largePage1.sqls.length).toBe(small.sqls.length);
    expect(largePage3.sqls.length).toBe(small.sqls.length);
    expect(largePage1.batchSizes).toEqual([3]);
    expect(largePage3.batchSizes).toEqual([3]);

    // Slots query projects only (listId, listTitle, listPosition, cardId) without list timestamps.
    const slotsSql = largePage1.sqls.find((sql) =>
      sql.toLowerCase().includes('left join "cards"'),
    );
    expect(slotsSql).toBeDefined();
    const slotsSelect = selectClauseOf(slotsSql!);
    expect(slotsSelect).not.toContain('created_at');
    expect(slotsSelect).not.toContain('updated_at');
    expect(slotsSelect).not.toContain('archived_at');
    expect(slotsSelect).not.toContain('board_id');

    // Board cards query omits created_at and archived_at on non-export board loads.
    const cardsSql = largePage1.sqls.find((sql) =>
      sql.toLowerCase().includes('checklist_items'),
    );
    expect(cardsSql).toBeDefined();
    const cardsSelect = selectClauseOf(cardsSql!, '"cards"');
    expect(cardsSelect).not.toContain('"cards"."created_at"');
    expect(cardsSelect).not.toContain('"cards"."archived_at"');

    // Verify indexes backing the slots join and all 4 correlated badge subqueries.
    const planText = (sql: string, ...args: SqlValue[]) =>
      sqlite
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...args)
        .map((row) => String(row.detail))
        .join(' | ');

    const slotsPlan = planText(
      `SELECT lists.id, lists.title, lists.position, cards.id
       FROM lists
       LEFT JOIN cards ON cards.list_id = lists.id AND cards.archived_at IS NULL
       WHERE lists.board_id = ? AND lists.archived_at IS NULL
       ORDER BY lists.position ASC, lists.id ASC, cards.position ASC, cards.id ASC
       LIMIT 251 OFFSET 0`,
      largeId,
    );
    expect(slotsPlan).toContain('lists_board_id_idx');
    expect(slotsPlan).toContain('COVERING INDEX cards_list_id_idx');

    expect(
      planText('SELECT count(*) FROM checklist_items WHERE card_id = ?', 'c-01-001'),
    ).toContain('COVERING INDEX');
    expect(
      planText(
        'SELECT count(*) FROM checklist_items WHERE card_id = ? AND completed = 1',
        'c-01-001',
      ),
    ).toContain('COVERING INDEX checklist_completed_idx');
    expect(
      planText('SELECT count(*) FROM attachments WHERE card_id = ?', 'c-01-001'),
    ).toContain('COVERING INDEX attachments_card_idx');
    expect(
      planText('SELECT count(*) FROM comments WHERE card_id = ?', 'c-01-001'),
    ).toContain('COVERING INDEX comments_card_idx');

    prepareSpy.mockRestore();
    batchSpy.mockRestore();
  });

  it('truncates archived items explicitly at 100 rows and projects only needed columns', async () => {
    const { id: boardId, userId } = await createBoard('Archived Scale Board');
    const { expectedArchivedCardIds } = seedLargeBoard(boardId, userId);
    expect(expectedArchivedCardIds).toHaveLength(135);

    const prepareSpy = vi.spyOn(sqlite, 'prepare');
    const page1Res = await request(`/api/boards/${boardId}/archived`);
    expect(page1Res.status).toBe(200);
    expect(page1Res.headers.get('X-Next-Offset')).toBe('100');
    const page1Sqls = prepareSpy.mock.calls.map(([sql]) => String(sql));
    expect(page1Sqls.length).toBeLessThanOrEqual(4);

    const archivedListsSql = page1Sqls.find(
      (sql) =>
        sql.toLowerCase().includes('from "lists"') &&
        sql.toLowerCase().includes('is not null'),
    );
    expect(archivedListsSql).toBeDefined();
    expect(selectClauseOf(archivedListsSql!, '"lists"')).not.toContain('created_at');
    expect(selectClauseOf(archivedListsSql!, '"lists"')).not.toContain('updated_at');

    const archivedCardsSql = page1Sqls.find(
      (sql) =>
        sql.toLowerCase().includes('from "cards"') &&
        sql.toLowerCase().includes('is not null'),
    );
    expect(archivedCardsSql).toBeDefined();
    expect(selectClauseOf(archivedCardsSql!, '"cards"')).not.toContain('"cards"."created_at"');
    expect(selectClauseOf(archivedCardsSql!, '"cards"')).not.toContain('"cards"."archived_at"');

    const page1 = (await page1Res.json()) as ArchivedItems;
    expect(page1.lists).toHaveLength(2);
    expect(page1.cards).toHaveLength(100);

    const page2Res = await request(`/api/boards/${boardId}/archived?offset=100`);
    expect(page2Res.status).toBe(200);
    expect(page2Res.headers.get('X-Next-Offset')).toBeNull();
    const page2 = (await page2Res.json()) as ArchivedItems;
    expect(page2.lists).toHaveLength(0);
    expect(page2.cards).toHaveLength(35);

    expect([...page1.cards, ...page2.cards].map((c) => c.id).sort()).toEqual(
      [...expectedArchivedCardIds].sort(),
    );

    prepareSpy.mockRestore();
  });

  it('maintains strict ordering and bounded queries when moving, rebalancing, and sorting a 1,000-card list', async () => {
    const { id: boardId } = await createBoard('Single Dense List');
    const listRes = await request(`/api/boards/${boardId}/lists`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Dense Backlog' }),
    });
    expect(listRes.status).toBe(201);
    const list = (await listRes.json()) as { id: string };

    const insertCard = sqlite.prepare(
      `INSERT INTO cards (id, list_id, title, description, position, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, ?, ?)`,
    );
    sqlite.exec('BEGIN');
    for (let i = 1; i <= 1000; i++) {
      const id = `s-${String(i).padStart(4, '0')}`;
      const title = `Item ${String(1001 - i).padStart(4, '0')}`;
      insertCard.run(id, list.id, title, i * 1024, now, now);
    }
    sqlite.exec('COMMIT');

    // Reassembling a single list split across 4 pages preserves all 1,000 cards in order.
    const fetchSpy = stubWorkerFetch();
    const initial = await api<BoardDetail>(`/boards/${boardId}`);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(initial.lists).toHaveLength(1);
    expect(initial.lists[0].cards).toHaveLength(1000);
    expect(initial.lists[0].cards[0].id).toBe('s-0001');
    expect(initial.lists[0].cards[999].id).toBe('s-1000');

    // Fast-path move in the middle of a 1,000-card list executes O(1) SQL statements.
    const prepareSpy = vi.spyOn(sqlite, 'prepare');
    const moveRes = await request('/api/cards/s-1000/move', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        listId: list.id,
        previousCardId: 's-0500',
        nextCardId: 's-0501',
      }),
    });
    expect(moveRes.status).toBe(200);
    expect(prepareSpy.mock.calls.length).toBeLessThanOrEqual(6);
    const moved = (await moveRes.json()) as Card;
    expect(moved.position).toBe(500.5 * 1024);

    // Localized precision-exhaustion rebalance at the head of a 1,000-card list
    // stays under D1's bound-parameter limit and keeps all 1,000 positions strictly ordered.
    sqlite.prepare('UPDATE cards SET position = ? WHERE id = ?').run(1, 's-0001');
    sqlite
      .prepare('UPDATE cards SET position = ? WHERE id = ?')
      .run(1 + Number.EPSILON, 's-0002');
    prepareSpy.mockClear();
    const rebalanceRes = await request('/api/cards/s-0999/move', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        listId: list.id,
        previousCardId: 's-0001',
        nextCardId: 's-0002',
      }),
    });
    expect(rebalanceRes.status).toBe(200);
    expect(prepareSpy.mock.calls.length).toBeLessThanOrEqual(7);

    const afterRebalance = await api<BoardDetail>(`/boards/${boardId}`);
    const rebalancedCards = afterRebalance.lists[0].cards;
    expect(rebalancedCards).toHaveLength(1000);
    expect(rebalancedCards.slice(0, 4).map((c) => c.id)).toEqual([
      's-0001',
      's-0999',
      's-0002',
      's-0003',
    ]);
    for (let i = 1; i < rebalancedCards.length; i++) {
      expect(rebalancedCards[i].position).toBeGreaterThan(
        rebalancedCards[i - 1].position,
      );
    }

    // Sorting a 1,000-card list runs in a single atomic applyRebalance statement.
    prepareSpy.mockClear();
    const sortRes = await request(`/api/lists/${list.id}/sort`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ by: 'title' }),
    });
    expect(sortRes.status).toBe(204);
    expect(prepareSpy.mock.calls.length).toBeLessThanOrEqual(5);

    const afterSort = await api<BoardDetail>(`/boards/${boardId}`);
    const sortedCards = afterSort.lists[0].cards;
    expect(sortedCards).toHaveLength(1000);
    expect(sortedCards[0].title).toBe('Item 0001');
    expect(sortedCards[999].title).toBe('Item 1000');
    for (let i = 0; i < sortedCards.length; i++) {
      expect(sortedCards[i].position).toBe((i + 1) * 1024);
    }

    prepareSpy.mockRestore();
  });

  it('keeps search bounded to 2 SQL statements and explicitly paginates across 1,000 active cards', async () => {
    const { id: boardId, userId } = await createBoard('Search Scale Board');
    seedLargeBoard(boardId, userId);

    const prepareSpy = vi.spyOn(sqlite, 'prepare');
    const firstRes = await request('/api/search?q=Card&offset=0');
    expect(firstRes.status).toBe(200);
    expect(prepareSpy.mock.calls.length).toBeLessThanOrEqual(2);
    const firstPage = (await firstRes.json()) as SearchPage;
    expect(firstPage.results).toHaveLength(50);
    expect(firstPage.nextOffset).toBe(50);

    prepareSpy.mockClear();
    const lastRes = await request('/api/search?q=Card&offset=950');
    expect(lastRes.status).toBe(200);
    expect(prepareSpy.mock.calls.length).toBeLessThanOrEqual(2);
    const lastPage = (await lastRes.json()) as SearchPage;
    expect(lastPage.results).toHaveLength(50);
    expect(lastPage.nextOffset).toBeNull();
    expect(lastPage.results.every((r) => !r.id.startsWith('arch-'))).toBe(true);

    prepareSpy.mockRestore();
  });
});

describe('Client scale helpers and drag/re-render guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeSyntheticBoard(listCount: number, cardsPerList: number): BoardDetail {
    return {
      id: 'b-scale',
      title: 'Synthetic 1,000-Card Board',
      role: 'owner',
      lists: Array.from({ length: listCount }, (_, l) => {
        const listId = `l-${l + 1}`;
        return {
          id: listId,
          boardId: 'b-scale',
          title: `List ${l + 1}`,
          position: (l + 1) * 1024,
          cards: Array.from({ length: cardsPerList }, (_, c) => ({
            id: `c-${l + 1}-${c + 1}`,
            listId,
            title: `Task ${l + 1}-${c + 1}`,
            description: c % 10 === 0 ? `Needle-${l + 1}` : '',
            completed: c % 5 === 0,
            dueDate: c % 4 === 0 ? '2026-06-10' : null,
            assigneeId: null,
            position: (c + 1) * 1024,
          })),
        };
      }),
    };
  }

  it('preserves drag target object identity when pointer moves stay in the same slot', () => {
    const initial = { listId: 'l-1', index: 12 };
    expect(nextDragTarget(undefined, undefined)).toBeUndefined();
    expect(nextDragTarget(initial, { listId: 'l-1', index: 12 })).toBe(initial);

    const nextSlot = nextDragTarget(initial, { listId: 'l-1', index: 13 });
    expect(nextSlot).toEqual({ listId: 'l-1', index: 13 });
    expect(nextSlot).not.toBe(initial);

    const nextLane = nextDragTarget(initial, { listId: 'l-2', index: 12 });
    expect(nextLane).toEqual({ listId: 'l-2', index: 12 });
    expect(nextDragTarget(initial, undefined)).toBeUndefined();
  });

  it('preserves unaffected list references during optimistic moves on a 1,000-card board', () => {
    const board = makeSyntheticBoard(25, 40);
    const movedCard = board.lists[0].cards[0];
    const projected = projectMove(
      board,
      { kind: 'card', item: movedCard },
      { listId: 'l-2', index: 20 },
    );
    expect(projected).toBeDefined();
    expect(projected!.next.lists[0].cards).toHaveLength(39);
    expect(projected!.next.lists[1].cards).toHaveLength(41);
    // Lists 3..25 keep exact object references so memoized lanes skip re-rendering.
    for (let i = 2; i < board.lists.length; i++) {
      expect(projected!.next.lists[i]).toBe(board.lists[i]);
    }
  });

  it('filters a 1,000-card board accurately and short-circuits when filter is empty', () => {
    const board = makeSyntheticBoard(25, 40);
    expect(filterBoard(board, emptyFilter, '2026-06-15')).toBe(board);

    const filtered = filterBoard(
      board,
      { ...emptyFilter, keyword: 'needle-5', due: 'overdue' },
      '2026-06-15',
    );
    // In l-5: cards with c % 10 === 0 (c = 0, 10, 20, 30) have Needle-5,
    // c % 4 === 0 (c = 0, 20) have dueDate 2026-06-10, and c % 5 === 0 marks them completed,
    // so overdue (unfinished) matches 0 cards; completed matches 4 cards.
    expect(filtered.lists.flatMap((l) => l.cards)).toHaveLength(0);

    const completedMatches = filterBoard(
      board,
      { ...emptyFilter, keyword: 'needle-5', due: 'completed' },
      '2026-06-15',
    );
    expect(completedMatches.lists[4].cards.map((c) => c.id)).toEqual([
      'c-5-1',
      'c-5-11',
      'c-5-21',
      'c-5-31',
    ]);
  });

  it('rejects non-increasing or malformed X-Next-Offset headers instead of looping indefinitely', async () => {
    for (const badOffset of ['0', '-5', 'abc', '1.5']) {
      const fetchSpy = vi.fn(async () =>
        Response.json([], { headers: { 'X-Next-Offset': badOffset } }),
      );
      vi.stubGlobal('fetch', fetchSpy);
      await expect(api('/boards')).rejects.toThrow('Invalid page.');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    }

    const repeatingFetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ lists: [] }, { headers: { 'X-Next-Offset': '250' } }),
      )
      .mockResolvedValueOnce(
        Response.json({ lists: [] }, { headers: { 'X-Next-Offset': '250' } }),
      );
    vi.stubGlobal('fetch', repeatingFetch);
    await expect(api('/boards/b-scale')).rejects.toThrow('Invalid page.');
    expect(repeatingFetch).toHaveBeenCalledTimes(2);
  });
});
