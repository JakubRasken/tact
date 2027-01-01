import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addCalendarDays,
  calendarMonthDays,
  compareDueDates,
  formatCalendarDate,
  getDueStatus,
  isCardDueSoon,
  isCardDueToday,
  isCardOverdue,
  localCalendarDate,
  parseIsoDate,
  type BoardDetail,
  type Card,
  type CardDetail,
  type User,
} from '@tact/shared';
import type { Env } from '../apps/api/src/env';
import app from '../apps/api/src/index';
import { BoardCalendarView, BoardTableView } from '../apps/web/src/board/BoardViews';
import { emptyFilter, matchesFilter, type BoardFilter } from '../apps/web/src/board/filters';
import { CardBadges } from '../apps/web/src/card/Badges';
import { Dates } from '../apps/web/src/card/Dates';
import {
  CardContext,
  cardDateLabel,
  displayDate,
  initialDates,
  localDay,
  localNoonDate,
  subscribeLocalDay,
  type Store,
} from '../apps/web/src/card/model';
import { runExportVerifier } from './run-export-verifier';

function makeBadges(): NonNullable<Card['badges']> {
  return {
    labels: [],
    assigneeEmail: null,
    assignees: [],
    total: 0,
    done: 0,
    comments: 0,
    attachments: 0,
  };
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'card-1',
    listId: 'list-1',
    title: 'Sample card',
    description: '',
    completed: false,
    startDate: null,
    dueDate: null,
    assigneeId: null,
    position: 1024,
    badges: makeBadges(),
    ...overrides,
  };
}

function makeBoard(cards: Card[]): BoardDetail {
  return {
    id: 'board-1',
    title: 'Prague Board',
    role: 'owner',
    lists: [
      {
        id: 'list-1',
        boardId: 'board-1',
        title: 'Todo',
        position: 1024,
        cards,
      },
    ],
  };
}

function makeCardDetail(overrides: Partial<CardDetail> = {}): CardDetail {
  return {
    ...makeCard(overrides),
    labels: [],
    availableLabels: [],
    members: [],
    assigneeIds: [],
    checklists: [],
    checklist: [],
    comments: [],
    attachments: [],
    ...overrides,
  };
}

