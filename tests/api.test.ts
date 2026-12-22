import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  expect(await readJson<ErrorBody>(response)).toMatchObject({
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
    sqlite.close();
  });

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

    const outsiderBoard = await request(outsider, `/api/boards/${board.id}`);
    await expectError(outsiderBoard, 404, 'NOT_FOUND', 'Board not found.');

    const outsiderCard = await request(outsider, `/api/cards/${card.id}`);
    await expectError(outsiderCard, 404, 'NOT_FOUND', 'Card not found.');

    const outsiderPatch = await request(
      outsider,
      `/api/boards/${board.id}`,
      jsonRequest('PATCH', { title: 'Nope' }),
    );
    await expectError(outsiderPatch, 404, 'NOT_FOUND', 'Board not found.');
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
});
