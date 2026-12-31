import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Board, BoardDetail, CardDetail } from '@tact/shared';
import type { Env } from '../apps/api/src/env';
import app from '../apps/api/src/index';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const scriptPath = join(repositoryRoot, 'scripts', 'backup-d1.mjs');
const migrationsDirectory = join(repositoryRoot, 'apps', 'api', 'migrations');
const wranglerEntry = join(
  repositoryRoot,
  'node_modules',
  'wrangler',
  'bin',
  'wrangler.js',
);

const migrationSql = readdirSync(migrationsDirectory)
  .filter((file) => file.endsWith('.sql'))
  .sort()
  .map((file) => readFileSync(join(migrationsDirectory, file), 'utf8'));

const hasNodeSqlite = typeof DatabaseSync === 'function';
const hasSqlite3Cli =
  spawnSync('sqlite3', ['--version'], { encoding: 'utf8' }).status === 0;
const canRunWranglerLocalD1 =
  process.env.TACT_RUN_WRANGLER_D1_TESTS === '1' && existsSync(wranglerEntry);

const FIXTURES = {
  ownerId: '11111111-1111-4111-8111-111111111111',
  ownerEmail: 'owner@example.invalid',
  memberId: '22222222-2222-4222-8222-222222222222',
  memberEmail: 'member@example.invalid',
  activeBoardId: '33333333-3333-4333-8333-333333333331',
  activeBoardTitle: 'Příliš žlutý Roadmap',
  activeBoardDescription: "Line 1 with O'Brien's \"notes\"\nLine 2 — ČŠŘŽ",
  archivedBoardId: '33333333-3333-4333-8333-333333333332',
  archivedBoardTitle: 'Retired Q1 Board',
  todoListId: '44444444-4444-4444-8444-444444444441',
  doneListId: '44444444-4444-4444-8444-444444444442',
  archivedListId: '44444444-4444-4444-8444-444444444443',
  cardAlphaId: '55555555-5555-4555-8555-555555555551',
  cardAlphaTitle: "Verify D1 restore — Žluťoučký 'kůň'",
  cardAlphaDescription: "Step 1: dump\nStep 2: restore\nStep 3: check 'quotes'",
  cardCoverId: '55555555-5555-4555-8555-555555555552',
  cardArchivedId: '55555555-5555-4555-8555-555555555553',
  labelUrgentId: '66666666-6666-4666-8666-666666666661',
  labelCzechId: '66666666-6666-4666-8666-666666666662',
  checklistGroupId: '77777777-7777-4777-8777-777777777771',
  itemGroupedId: '88888888-8888-4888-8888-888888888881',
  itemUngroupedId: '88888888-8888-4888-8888-888888888882',
  commentEditedId: '99999999-9999-4999-8999-999999999991',
  commentEditedBody: "Updated note with 'apostrophe'\nand Czech řšž",
  commentPlainId: '99999999-9999-4999-8999-999999999992',
  commentPlainBody: 'Initial triage complete.',
  coverAttachmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  coverObjectKey:
    'cards/55555555-5555-4555-8555-555555555552/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  specAttachmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  specObjectKey:
    'cards/55555555-5555-4555-8555-555555555551/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  pendingDeleteKey: 'cards/deleted-card/stale-attachment-key',
  t0: '2026-06-01T10:00:00.000Z',
  t1: '2026-06-02T12:30:00.000Z',
  t2: '2026-06-03T15:45:00.000Z',
} as const;

const EXPECTED_ROW_COUNTS = {
  users: 2,
  boards: 2,
  board_members: 3,
  lists: 3,
  cards: 3,
  card_members: 2,
  labels: 2,
  card_labels: 2,
  checklists: 1,
  checklist_items: 2,
  comments: 2,
  attachments: 2,
  pending_file_deletes: 1,
  owner_sessions: 1,
  login_limits: 1,
} as const;

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'tact-backup-d1-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runBackupScript(args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  });
}