function makeStore(card: CardDetail): Store {
  const user: User = {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'owner@example.invalid',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  return {
    card,
    board: makeBoard([card]),
    boardId: 'board-1',
    user,
    pending: false,
    write: async () => true,
    patch: async () => true,
    open: () => {},
    dismiss: () => {},
    attach: () => {},
    notify: () => {},
    confirm: () => {},
  };
}

function withDueFilter(due: BoardFilter['due']): BoardFilter {
  return { ...emptyFilter, due };
}

describe('shared due-date helpers', () => {
  it('parses and formats strict ISO calendar dates without timezone drift', () => {
    expect(formatCalendarDate(2026, 3, 29)).toBe('2026-03-29');
    expect(formatCalendarDate(1, 1, 5)).toBe('0001-01-05');

    expect(parseIsoDate('2026-03-29')).toEqual({ year: 2026, month: 3, day: 29 });
    expect(parseIsoDate('2026-10-25')).toEqual({ year: 2026, month: 10, day: 25 });
    expect(parseIsoDate('2028-02-29')).toEqual({ year: 2028, month: 2, day: 29 });
    expect(parseIsoDate('2000-02-29')).toEqual({ year: 2000, month: 2, day: 29 });
    expect(parseIsoDate('0001-01-01')).toEqual({ year: 1, month: 1, day: 1 });

    for (const invalid of [
      '',
      '2026-02-29',
      '2026-04-31',
      '2026-00-10',
      '2026-13-01',
      '2026-03-00',
      '2026-3-9',
      '2026-03-29T12:00:00Z',
      'not-a-date',
    ]) {
      expect(parseIsoDate(invalid), invalid).toBeNull();
    }
  });

  it('adds calendar days purely across DST, leap-year, and year boundaries', () => {
    expect(addCalendarDays('2026-03-29', -1)).toBe('2026-03-28');
    expect(addCalendarDays('2026-03-29', 1)).toBe('2026-03-30');
    expect(addCalendarDays('2026-03-29', 7)).toBe('2026-04-05');
    expect(addCalendarDays('2026-10-25', -1)).toBe('2026-10-24');
    expect(addCalendarDays('2026-10-25', 1)).toBe('2026-10-26');
    expect(addCalendarDays('2026-10-25', 7)).toBe('2026-11-01');
    expect(addCalendarDays('2028-02-25', 7)).toBe('2028-03-03');
    expect(addCalendarDays('2026-02-25', 7)).toBe('2026-03-04');
    expect(addCalendarDays('2026-12-28', 7)).toBe('2027-01-04');
    expect(addCalendarDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(() => addCalendarDays('2026-02-29', 1)).toThrow(RangeError);
  });

  it('builds complete month grids without skipping or duplicating DST transition days', () => {
    const march2026 = calendarMonthDays(2026, 2);
    expect(march2026.firstWeekday).toBe(0); // 2026-03-01 is Sunday
    expect(march2026.days).toHaveLength(31);
    expect(march2026.days[0]).toEqual({ date: '2026-03-01', day: 1 });
    expect(march2026.days[28]).toEqual({ date: '2026-03-29', day: 29 });
    expect(march2026.days[30]).toEqual({ date: '2026-03-31', day: 31 });
    expect(new Set(march2026.days.map((d) => d.date)).size).toBe(31);

    const oct2026 = calendarMonthDays(2026, 9);
    expect(oct2026.firstWeekday).toBe(4); // 2026-10-01 is Thursday
    expect(oct2026.days).toHaveLength(31);
    expect(oct2026.days[24]).toEqual({ date: '2026-10-25', day: 25 });
    expect(oct2026.days[30]).toEqual({ date: '2026-10-31', day: 31 });
    expect(new Set(oct2026.days.map((d) => d.date)).size).toBe(31);

    expect(calendarMonthDays(2028, 1).days).toHaveLength(29);
    expect(calendarMonthDays(2026, 1).days).toHaveLength(28);
  });

  it('orders due dates soonest-first and places undated cards last', () => {
    const dates = [null, '2026-10-25', '2026-03-29', undefined, '2026-03-28', '2027-01-01'];
    expect([...dates].sort(compareDueDates)).toEqual([
      '2026-03-28',
      '2026-03-29',
      '2026-10-25',
      '2027-01-01',
      null,
      undefined,
    ]);
    expect(compareDueDates('2026-03-29', '2026-03-29')).toBe(0);
    expect(compareDueDates(null, null)).toBe(0);
  });
});

describe('Europe/Prague 00:30 and 23:30 boundary consistency across views and DST', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  const pragueInstants = [
    // Winter CET (UTC+1): 00:30 Prague is still the previous UTC day.
    { label: 'winter CET 00:30', utc: '2026-01-14T23:30:00Z', today: '2026-01-15' },
    { label: 'winter CET 23:30', utc: '2026-01-15T22:30:00Z', today: '2026-01-15' },
    // Summer CEST (UTC+2): 00:30 Prague is still the previous UTC day.
    { label: 'summer CEST 00:30', utc: '2026-07-14T22:30:00Z', today: '2026-07-15' },
    { label: 'summer CEST 23:30', utc: '2026-07-15T21:30:00Z', today: '2026-07-15' },
    // DST spring-forward (2026-03-29, 23h day: 02:00 CET -> 03:00 CEST).
    { label: 'DST spring-forward 00:30 CET', utc: '2026-03-28T23:30:00Z', today: '2026-03-29' },
    { label: 'DST spring-forward 23:30 CEST', utc: '2026-03-29T21:30:00Z', today: '2026-03-29' },
    // DST fall-back (2026-10-25, 25h day: 03:00 CEST -> 02:00 CET).
    { label: 'DST fall-back 00:30 CEST', utc: '2026-10-24T22:30:00Z', today: '2026-10-25' },
    { label: 'DST fall-back 23:30 CET', utc: '2026-10-25T22:30:00Z', today: '2026-10-25' },
    // Year boundary in CET: 00:30 Jan 1 Prague is still Dec 31 UTC.
    { label: 'New Year CET 00:30', utc: '2026-12-31T23:30:00Z', today: '2027-01-01' },
    { label: 'New Year CET 23:30', utc: '2027-01-01T22:30:00Z', today: '2027-01-01' },
  ] as const;

  it.each(pragueInstants)(
    'classifies due yesterday/today/tomorrow identically across helper, filter, board badges, table, calendar, and date picker at $label',
    ({ utc, today }) => {
      vi.stubEnv('TZ', 'Europe/Prague');
      vi.useFakeTimers();
      const instant = new Date(utc);
      vi.setSystemTime(instant);

      const yesterday = addCalendarDays(today, -1);
      const tomorrow = addCalendarDays(today, 1);
      const day7 = addCalendarDays(today, 7);
      const day8 = addCalendarDays(today, 8);

      // Both explicit IANA lookup and local clock must agree on the Prague calendar date.
      expect(localCalendarDate(instant, 'Europe/Prague')).toBe(today);
      expect(localDay()).toBe(today);

      const cardYesterday = makeCard({ id: 'c-yest', title: 'Due yesterday', dueDate: yesterday });
      const cardYesterdayDone = makeCard({
        id: 'c-done',
        title: 'Completed yesterday',
        dueDate: yesterday,
        completed: true,
      });
      const cardToday = makeCard({ id: 'c-today', title: 'Due today', dueDate: today });
      const cardTomorrow = makeCard({ id: 'c-tom', title: 'Due tomorrow', dueDate: tomorrow });
      const cardDay7 = makeCard({ id: 'c-d7', title: 'Due in 7 days', dueDate: day7 });
      const cardDay8 = makeCard({ id: 'c-d8', title: 'Due in 8 days', dueDate: day8 });
      const cardUndated = makeCard({ id: 'c-none', title: 'Undated', dueDate: null });

      // 1. Shared due-status helper
      expect(getDueStatus(cardYesterday, today)).toBe('overdue');
      expect(getDueStatus(cardYesterdayDone, today)).toBe('completed');
      expect(getDueStatus(cardToday, today)).toBe('today');
      expect(getDueStatus(cardTomorrow, today)).toBe('soon');
      expect(getDueStatus(cardDay7, today)).toBe('soon');
      expect(getDueStatus(cardDay8, today)).toBe('upcoming');
      expect(getDueStatus(cardUndated, today)).toBe('none');

      expect(isCardOverdue(cardYesterday, today)).toBe(true);
      expect(isCardOverdue(cardYesterdayDone, today)).toBe(false);
      expect(isCardOverdue(cardToday, today)).toBe(false);
      expect(isCardOverdue(cardTomorrow, today)).toBe(false);

      expect(isCardDueToday(cardYesterday, today)).toBe(false);
      expect(isCardDueToday(cardToday, today)).toBe(true);
      expect(isCardDueToday(cardTomorrow, today)).toBe(false);

      expect(isCardDueSoon(cardYesterday, today)).toBe(false);
      expect(isCardDueSoon(cardToday, today)).toBe(true);
      expect(isCardDueSoon(cardTomorrow, today)).toBe(true);
      expect(isCardDueSoon(cardDay7, today)).toBe(true);
      expect(isCardDueSoon(cardDay8, today)).toBe(false);

      // 2. Board filter (matchesFilter) agrees with shared helper
      const overdueFilter = withDueFilter('overdue');
      const soonFilter = withDueFilter('dueSoon');
      expect(matchesFilter(cardYesterday, overdueFilter)).toBe(true);
      expect(matchesFilter(cardYesterdayDone, overdueFilter)).toBe(false);
      expect(matchesFilter(cardToday, overdueFilter)).toBe(false);
      expect(matchesFilter(cardTomorrow, overdueFilter)).toBe(false);

      expect(matchesFilter(cardYesterday, soonFilter)).toBe(false);
      expect(matchesFilter(cardToday, soonFilter)).toBe(true);
      expect(matchesFilter(cardTomorrow, soonFilter)).toBe(true);
      expect(matchesFilter(cardDay7, soonFilter)).toBe(true);
      expect(matchesFilter(cardDay8, soonFilter)).toBe(false);

      // 3. Board view badges (CardBadges) agree with shared helper
      const badgeYesterday = renderToStaticMarkup(createElement(CardBadges, { card: cardYesterday }));
      const badgeDone = renderToStaticMarkup(createElement(CardBadges, { card: cardYesterdayDone }));
      const badgeToday = renderToStaticMarkup(createElement(CardBadges, { card: cardToday }));
      const badgeTomorrow = renderToStaticMarkup(createElement(CardBadges, { card: cardTomorrow }));

      expect(badgeYesterday).toContain('title="Overdue"');
      expect(badgeYesterday).toContain('Overdue, ');
      expect(badgeDone).toContain('title="Complete"');
      expect(badgeDone).not.toContain('Overdue');
      expect(badgeToday).toContain('title="Dates"');
      expect(badgeToday).not.toContain('Overdue');
      expect(badgeTomorrow).toContain('title="Dates"');
      expect(badgeTomorrow).not.toContain('Overdue');

      // 4. Table view (BoardTableView) agrees with shared helper
      const tableYesterday = renderToStaticMarkup(
        createElement(BoardTableView, { board: makeBoard([cardYesterday]), onOpenCard: () => {} }),
      );
      const tableToday = renderToStaticMarkup(
        createElement(BoardTableView, { board: makeBoard([cardToday]), onOpenCard: () => {} }),
      );
      const tableTomorrow = renderToStaticMarkup(
        createElement(BoardTableView, { board: makeBoard([cardTomorrow]), onOpenCard: () => {} }),
      );

      expect(tableYesterday).toContain('data-late="true"');
      expect(tableYesterday).toContain('(Overdue)');
      expect(tableToday).not.toContain('data-late');
      expect(tableToday).not.toContain('(Overdue)');
      expect(tableTomorrow).not.toContain('data-late');
      expect(tableTomorrow).not.toContain('(Overdue)');

      // 5. Calendar view (BoardCalendarView) highlights Prague today and buckets today's card
      const calendarHtml = renderToStaticMarkup(
        createElement(BoardCalendarView, { board: makeBoard([cardToday]), onOpenCard: () => {} }),
      );
      const todayDayNumber = Number(today.slice(8));
      expect(calendarHtml).toContain(`data-today="true"`);
      expect(calendarHtml).toContain(`aria-current="date">${todayDayNumber}</span>`);
      expect(calendarHtml).toContain('Due today');

      // 6. Date picker (Dates) preserves the card's exact dueDate without shifting
      const pickerHtml = renderToStaticMarkup(
        createElement(
          CardContext.Provider,
          { value: makeStore(makeCardDetail({ dueDate: today })) },
          createElement(Dates),
        ),
      );
      expect(pickerHtml).toContain(`value="${today}"`);
      expect(pickerHtml).toContain(`aria-label="${today}" aria-pressed="true" aria-current="date"`);
    },
  );

  it('multiplexes subscribeLocalDay onto one shared timer across Prague spring-forward (23h) and fall-back (25h) days', () => {
    vi.stubEnv('TZ', 'Europe/Prague');
    vi.useFakeTimers();

    // Spring-forward: 00:30 CET on 2026-03-29 -> 22.5 real hours until 2026-03-30 00:00 CEST.
    vi.setSystemTime(new Date('2026-03-28T23:30:00Z'));
    expect(localDay()).toBe('2026-03-29');

    const seenA: string[] = [];
    const seenB: string[] = [];
    const unsubA = subscribeLocalDay(() => seenA.push(localDay()));
    const unsubB = subscribeLocalDay(() => seenB.push(localDay()));
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(22.5 * 3_600_000 - 1);
    expect(seenA).toEqual([]);
    expect(seenB).toEqual([]);
    expect(localDay()).toBe('2026-03-29');

    vi.advanceTimersByTime(1);
    expect(localDay()).toBe('2026-03-30');
    expect(seenA).toEqual(['2026-03-30']);
    expect(seenB).toEqual(['2026-03-30']);

    unsubA();
    expect(vi.getTimerCount()).toBe(1);
    unsubB();
    expect(vi.getTimerCount()).toBe(0);

    // Fall-back: 00:30 CEST on 2026-10-25 -> 24.5 real hours until 2026-10-26 00:00 CET.
    vi.setSystemTime(new Date('2026-10-24T22:30:00Z'));
    expect(localDay()).toBe('2026-10-25');

    const seenFall: string[] = [];
    const unsubFall = subscribeLocalDay(() => seenFall.push(localDay()));
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(24.5 * 3_600_000 - 1);
    expect(seenFall).toEqual([]);
    expect(localDay()).toBe('2026-10-25');

    vi.advanceTimersByTime(1);
    expect(localDay()).toBe('2026-10-26');
    expect(seenFall).toEqual(['2026-10-26']);

    unsubFall();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('guards localNoonDate and initialDates against invalid input and timezone shifts', () => {
    for (const tz of ['Europe/Prague', 'UTC', 'America/Los_Angeles'] as const) {
      vi.stubEnv('TZ', tz);
      expect(localDay(localNoonDate('2026-03-29')!)).toBe('2026-03-29');
      expect(localDay(localNoonDate('2026-10-25')!)).toBe('2026-10-25');
      expect(localNoonDate('')).toBeNull();
      expect(localNoonDate('2026-02-29')).toBeNull();
      expect(localNoonDate('invalid')).toBeNull();

      const draft = initialDates({ startDate: '2026-03-29', dueDate: '2026-10-25' }, '2026-03-29');
      expect(draft.startDate).toBe('2026-03-29');
      expect(draft.dueDate).toBe('2026-10-25');
      expect(localDay(draft.month)).toBe('2026-10-25');
    }

    // Explicit today parameter keeps displayDate and cardDateLabel deterministic at year rollover.
    expect(displayDate('2026-12-31', '2026-12-31')).toBe('Dec 31');
    expect(displayDate('2026-12-31', '2027-01-01')).toBe('Dec 31, 2026');
    expect(cardDateLabel({ startDate: '2026-12-31', dueDate: '2027-01-01' }, '2027-01-01')).toBe(
      'Dec 31, 2026 – Jan 1',
    );
  });
});

// --- API round-trip and due-date sorting regression tests ---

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

function returnsRows(sql: string): boolean {
  return /^\s*(select|with|pragma|explain)\b/i.test(sql) || /\breturning\b/i.test(sql);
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
    return columnName !== undefined ? ((row[columnName] as T | null) ?? null) : (row as unknown as T);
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
    const { changes, lastInsertRowid } = this.sqlite.prepare(this.sql).run(...this.params);
    return {
      results: [],
      success: true,
      meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) },
    };
  }

  executeAll<T = Row>(): TestD1Result<T> {
    const statement = this.sqlite.prepare(this.sql);
    if (!returnsRows(this.sql)) {
      const { changes, lastInsertRowid } = statement.run(...this.params);
      return {
        results: [],
        success: true,
        meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) },
      };
    }
    return {
      results: statement.all(...this.params) as unknown as T[],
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

describe('API date-only round-trip and due-date sorting', () => {
  const owner = 'owner@example.invalid';
  let sqlite: DatabaseSync;
  let database: Env['DB'];

  function env(): Env {
    return {
      APP_ENV: 'development',
      DEV_USER_EMAIL: owner,
      DB: database,
      ATTACHMENTS: {} as unknown as Env['ATTACHMENTS'],
    };
  }

  async function apiRequest(path: string, method = 'GET', body?: unknown): Promise<Response> {
    return app.request(
      `http://localhost${path}`,
      body === undefined
        ? { method }
        : {
            method,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
      env(),
    );
  }

  beforeEach(() => {
    sqlite = createSqlite();
    database = new TestD1Database(sqlite) as unknown as D1Database;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    sqlite.close();
  });

  it('round-trips date-only startDate and dueDate through create, edit, copy, and export without shifting across Prague 00:30/23:30 and DST days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('TZ', 'Europe/Prague');
    vi.setSystemTime(new Date('2026-03-28T23:30:00Z')); // 2026-03-29 00:30 CET (spring-forward day)

    const board = (await (await apiRequest('/api/boards', 'POST', { title: 'Dates' })).json()) as {
      id: string;
    };
    const list = (await (
      await apiRequest(`/api/boards/${board.id}/lists`, 'POST', { title: 'Schedule' })
    ).json()) as { id: string };

    // 1. Create card (starts undated)
    const created = (await (
      await apiRequest(`/api/lists/${list.id}/cards`, 'POST', { title: 'Spring DST task' })
    ).json()) as Card;
    expect(created.startDate).toBeNull();
    expect(created.dueDate).toBeNull();

    // 2. Edit to set DST spring-forward startDate and fall-back dueDate at Prague 00:30
    const setDatesRes = await apiRequest(`/api/cards/${created.id}`, 'PATCH', {
      startDate: '2026-03-29',
      dueDate: '2026-10-25',
    });
    expect(setDatesRes.status).toBe(200);
    const withDates = (await setDatesRes.json()) as Card;
    expect(withDates.startDate).toBe('2026-03-29');
    expect(withDates.dueDate).toBe('2026-10-25');

    // 3. Edit title only at Prague 23:30 CEST (2026-03-29T21:30:00Z) — dates must not shift or clear
    vi.setSystemTime(new Date('2026-03-29T21:30:00Z'));
    const renamed = (await (
      await apiRequest(`/api/cards/${created.id}`, 'PATCH', { title: 'Spring DST task (edited)' })
    ).json()) as Card;
    expect(renamed.startDate).toBe('2026-03-29');
    expect(renamed.dueDate).toBe('2026-10-25');

    // 4. Edit dueDate to leap day at Prague fall-back 23:30 CET (2026-10-25T22:30:00Z)
    vi.setSystemTime(new Date('2026-10-25T22:30:00Z'));
    const updated = (await (
      await apiRequest(`/api/cards/${created.id}`, 'PATCH', { dueDate: '2028-02-29' })
    ).json()) as Card;
    expect(updated.startDate).toBe('2026-03-29');
    expect(updated.dueDate).toBe('2028-02-29');

    // 5. Verify raw SQLite storage, card detail, board load, and copy under different timezones
    expect(
      sqlite.prepare('SELECT start_date, due_date FROM cards WHERE id = ?').get(created.id),
    ).toEqual({ start_date: '2026-03-29', due_date: '2028-02-29' });

    const detail = (await (await apiRequest(`/api/cards/${created.id}`)).json()) as CardDetail;
    expect(detail.startDate).toBe('2026-03-29');
    expect(detail.dueDate).toBe('2028-02-29');

    vi.stubEnv('TZ', 'America/Los_Angeles');
    const copyRes = await apiRequest(`/api/cards/${created.id}/copy`, 'POST', {
      title: 'Copied DST task',
    });
    expect(copyRes.status).toBe(201);
    const copied = (await copyRes.json()) as Card;
    expect(copied.startDate).toBe('2026-03-29');
    expect(copied.dueDate).toBe('2028-02-29');

    // 6. Create a second card due on New Year's Eve, clear dueDate on copy while keeping startDate
    const nyeCard = (await (
      await apiRequest(`/api/lists/${list.id}/cards`, 'POST', { title: 'NYE task' })
    ).json()) as Card;
    expect(
      (
        await apiRequest(`/api/cards/${nyeCard.id}`, 'PATCH', {
          startDate: '2026-12-31',
          dueDate: '2027-01-01',
        })
      ).status,
    ).toBe(200);
    expect(
      (await apiRequest(`/api/cards/${copied.id}`, 'PATCH', { dueDate: null })).status,
    ).toBe(200);

    // 7. Export under UTC and verify exact date-only values + export verifier
    vi.stubEnv('TZ', 'UTC');
    const exportRes = await apiRequest(`/api/boards/${board.id}/export`);
    expect(exportRes.status).toBe(200);
    const exportText = await exportRes.text();
    const verifier = runExportVerifier(exportText);
    expect(verifier.status, verifier.stderr).toBe(0);

    const exported = JSON.parse(exportText) as BoardDetail;
    const byId = new Map(exported.lists[0].cards.map((card) => [card.id, card]));
    expect(byId.get(created.id)).toMatchObject({
      startDate: '2026-03-29',
      dueDate: '2028-02-29',
    });
    expect(byId.get(copied.id)).toMatchObject({
      startDate: '2026-03-29',
      dueDate: null,
    });
    expect(byId.get(nyeCard.id)).toMatchObject({
      startDate: '2026-12-31',
      dueDate: '2027-01-01',
    });
  });

  it('sorts a list by dueDate soonest-first, preserving order on ties and placing undated cards last', async () => {
    const board = (await (await apiRequest('/api/boards', 'POST', { title: 'Sort' })).json()) as {
      id: string;
    };
    const list = (await (
      await apiRequest(`/api/boards/${board.id}/lists`, 'POST', { title: 'Queue' })
    ).json()) as { id: string };

    const seed = [
      { title: 'Undated A', dueDate: null },
      { title: 'Fall-back', dueDate: '2026-10-25' },
      { title: 'Spring-forward 1', dueDate: '2026-03-29' },
      { title: 'Spring-forward 2', dueDate: '2026-03-29' },
      { title: 'Undated B', dueDate: null },
      { title: 'Before DST', dueDate: '2026-03-28' },
    ] as const;

    for (const item of seed) {
      const card = (await (
        await apiRequest(`/api/lists/${list.id}/cards`, 'POST', { title: item.title })
      ).json()) as Card;
      if (item.dueDate) {
        const res = await apiRequest(`/api/cards/${card.id}`, 'PATCH', { dueDate: item.dueDate });
        expect(res.status).toBe(200);
      }
    }

    const sortRes = await apiRequest(`/api/lists/${list.id}/sort`, 'POST', { by: 'dueDate' });
    expect(sortRes.status).toBe(204);

    const loaded = (await (await apiRequest(`/api/boards/${board.id}`)).json()) as BoardDetail;
    expect(loaded.lists[0].cards.map((c) => [c.title, c.dueDate])).toEqual([
      ['Before DST', '2026-03-28'],
      ['Spring-forward 1', '2026-03-29'],
      ['Spring-forward 2', '2026-03-29'],
      ['Fall-back', '2026-10-25'],
      ['Undated A', null],
      ['Undated B', null],
    ]);
  });
});