function seedRepresentativeData(db: DatabaseSync) {
  db.exec('PRAGMA foreign_keys = ON;');

  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    FIXTURES.ownerId,
    FIXTURES.ownerEmail,
    FIXTURES.t0,
  );
  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    FIXTURES.memberId,
    FIXTURES.memberEmail,
    FIXTURES.t0,
  );

  db.prepare(
    'INSERT INTO boards (id, title, description, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    FIXTURES.activeBoardId,
    FIXTURES.activeBoardTitle,
    FIXTURES.activeBoardDescription,
    FIXTURES.t0,
    FIXTURES.t1,
    null,
  );
  db.prepare(
    'INSERT INTO boards (id, title, description, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    FIXTURES.archivedBoardId,
    FIXTURES.archivedBoardTitle,
    'Archived description',
    FIXTURES.t0,
    FIXTURES.t1,
    FIXTURES.t2,
  );

  const insertMember = db.prepare(
    'INSERT INTO board_members (board_id, user_id, role, starred, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  insertMember.run(
    FIXTURES.activeBoardId,
    FIXTURES.ownerId,
    'owner',
    1,
    FIXTURES.t0,
  );
  insertMember.run(
    FIXTURES.activeBoardId,
    FIXTURES.memberId,
    'member',
    0,
    FIXTURES.t0,
  );
  insertMember.run(
    FIXTURES.archivedBoardId,
    FIXTURES.ownerId,
    'owner',
    0,
    FIXTURES.t0,
  );

  const insertList = db.prepare(
    'INSERT INTO lists (id, board_id, title, position, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  insertList.run(
    FIXTURES.todoListId,
    FIXTURES.activeBoardId,
    'To Do',
    1024,
    FIXTURES.t0,
    FIXTURES.t0,
    null,
  );
  insertList.run(
    FIXTURES.doneListId,
    FIXTURES.activeBoardId,
    'Done',
    2048.5,
    FIXTURES.t0,
    FIXTURES.t1,
    null,
  );
  insertList.run(
    FIXTURES.archivedListId,
    FIXTURES.activeBoardId,
    'Old Sprint',
    3072,
    FIXTURES.t0,
    FIXTURES.t1,
    FIXTURES.t2,
  );

  const insertCard = db.prepare(
    `INSERT INTO cards (
      id, list_id, title, description, start_date, due_date, completed,
      assignee_id, cover_color, cover_attachment_id, position, created_at, updated_at, archived_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertCard.run(
    FIXTURES.cardAlphaId,
    FIXTURES.todoListId,
    FIXTURES.cardAlphaTitle,
    FIXTURES.cardAlphaDescription,
    '2026-06-05',
    '2026-06-12',
    0,
    FIXTURES.ownerId,
    '#2d6cdf',
    null,
    1024,
    FIXTURES.t0,
    FIXTURES.t1,
    null,
  );
  insertCard.run(
    FIXTURES.cardCoverId,
    FIXTURES.doneListId,
    'Release mockup',
    'Card with image attachment cover',
    null,
    '2026-06-10',
    1,
    FIXTURES.memberId,
    null,
    null,
    1024,
    FIXTURES.t0,
    FIXTURES.t2,
    null,
  );
  insertCard.run(
    FIXTURES.cardArchivedId,
    FIXTURES.archivedListId,
    'Archived task',
    'Preserved across backup and restore',
    null,
    null,
    0,
    null,
    null,
    null,
    1024,
    FIXTURES.t0,
    FIXTURES.t1,
    FIXTURES.t2,
  );

  const insertAttachment = db.prepare(
    'INSERT INTO attachments (id, card_id, user_id, object_key, filename, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insertAttachment.run(
    FIXTURES.coverAttachmentId,
    FIXTURES.cardCoverId,
    FIXTURES.ownerId,
    FIXTURES.coverObjectKey,
    'cover-preview.png',
    'image/png',
    2048,
    FIXTURES.t1,
  );
  insertAttachment.run(
    FIXTURES.specAttachmentId,
    FIXTURES.cardAlphaId,
    FIXTURES.memberId,
    FIXTURES.specObjectKey,
    'restore-plan.pdf',
    'application/pdf',
    4096,
    FIXTURES.t2,
  );

  // Set circular FK (cards.cover_attachment_id -> attachments.id while attachments.card_id -> cards.id).
  db.prepare('UPDATE cards SET cover_attachment_id = ? WHERE id = ?').run(
    FIXTURES.coverAttachmentId,
    FIXTURES.cardCoverId,
  );

  const insertCardMember = db.prepare(
    'INSERT INTO card_members (card_id, user_id) VALUES (?, ?)',
  );
  insertCardMember.run(FIXTURES.cardAlphaId, FIXTURES.ownerId);
  insertCardMember.run(FIXTURES.cardAlphaId, FIXTURES.memberId);

  const insertLabel = db.prepare(
    'INSERT INTO labels (id, board_id, name, color) VALUES (?, ?, ?, ?)',
  );
  insertLabel.run(
    FIXTURES.labelUrgentId,
    FIXTURES.activeBoardId,
    'Urgent',
    '#ef4444',
  );
  insertLabel.run(
    FIXTURES.labelCzechId,
    FIXTURES.activeBoardId,
    'Český štítek',
    '#22c55e',
  );

  const insertCardLabel = db.prepare(
    'INSERT INTO card_labels (card_id, label_id) VALUES (?, ?)',
  );
  insertCardLabel.run(FIXTURES.cardAlphaId, FIXTURES.labelUrgentId);
  insertCardLabel.run(FIXTURES.cardAlphaId, FIXTURES.labelCzechId);

  db.prepare(
    'INSERT INTO checklists (id, card_id, title, position) VALUES (?, ?, ?, ?)',
  ).run(FIXTURES.checklistGroupId, FIXTURES.cardAlphaId, 'Release gates', 1);

  const insertItem = db.prepare(
    'INSERT INTO checklist_items (id, card_id, checklist_id, title, completed, position) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertItem.run(
    FIXTURES.itemGroupedId,
    FIXTURES.cardAlphaId,
    FIXTURES.checklistGroupId,
    'Verify SQLite integrity',
    1,
    1,
  );
  insertItem.run(
    FIXTURES.itemUngroupedId,
    FIXTURES.cardAlphaId,
    null,
    'Legacy ungrouped check',
    0,
    2,
  );

  const insertComment = db.prepare(
    'INSERT INTO comments (id, card_id, user_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertComment.run(
    FIXTURES.commentPlainId,
    FIXTURES.cardAlphaId,
    FIXTURES.ownerId,
    FIXTURES.commentPlainBody,
    FIXTURES.t0,
    null,
  );
  insertComment.run(
    FIXTURES.commentEditedId,
    FIXTURES.cardAlphaId,
    FIXTURES.memberId,
    FIXTURES.commentEditedBody,
    FIXTURES.t1,
    FIXTURES.t2,
  );

  db.prepare('INSERT INTO pending_file_deletes (object_key) VALUES (?)').run(
    FIXTURES.pendingDeleteKey,
  );
  db.prepare(
    'INSERT INTO owner_sessions (digest, expires) VALUES (?, ?)',
  ).run('a'.repeat(64), 1900000000);
  db.prepare(
    'INSERT INTO login_limits (bucket, attempts, expires) VALUES (?, ?, ?)',
  ).run('ip:127.0.0.1', 1, 1900000000);
}

function createSeededSqliteFile(filePath: string) {
  const db = new DatabaseSync(filePath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    for (const sql of migrationSql) {
      db.exec(sql);
    }
    seedRepresentativeData(db);
  } finally {
    db.close();
  }
}

function assertRestoredDatabaseMatchesFixture(
  db: DatabaseSync,
  options: { expectClearedPendingDeletes: boolean },
) {
  db.exec('PRAGMA foreign_keys = ON;');

  const integrity = db.prepare('PRAGMA integrity_check;').all() as Array<{
    integrity_check: string;
  }>;
  expect(integrity).toEqual([{ integrity_check: 'ok' }]);
  expect(db.prepare('PRAGMA foreign_key_check;').all()).toEqual([]);

  const expectedCounts: Record<string, number> = {
    ...EXPECTED_ROW_COUNTS,
    pending_file_deletes: options.expectClearedPendingDeletes ? 0 : 1,
  };
  for (const [table, expectedCount] of Object.entries(expectedCounts)) {
    const row = db
      .prepare(`SELECT count(*) AS count FROM "${table}"`)
      .get() as { count: number };
    expect(row.count, `row count for ${table}`).toBe(expectedCount);
  }

  const activeBoard = db
    .prepare(
      'SELECT id, title, description, archived_at FROM boards WHERE id = ?',
    )
    .get(FIXTURES.activeBoardId) as Record<string, unknown>;
  expect(activeBoard).toEqual({
    id: FIXTURES.activeBoardId,
    title: FIXTURES.activeBoardTitle,
    description: FIXTURES.activeBoardDescription,
    archived_at: null,
  });

  const archivedBoard = db
    .prepare('SELECT id, title, archived_at FROM boards WHERE id = ?')
    .get(FIXTURES.archivedBoardId) as Record<string, unknown>;
  expect(archivedBoard).toEqual({
    id: FIXTURES.archivedBoardId,
    title: FIXTURES.archivedBoardTitle,
    archived_at: FIXTURES.t2,
  });

  const alphaCard = db
    .prepare(
      `SELECT id, list_id, title, description, start_date, due_date, completed,
              assignee_id, cover_color, cover_attachment_id, position, archived_at
       FROM cards WHERE id = ?`,
    )
    .get(FIXTURES.cardAlphaId) as Record<string, unknown>;
  expect(alphaCard).toEqual({
    id: FIXTURES.cardAlphaId,
    list_id: FIXTURES.todoListId,
    title: FIXTURES.cardAlphaTitle,
    description: FIXTURES.cardAlphaDescription,
    start_date: '2026-06-05',
    due_date: '2026-06-12',
    completed: 0,
    assignee_id: FIXTURES.ownerId,
    cover_color: '#2d6cdf',
    cover_attachment_id: null,
    position: 1024,
    archived_at: null,
  });

  const coverCard = db
    .prepare(
      'SELECT id, completed, cover_attachment_id FROM cards WHERE id = ?',
    )
    .get(FIXTURES.cardCoverId) as Record<string, unknown>;
  expect(coverCard).toEqual({
    id: FIXTURES.cardCoverId,
    completed: 1,
    cover_attachment_id: FIXTURES.coverAttachmentId,
  });

  const editedComment = db
    .prepare(
      'SELECT id, card_id, user_id, body, created_at, updated_at FROM comments WHERE id = ?',
    )
    .get(FIXTURES.commentEditedId) as Record<string, unknown>;
  expect(editedComment).toEqual({
    id: FIXTURES.commentEditedId,
    card_id: FIXTURES.cardAlphaId,
    user_id: FIXTURES.memberId,
    body: FIXTURES.commentEditedBody,
    created_at: FIXTURES.t1,
    updated_at: FIXTURES.t2,
  });

  const attachments = db
    .prepare(
      'SELECT id, card_id, user_id, object_key, filename, content_type, size, created_at FROM attachments ORDER BY id',
    )
    .all();
  expect(attachments).toEqual([
    {
      id: FIXTURES.coverAttachmentId,
      card_id: FIXTURES.cardCoverId,
      user_id: FIXTURES.ownerId,
      object_key: FIXTURES.coverObjectKey,
      filename: 'cover-preview.png',
      content_type: 'image/png',
      size: 2048,
      created_at: FIXTURES.t1,
    },
    {
      id: FIXTURES.specAttachmentId,
      card_id: FIXTURES.cardAlphaId,
      user_id: FIXTURES.memberId,
      object_key: FIXTURES.specObjectKey,
      filename: 'restore-plan.pdf',
      content_type: 'application/pdf',
      size: 4096,
      created_at: FIXTURES.t2,
    },
  ]);
}

type SqlValue = string | number | bigint | null | Uint8Array;
type Row = Record<string, unknown>;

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

class RestoredD1Statement {
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly sql: string,
    private readonly params: readonly SqlValue[] = [],
  ) {}

  bind(...values: unknown[]): RestoredD1Statement {
    return new RestoredD1Statement(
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
    const stmt = this.sqlite.prepare(this.sql);
    stmt.setReturnArrays(true);
    return stmt.all(...this.params) as unknown as T[];
  }

  async all<T = Row>() {
    return this.executeAll<T>();
  }

  async run<T = Row>() {
    const { changes, lastInsertRowid } = this.sqlite
      .prepare(this.sql)
      .run(...this.params);
    return {
      results: [] as T[],
      success: true as const,
      meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) },
    };
  }

  executeAll<T = Row>() {
    const stmt = this.sqlite.prepare(this.sql);
    if (!returnsRows(this.sql)) {
      const { changes, lastInsertRowid } = stmt.run(...this.params);
      return {
        results: [] as T[],
        success: true as const,
        meta: {
          changes: Number(changes),
          last_row_id: Number(lastInsertRowid),
        },
      };
    }
    return {
      results: stmt.all(...this.params) as unknown as T[],
      success: true as const,
      meta: { changes: 0, last_row_id: 0 },
    };
  }
}

class RestoredD1Database {
  constructor(private readonly sqlite: DatabaseSync) {}

  prepare(query: string): RestoredD1Statement {
    return new RestoredD1Statement(this.sqlite, query);
  }

  async batch(statements: RestoredD1Statement[]) {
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

function findSqliteFileInDir(dir: string): string | null {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findSqliteFileInDir(full);
      if (nested) return nested;
    } else if (/\.(?:sqlite|sqlite3|db)$/i.test(entry.name)) {
      return full;
    }
  }
  return null;
}

describe('backup-d1 CLI guardrails', () => {
  it('prints usage and exits 0 on --help', () => {
    const result = runBackupScript(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('backup-d1.mjs backup');
    expect(result.stdout).toContain('restore-sqlite');
    expect(result.stdout).toContain('restore-local');
  });

  it('refuses --remote backup against development wrangler.jsonc', () => {
    withTempDir((dir) => {
      const result = runBackupScript([
        'backup',
        '--remote',
        '--config',
        'wrangler.jsonc',
        '--output',
        join(dir, 'should-not-exist.sql'),
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('wrangler.jsonc');
      expect(existsSync(join(dir, 'should-not-exist.sql'))).toBe(false);
    });
  });

  it('refuses --remote backup when config file is missing', () => {
    withTempDir((dir) => {
      const result = runBackupScript([
        'backup',
        '--remote',
        '--config',
        join(dir, 'missing-wrangler.local.jsonc'),
        '--output',
        join(dir, 'out.sql'),
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Wrangler config not found');
    });
  });

  it('refuses writing backup output or restore target inside the repository', () => {
    withTempDir((dir) => {
      const sourceDb = join(dir, 'source.sqlite');
      createSeededSqliteFile(sourceDb);

      const backupInsideRepo = runBackupScript([
        'backup',
        '--sqlite',
        sourceDb,
        '--output',
        join(repositoryRoot, '..tact-inside-repo.sql'),
      ]);
      expect(backupInsideRepo.status).toBe(1);
      expect(backupInsideRepo.stderr).toContain('inside repository');

      const dumpPath = join(dir, 'valid.sql');
      expect(
        runBackupScript(['backup', '--sqlite', sourceDb, '--output', dumpPath])
          .status,
      ).toBe(0);

      const restoreInsideRepo = runBackupScript([
        'restore-sqlite',
        '--input',
        dumpPath,
        '--output',
        join(repositoryRoot, 'restored.sqlite'),
      ]);
      expect(restoreInsideRepo.status).toBe(1);
      expect(restoreInsideRepo.stderr).toContain('inside repository');

      const localInsideRepo = runBackupScript([
        'restore-local',
        '--input',
        dumpPath,
        '--persist-to',
        join(repositoryRoot, '.wrangler', 'state'),
      ]);
      expect(localInsideRepo.status).toBe(1);
      expect(localInsideRepo.stderr).toContain('inside repository');
    });
  });

  it('refuses overwriting an existing backup file unless --force is passed', () => {
    withTempDir((dir) => {
      const sourceDb = join(dir, 'source.sqlite');
      createSeededSqliteFile(sourceDb);
      const outputPath = join(dir, 'existing.sql');
      writeFileSync(outputPath, '-- sentinel\n', 'utf8');

      const blocked = runBackupScript([
        'backup',
        '--sqlite',
        sourceDb,
        '--output',
        outputPath,
      ]);
      expect(blocked.status).toBe(1);
      expect(blocked.stderr).toContain('already exists');
      expect(readFileSync(outputPath, 'utf8')).toBe('-- sentinel\n');

      const forced = runBackupScript([
        'backup',
        '--sqlite',
        sourceDb,
        '--output',
        outputPath,
        '--force',
      ]);
      expect(forced.status).toBe(0);
      expect(readFileSync(outputPath, 'utf8')).toContain('CREATE TABLE');
    });
  });

  it('rejects truncated SQL, missing Tact tables, and foreign-key violations during verify', () => {
    withTempDir((dir) => {
      const sourceDb = join(dir, 'source.sqlite');
      createSeededSqliteFile(sourceDb);
      const validDump = join(dir, 'valid.sql');
      expect(
        runBackupScript(['backup', '--sqlite', sourceDb, '--output', validDump])
          .status,
      ).toBe(0);
      const validSql = readFileSync(validDump, 'utf8');

      const truncatedPath = join(dir, 'truncated.sql');
      writeFileSync(truncatedPath, validSql.slice(0, -10), 'utf8');
      const truncatedResult = runBackupScript([
        'verify',
        '--input',
        truncatedPath,
      ]);
      expect(truncatedResult.status).toBe(1);

      const missingTablesPath = join(dir, 'partial-schema.sql');
      writeFileSync(
        missingTablesPath,
        'CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL, created_at TEXT NOT NULL);\n',
        'utf8',
      );
      const missingTablesResult = runBackupScript([
        'verify',
        '--input',
        missingTablesPath,
      ]);
      expect(missingTablesResult.status).toBe(1);
      expect(missingTablesResult.stderr).toContain('missing required Tact table');

      const brokenFkPath = join(dir, 'broken-fk.sql');
      const danglingComment = `INSERT INTO "comments" ("id", "card_id", "user_id", "body", "created_at", "updated_at") VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '00000000-0000-4000-8000-000000000000', '${FIXTURES.ownerId}', 'orphan', '${FIXTURES.t0}', NULL);\n`;
      writeFileSync(brokenFkPath, `${validSql}\n${danglingComment}`, 'utf8');
      const brokenFkResult = runBackupScript([
        'verify',
        '--input',
        brokenFkPath,
      ]);
      expect(brokenFkResult.status).toBe(1);
      expect(brokenFkResult.stderr).toContain('foreign_key_check');
    });
  });
});

describe('D1 backup + restore verification (throwaway local SQLite)', () => {
  it.skipIf(!hasNodeSqlite)(
    'backs up and restores seeded boards, cards, comments, attachments metadata, triggers, and API reads',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'tact-backup-roundtrip-'));
      try {
        const sourceDbPath = join(dir, 'source.sqlite');
        const backupSqlPath = join(dir, 'backups', 'tact-backup.sql');
        const restoredKeepPendingPath = join(dir, 'restored-raw.sqlite');
        const restoredCleanPath = join(dir, 'restored-clean.sqlite');

        createSeededSqliteFile(sourceDbPath);

        const backupResult = runBackupScript([
          'backup',
          '--sqlite',
          sourceDbPath,
          '--output',
          backupSqlPath,
          '--json',
        ]);
        expect(backupResult.status, backupResult.stderr).toBe(0);
        expect(existsSync(backupSqlPath)).toBe(true);
        expect(statSync(backupSqlPath).size).toBeGreaterThan(0);
        if (process.platform !== 'win32') {
          expect(statSync(backupSqlPath).mode & 0o777).toBe(0o600);
        }

        const backupReport = JSON.parse(backupResult.stdout) as {
          mode: string;
          verified: boolean;
          verification: {
            integrity: string;
            foreignKeyViolations: number;
            counts: Record<string, number>;
            pendingFileDeletesWarning: boolean;
          };
        };
        expect(backupReport.mode).toBe('sqlite');
        expect(backupReport.verified).toBe(true);
        expect(backupReport.verification.integrity).toBe('ok');
        expect(backupReport.verification.foreignKeyViolations).toBe(0);
        expect(backupReport.verification.pendingFileDeletesWarning).toBe(true);
        expect(backupResult.stderr).toContain('pending_file_deletes');
        for (const [table, count] of Object.entries(EXPECTED_ROW_COUNTS)) {
          expect(backupReport.verification.counts[table]).toBe(count);
        }

        // Restore without clearing pending_file_deletes preserves exact snapshot rows.
        const rawRestoreResult = runBackupScript([
          'restore-sqlite',
          '--input',
          backupSqlPath,
          '--output',
          restoredKeepPendingPath,
          '--json',
        ]);
        expect(rawRestoreResult.status, rawRestoreResult.stderr).toBe(0);
        const rawDb = new DatabaseSync(restoredKeepPendingPath);
        try {
          assertRestoredDatabaseMatchesFixture(rawDb, {
            expectClearedPendingDeletes: false,
          });
        } finally {
          rawDb.close();
        }

        // Restore with --clear-pending-deletes clears the R2 delete outbox while keeping all user data.
        const cleanRestoreResult = runBackupScript([
          'restore-sqlite',
          '--input',
          backupSqlPath,
          '--output',
          restoredCleanPath,
          '--clear-pending-deletes',
          '--json',
        ]);
        expect(cleanRestoreResult.status, cleanRestoreResult.stderr).toBe(0);
        const cleanReport = JSON.parse(cleanRestoreResult.stdout) as {
          clearedPendingDeletes: boolean;
          verification: {
            counts: Record<string, number>;
            pendingFileDeletesWarning: boolean;
            triggers: string[];
          };
        };
        expect(cleanReport.clearedPendingDeletes).toBe(true);
        expect(cleanReport.verification.counts.pending_file_deletes).toBe(0);
        expect(cleanReport.verification.pendingFileDeletesWarning).toBe(false);
        expect(cleanReport.verification.triggers).toEqual(
          expect.arrayContaining([
            'clear_assignments',
            'clear_card_members',
            'keep_owner_on_leave',
            'keep_owner_on_role_change',
            'queue_attachment_cleanup',
          ]),
        );

        const restoredDb = new DatabaseSync(restoredCleanPath);
        try {
          assertRestoredDatabaseMatchesFixture(restoredDb, {
            expectClearedPendingDeletes: true,
          });

          // Verify Tact's Worker API reads restored boards, cards, comments, and attachment metadata.
          const env: Env = {
            APP_ENV: 'development',
            DEV_USER_EMAIL: FIXTURES.ownerEmail,
            DB: new RestoredD1Database(restoredDb) as unknown as Env['DB'],
            ATTACHMENTS: {} as unknown as Env['ATTACHMENTS'],
          };

          const boardsRes = await app.request(
            'http://localhost/api/boards',
            undefined,
            env,
          );
          expect(boardsRes.status).toBe(200);
          const activeBoards = (await boardsRes.json()) as Board[];
          expect(activeBoards).toHaveLength(1);
          expect(activeBoards[0]).toMatchObject({
            id: FIXTURES.activeBoardId,
            title: FIXTURES.activeBoardTitle,
            description: FIXTURES.activeBoardDescription,
            role: 'owner',
            starred: true,
          });

          const archivedBoardsRes = await app.request(
            'http://localhost/api/boards?archived=true',
            undefined,
            env,
          );
          expect(archivedBoardsRes.status).toBe(200);
          const archivedBoards = (await archivedBoardsRes.json()) as Board[];
          expect(archivedBoards).toHaveLength(1);
          expect(archivedBoards[0].id).toBe(FIXTURES.archivedBoardId);

          const detailRes = await app.request(
            `http://localhost/api/boards/${FIXTURES.activeBoardId}`,
            undefined,
            env,
          );
          expect(detailRes.status).toBe(200);
          const detail = (await detailRes.json()) as BoardDetail;
          expect(detail.lists.map((list) => list.id)).toEqual([
            FIXTURES.todoListId,
            FIXTURES.doneListId,
          ]);

          const alphaRes = await app.request(
            `http://localhost/api/cards/${FIXTURES.cardAlphaId}`,
            undefined,
            env,
          );
          expect(alphaRes.status).toBe(200);
          const alphaCard = (await alphaRes.json()) as CardDetail;
          expect(alphaCard.title).toBe(FIXTURES.cardAlphaTitle);
          expect(alphaCard.description).toBe(FIXTURES.cardAlphaDescription);
          expect(alphaCard.startDate).toBe('2026-06-05');
          expect(alphaCard.dueDate).toBe('2026-06-12');
          expect(alphaCard.coverColor).toBe('#2d6cdf');
          expect(alphaCard.labels).toHaveLength(2);
          expect(alphaCard.checklists).toHaveLength(1);
          expect(alphaCard.checklist).toHaveLength(2);
          expect(alphaCard.comments).toHaveLength(2);
          expect(alphaCard.comments[0]).toMatchObject({
            id: FIXTURES.commentEditedId,
            body: FIXTURES.commentEditedBody,
            updatedAt: FIXTURES.t2,
          });
          expect(alphaCard.attachments).toEqual([
            {
              id: FIXTURES.specAttachmentId,
              cardId: FIXTURES.cardAlphaId,
              userId: FIXTURES.memberId,
              filename: 'restore-plan.pdf',
              contentType: 'application/pdf',
              size: 4096,
              createdAt: FIXTURES.t2,
            },
          ]);

          const coverRes = await app.request(
            `http://localhost/api/cards/${FIXTURES.cardCoverId}`,
            undefined,
            env,
          );
          expect(coverRes.status).toBe(200);
          const coverCard = (await coverRes.json()) as CardDetail;
          expect(coverCard.coverAttachmentId).toBe(FIXTURES.coverAttachmentId);
          expect(coverCard.attachments).toHaveLength(1);
          expect(coverCard.attachments[0].filename).toBe('cover-preview.png');

          // Verify DB triggers survived restore.
          restoredDb
            .prepare(
              'DELETE FROM board_members WHERE board_id = ? AND user_id = ?',
            )
            .run(FIXTURES.activeBoardId, FIXTURES.ownerId);
          const ownersLeft = restoredDb
            .prepare(
              "SELECT count(*) AS count FROM board_members WHERE board_id = ? AND role = 'owner'",
            )
            .get(FIXTURES.activeBoardId) as { count: number };
          expect(ownersLeft.count).toBe(1);

          restoredDb
            .prepare('DELETE FROM attachments WHERE id = ?')
            .run(FIXTURES.specAttachmentId);
          const queued = restoredDb
            .prepare('SELECT object_key FROM pending_file_deletes')
            .all() as Array<{ object_key: string }>;
          expect(queued).toEqual([{ object_key: FIXTURES.specObjectKey }]);
        } finally {
          restoredDb.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('D1 backup + restore verification (sqlite3 CLI)', () => {
  it.skipIf(!hasNodeSqlite || !hasSqlite3Cli)(
    'round-trips backup SQL through sqlite3 CLI restore and verifies sqlite3 .dump output',
    () => {
      withTempDir((dir) => {
        const sourceDbPath = join(dir, 'source.sqlite');
        const scriptDumpPath = join(dir, 'script-backup.sql');
        const cliRestoredPath = join(dir, 'cli-restored.sqlite');
        const cliDumpPath = join(dir, 'cli-dump.sql');

        createSeededSqliteFile(sourceDbPath);

        const backupResult = runBackupScript([
          'backup',
          '--sqlite',
          sourceDbPath,
          '--output',
          scriptDumpPath,
        ]);
        expect(backupResult.status, backupResult.stderr).toBe(0);

        const loadResult = spawnSync('sqlite3', [cliRestoredPath], {
          input: readFileSync(scriptDumpPath, 'utf8'),
          encoding: 'utf8',
        });
        expect(loadResult.status, loadResult.stderr).toBe(0);

        const restoredDb = new DatabaseSync(cliRestoredPath);
        try {
          assertRestoredDatabaseMatchesFixture(restoredDb, {
            expectClearedPendingDeletes: false,
          });
        } finally {
          restoredDb.close();
        }

        // Verify scripts/backup-d1.mjs verify also accepts a native sqlite3 .dump (with BEGIN/COMMIT).
        const dumpResult = spawnSync('sqlite3', [sourceDbPath, '.dump'], {
          encoding: 'utf8',
        });
        expect(dumpResult.status, dumpResult.stderr).toBe(0);
        writeFileSync(cliDumpPath, dumpResult.stdout, 'utf8');

        const verifyResult = runBackupScript([
          'verify',
          '--input',
          cliDumpPath,
          '--json',
        ]);
        expect(verifyResult.status, verifyResult.stderr).toBe(0);
        const report = JSON.parse(verifyResult.stdout) as {
          verification: {
            integrity: string;
            foreignKeyViolations: number;
            counts: Record<string, number>;
          };
        };
        expect(report.verification.integrity).toBe('ok');
        expect(report.verification.foreignKeyViolations).toBe(0);
        for (const [table, count] of Object.entries(EXPECTED_ROW_COUNTS)) {
          expect(report.verification.counts[table]).toBe(count);
        }
      });
    },
  );
});

describe('D1 backup + restore verification (Wrangler local D1)', () => {
  it.skipIf(!hasNodeSqlite || !canRunWranglerLocalD1)(
    'exports and restores a throwaway local Wrangler D1 database (opt-in via TACT_RUN_WRANGLER_D1_TESTS=1)',
    () => {
      withTempDir((dir) => {
        const sourceStateDir = join(dir, 'wrangler-src');
        const targetStateDir = join(dir, 'wrangler-dst');
        const backupSqlPath = join(dir, 'wrangler-backup.sql');

        const migrateResult = spawnSync(
          process.execPath,
          [
            wranglerEntry,
            'd1',
            'migrations',
            'apply',
            'DB',
            '--local',
            '--persist-to',
            sourceStateDir,
            '--config',
            'wrangler.jsonc',
          ],
          {
            cwd: repositoryRoot,
            encoding: 'utf8',
            env: {
              ...process.env,
              CI: 'true',
              WRANGLER_SEND_METRICS: 'false',
            },
          },
        );
        expect(migrateResult.status, migrateResult.stderr).toBe(0);

        const sourceSqliteFile = findSqliteFileInDir(sourceStateDir);
        expect(sourceSqliteFile).not.toBeNull();
        const sourceDb = new DatabaseSync(sourceSqliteFile!);
        try {
          seedRepresentativeData(sourceDb);
        } finally {
          sourceDb.close();
        }

        const backupResult = runBackupScript([
          'backup',
          '--local',
          '--persist-to',
          sourceStateDir,
          '--output',
          backupSqlPath,
          '--json',
        ]);
        expect(backupResult.status, backupResult.stderr).toBe(0);

        const restoreResult = runBackupScript([
          'restore-local',
          '--input',
          backupSqlPath,
          '--persist-to',
          targetStateDir,
          '--clear-pending-deletes',
          '--json',
        ]);
        expect(restoreResult.status, restoreResult.stderr).toBe(0);

        const restoredSqliteFile = findSqliteFileInDir(targetStateDir);
        expect(restoredSqliteFile).not.toBeNull();
        const restoredDb = new DatabaseSync(restoredSqliteFile!);
        try {
          assertRestoredDatabaseMatchesFixture(restoredDb, {
            expectClearedPendingDeletes: true,
          });
        } finally {
          restoredDb.close();
        }
      });
    },
    60_000,
  );
});
