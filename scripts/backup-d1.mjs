#!/usr/bin/env node
/**
 * Guarded D1 backup, SQL verification, and throwaway local restore CLI for Tact.
 *
 * Subcommands:
 *   backup         Export D1 (--remote | --local) or a SQLite file (--sqlite) to a SQL file
 *                  outside the repository and verify it by restoring into an in-memory DB.
 *   verify         Restore a SQL dump into an ephemeral in-memory DB (or --restore-db file)
 *                  and assert integrity_check, foreign_key_check, and core Tact tables.
 *   restore-sqlite Restore a SQL dump into a fresh throwaway local SQLite file outside the repo.
 *   restore-local  Restore a SQL dump into a fresh throwaway local Wrangler D1 state directory.
 *
 * This script never restores to a remote Cloudflare D1 database and never backs up R2 blobs.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const DEFAULT_DB_BINDING = 'DB';
export const DEFAULT_REMOTE_CONFIG = 'wrangler.local.jsonc';
export const DEFAULT_LOCAL_CONFIG = 'wrangler.jsonc';

export const REQUIRED_TACT_TABLES = [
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
];

const USAGE = `Usage:
  node scripts/backup-d1.mjs backup (--remote | --local | --sqlite <db>) --output <file.sql> [options]
  node scripts/backup-d1.mjs verify --input <file.sql> [options]
  node scripts/backup-d1.mjs restore-sqlite --input <file.sql> --output <file.sqlite> [options]
  node scripts/backup-d1.mjs restore-local --input <file.sql> --persist-to <dir> [options]

Backup options:
  --remote                 Export remote Cloudflare D1 via Wrangler (requires non-dev config)
  --local                  Export local emulated D1 via Wrangler
  --sqlite <path>          Export a local SQLite database file directly using node:sqlite
  --output <path>          Destination SQL file (required; must be outside the repository)
  --config <path>          Wrangler config (default: wrangler.local.jsonc for --remote,
                           wrangler.jsonc for --local)
  --db <binding>           D1 binding name (default: DB)
  --persist-to <dir>       Wrangler local state directory (for --local)
  --force                  Overwrite an existing --output file
  --no-verify              Skip automatic post-export SQLite restore verification
  --json                   Emit JSON result to stdout

Verify options:
  --input <path>           SQL dump file to verify (required)
  --restore-db <path>      Optional throwaway SQLite file outside the repo to write restored DB
  --clear-pending-deletes  Clear pending_file_deletes after restore before reporting counts
  --force                  Overwrite an existing --restore-db file
  --json                   Emit JSON result to stdout

Restore-sqlite options:
  --input <path>           SQL dump file to restore (required)
  --output <path>          Fresh throwaway SQLite file outside the repo (required)
  --clear-pending-deletes  Clear pending_file_deletes after restore
  --force                  Overwrite an existing --output SQLite file
  --json                   Emit JSON result to stdout

Restore-local options:
  --input <path>           SQL dump file to restore (required)
  --persist-to <dir>       Fresh empty Wrangler state directory outside the repo (required)
  --config <path>          Wrangler config (default: wrangler.jsonc)
  --db <binding>           D1 binding name (default: DB)
  --clear-pending-deletes  Clear pending_file_deletes in the restored local D1 database
  --json                   Emit JSON result to stdout`;

export function isInsideDirectory(parentDir, targetPath) {
  const rel = relative(resolve(parentDir), resolve(targetPath));
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

export function assertOutsideRepo(targetPath, label, repoRoot = REPO_ROOT) {
  if (isInsideDirectory(repoRoot, targetPath)) {
    throw new Error(
      `Refusing to write ${label} inside repository (${resolve(targetPath)}). Choose a path outside ${repoRoot}.`,
    );
  }
}

export function quoteIdentifier(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

export function sqlLiteral(value) {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot serialize non-finite SQLite number: ${value}`);
    }
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'string') {
    if (!/[\r\n\0]/.test(value)) {
      return `'${value.replaceAll("'", "''")}'`;
    }
    const parts = [];
    for (const chunk of value.split(/(\r|\n|\0)/)) {
      if (chunk === '') continue;
      if (chunk === '\r') parts.push('char(13)');
      else if (chunk === '\n') parts.push('char(10)');
      else if (chunk === '\0') parts.push('char(0)');
      else parts.push(`'${chunk.replaceAll("'", "''")}'`);
    }
    return parts.length > 0 ? parts.join('||') : "''";
  }
  if (value instanceof Uint8Array) {
    return `X'${Buffer.from(value).toString('hex').toUpperCase()}'`;
  }
  throw new TypeError(`Unsupported SQLite value type: ${typeof value}`);
}

function normalizeDdl(sql) {
  return `${String(sql).trim().replace(/;+$/, '')};`;
}

function setPrivateMode(filePath) {
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o600);
  }
}

function removeSqliteFileSet(dbPath) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

export function findSqliteFiles(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...findSqliteFiles(full));
    } else if (/\.(?:sqlite|sqlite3|db)$/i.test(entry.name)) {
      found.push(full);
    }
  }
  return found.sort();
}

export function dumpSqliteDatabase(sqlitePath) {
  const resolved = resolve(sqlitePath);
  if (!existsSync(resolved)) {
    throw new Error(`SQLite source database not found: ${resolved}`);
  }
  const db = new DatabaseSync(resolved, { readOnly: true });
  try {
    const lines = ['PRAGMA defer_foreign_keys=TRUE;'];

    const tables = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY rowid",
      )
      .all();

    for (const table of tables) {
      lines.push(normalizeDdl(table.sql));
    }

    for (const table of tables) {
      const tableName = String(table.name);
      const quotedTable = quoteIdentifier(tableName);
      const infoRows = db.prepare(`PRAGMA table_info(${quotedTable});`).all();
      const columns = infoRows.map((col) => String(col.name));
      if (columns.length === 0) continue;

      const columnList = columns.map(quoteIdentifier).join(', ');
      const selectStmt = db.prepare(
        `SELECT ${columnList} FROM ${quotedTable};`,
      );
      selectStmt.setReturnArrays(true);
      for (const row of selectStmt.all()) {
        const values = row.map(sqlLiteral).join(', ');
        lines.push(
          `INSERT INTO ${quotedTable} (${columnList}) VALUES (${values});`,
        );
      }
    }

    const hasSequence = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'",
      )
      .get();
    if (hasSequence) {
      lines.push('DELETE FROM sqlite_sequence;');
      const seqStmt = db.prepare('SELECT "name", "seq" FROM sqlite_sequence;');
      seqStmt.setReturnArrays(true);
      for (const row of seqStmt.all()) {
        lines.push(
          `INSERT INTO "sqlite_sequence" ("name", "seq") VALUES (${sqlLiteral(row[0])}, ${sqlLiteral(row[1])});`,
        );
      }
    }

    const indexes = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY rowid",
      )
      .all();
    for (const idx of indexes) {
      lines.push(normalizeDdl(idx.sql));
    }

    const triggers = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL ORDER BY rowid",
      )
      .all();
    for (const trigger of triggers) {
      lines.push(normalizeDdl(trigger.sql));
    }

    const views = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'view' AND sql IS NOT NULL ORDER BY rowid",
      )
      .all();
    for (const view of views) {
      lines.push(normalizeDdl(view.sql));
    }

    return `${lines.join('\n')}\n`;
  } finally {
    db.close();
  }
}

export function inspectSqliteDatabase(db, options = {}) {
  db.exec('PRAGMA foreign_keys = ON;');

  const integrityStmt = db.prepare('PRAGMA integrity_check;');
  integrityStmt.setReturnArrays(true);
  const integrityRows = integrityStmt.all().map((row) => String(row[0]));
  if (integrityRows.length !== 1 || integrityRows[0] !== 'ok') {
    throw new Error(
      `SQLite integrity_check failed: ${integrityRows.join('; ')}`,
    );
  }

  const fkStmt = db.prepare('PRAGMA foreign_key_check;');
  fkStmt.setReturnArrays(true);
  const fkRows = fkStmt.all();
  if (fkRows.length > 0) {
    const sample = fkRows
      .slice(0, 5)
      .map((row) => `${row[0]}(rowid=${row[1]})->${row[2]}`)
      .join(', ');
    throw new Error(
      `SQLite foreign_key_check found ${fkRows.length} violation(s): ${sample}`,
    );
  }

  const tableRows = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const tables = tableRows.map((row) => String(row.name));
  const tableSet = new Set(tables);

  const missingTables = REQUIRED_TACT_TABLES.filter(
    (name) => !tableSet.has(name),
  );
  if (missingTables.length > 0 && options.requireCoreTables !== false) {
    throw new Error(
      `Backup is missing required Tact table(s): ${missingTables.join(', ')}`,
    );
  }

  const counts = {};
  for (const name of tables) {
    const countStmt = db.prepare(
      `SELECT count(*) FROM ${quoteIdentifier(name)};`,
    );
    countStmt.setReturnArrays(true);
    const row = countStmt.get();
    counts[name] = Number(row[0]);
  }

  const triggers = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));

  const indexes = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));

  return {
    integrity: 'ok',
    foreignKeyViolations: 0,
    tables,
    counts,
    triggers,
    indexes,
    pendingFileDeletesWarning: (counts.pending_file_deletes ?? 0) > 0,
  };
}

export function verifySqlDump(sql, options = {}) {
  if (typeof sql !== 'string' || sql.trim().length === 0) {
    throw new Error('SQL dump is empty.');
  }

  const targetPath = options.restoreDbPath
    ? resolve(options.restoreDbPath)
    : null;
  if (targetPath) {
    assertOutsideRepo(targetPath, 'restored SQLite database');
    if (existsSync(targetPath)) {
      if (!options.force) {
        throw new Error(
          `Target SQLite file already exists: ${targetPath}. Pass --force to overwrite.`,
        );
      }
      removeSqliteFileSet(targetPath);
    }
    mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(targetPath ?? ':memory:', {
    enableForeignKeyConstraints: false,
  });
  let succeeded = false;
  try {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(sql);
    if (options.clearPendingDeletes) {
      const hasPending = db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pending_file_deletes'",
        )
        .get();
      if (hasPending) {
        db.exec('DELETE FROM "pending_file_deletes";');
      }
    }
    const report = inspectSqliteDatabase(db, options);
    succeeded = true;
    return report;
  } finally {
    db.close();
    if (targetPath) {
      if (succeeded) {
        setPrivateMode(targetPath);
      } else {
        removeSqliteFileSet(targetPath);
      }
    }
  }
}

function resolveWranglerEntry(repoRoot = REPO_ROOT) {
  const localEntry = join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!existsSync(localEntry)) {
    throw new Error(
      `Wrangler CLI not found at ${localEntry}. Install dependencies with "npm ci --include=dev".`,
    );
  }
  return localEntry;
}

function runWrangler(args, repoRoot = REPO_ROOT) {
  const wranglerEntry = resolveWranglerEntry(repoRoot);
  const result = spawnSync(process.execPath, [wranglerEntry, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      CI: 'true',
      WRANGLER_SEND_METRICS: 'false',
    },
  });
  if (result.error) {
    throw new Error(`Failed to run Wrangler: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const details = (result.stderr || result.stdout || '').trim();
    throw new Error(
      `Wrangler exited with code ${result.status ?? 'unknown'}${details ? `: ${details}` : ''}`,
    );
  }
  return result;
}

const VALUE_FLAGS = new Set([
  '--sqlite',
  '--output',
  '--input',
  '--config',
  '--db',
  '--persist-to',
  '--restore-db',
]);

const BOOLEAN_FLAGS = new Set([
  '--remote',
  '--local',
  '--force',
  '--no-verify',
  '--clear-pending-deletes',
  '--json',
  '--help',
  '-h',
]);

export function parseArgs(argv) {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    return { command: 'help', flags: {} };
  }

  const [command, ...rest] = argv;
  if (!['backup', 'verify', 'restore-sqlite', 'restore-local'].includes(command)) {
    throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }

  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('-')) {
      throw new Error(`Unexpected positional argument: "${token}"`);
    }
    const eqIndex = token.indexOf('=');
    const name = eqIndex === -1 ? token : token.slice(0, eqIndex);
    const inlineValue = eqIndex === -1 ? undefined : token.slice(eqIndex + 1);

    if (BOOLEAN_FLAGS.has(name)) {
      if (inlineValue !== undefined) {
        throw new Error(`Flag ${name} does not accept a value.`);
      }
      flags[name] = true;
      continue;
    }

    if (VALUE_FLAGS.has(name)) {
      let value = inlineValue;
      if (value === undefined) {
        const next = rest[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new Error(`Missing value for ${name}.`);
        }
        value = next;
        i++;
      }
      if (value.trim() === '') {
        throw new Error(`Empty value for ${name}.`);
      }
      flags[name] = value;
      continue;
    }

    throw new Error(`Unknown flag: ${name}`);
  }

  return { command, flags };
}

function handleBackup(flags) {
  const modeCount =
    Number(Boolean(flags['--remote'])) +
    Number(Boolean(flags['--local'])) +
    Number(Boolean(flags['--sqlite']));
  if (modeCount !== 1) {
    throw new Error('Specify exactly one of --remote, --local, or --sqlite <path>.');
  }

  if (!flags['--output']) {
    throw new Error('Missing required --output <file.sql> path.');
  }

  const outputPath = resolve(flags['--output']);
  assertOutsideRepo(outputPath, 'backup output');

  if (existsSync(outputPath) && !flags['--force']) {
    throw new Error(
      `Output file already exists: ${outputPath}. Pass --force to overwrite.`,
    );
  }

  const dbBinding = flags['--db'] ?? DEFAULT_DB_BINDING;
  const outputDir = dirname(outputPath);
  mkdirSync(outputDir, { recursive: true, mode: 0o700 });

  const tempPath = join(
    outputDir,
    `.tact-backup-${process.pid}-${Date.now()}.tmp.sql`,
  );

  let mode;
  try {
    if (flags['--remote']) {
      mode = 'remote';
      const configPath = resolve(REPO_ROOT, flags['--config'] ?? DEFAULT_REMOTE_CONFIG);
      const devConfigPath = resolve(REPO_ROOT, DEFAULT_LOCAL_CONFIG);
      if (configPath === devConfigPath) {
        throw new Error(
          'Refusing to run --remote against development wrangler.jsonc. Pass --config wrangler.local.jsonc.',
        );
      }
      if (!existsSync(configPath)) {
        throw new Error(
          `Wrangler config not found: ${configPath}. Create wrangler.local.jsonc from wrangler.local.jsonc.example.`,
        );
      }
      runWrangler([
        'd1',
        'export',
        dbBinding,
        '--remote',
        '--config',
        configPath,
        '--output',
        tempPath,
      ]);
    } else if (flags['--local']) {
      mode = 'local';
      const configPath = resolve(REPO_ROOT, flags['--config'] ?? DEFAULT_LOCAL_CONFIG);
      if (!existsSync(configPath)) {
        throw new Error(`Wrangler config not found: ${configPath}`);
      }
      const wranglerArgs = [
        'd1',
        'export',
        dbBinding,
        '--local',
        '--config',
        configPath,
        '--output',
        tempPath,
      ];
      if (flags['--persist-to']) {
        wranglerArgs.push('--persist-to', resolve(flags['--persist-to']));
      }
      runWrangler(wranglerArgs);
    } else {
      mode = 'sqlite';
      const sql = dumpSqliteDatabase(flags['--sqlite']);
      writeFileSync(tempPath, sql, { encoding: 'utf8', mode: 0o600 });
    }

    if (!existsSync(tempPath) || statSync(tempPath).size === 0) {
      throw new Error('Backup export produced an empty SQL file.');
    }

    let verification = null;
    if (!flags['--no-verify']) {
      const sql = readFileSync(tempPath, 'utf8');
      verification = verifySqlDump(sql);
    }

    renameSync(tempPath, outputPath);
    setPrivateMode(outputPath);

    const bytes = statSync(outputPath).size;
    return {
      command: 'backup',
      mode,
      output: outputPath,
      bytes,
      verified: verification !== null,
      verification,
    };
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

function handleVerify(flags) {
  if (!flags['--input']) {
    throw new Error('Missing required --input <file.sql> path.');
  }
  const inputPath = resolve(flags['--input']);
  if (!existsSync(inputPath)) {
    throw new Error(`SQL backup file not found: ${inputPath}`);
  }
  const sql = readFileSync(inputPath, 'utf8');
  const verification = verifySqlDump(sql, {
    restoreDbPath: flags['--restore-db'],
    clearPendingDeletes: Boolean(flags['--clear-pending-deletes']),
    force: Boolean(flags['--force']),
  });
  return {
    command: 'verify',
    input: inputPath,
    restoreDb: flags['--restore-db'] ? resolve(flags['--restore-db']) : null,
    clearedPendingDeletes: Boolean(flags['--clear-pending-deletes']),
    verification,
  };
}

function handleRestoreSqlite(flags) {
  if (!flags['--input']) {
    throw new Error('Missing required --input <file.sql> path.');
  }
  if (!flags['--output']) {
    throw new Error('Missing required --output <file.sqlite> path.');
  }
  const inputPath = resolve(flags['--input']);
  if (!existsSync(inputPath)) {
    throw new Error(`SQL backup file not found: ${inputPath}`);
  }
  const outputPath = resolve(flags['--output']);
  const sql = readFileSync(inputPath, 'utf8');
  const verification = verifySqlDump(sql, {
    restoreDbPath: outputPath,
    clearPendingDeletes: Boolean(flags['--clear-pending-deletes']),
    force: Boolean(flags['--force']),
  });
  return {
    command: 'restore-sqlite',
    input: inputPath,
    output: outputPath,
    clearedPendingDeletes: Boolean(flags['--clear-pending-deletes']),
    verification,
  };
}

function handleRestoreLocal(flags) {
  if (!flags['--input']) {
    throw new Error('Missing required --input <file.sql> path.');
  }
  if (!flags['--persist-to']) {
    throw new Error('Missing required --persist-to <dir> path.');
  }

  const inputPath = resolve(flags['--input']);
  if (!existsSync(inputPath)) {
    throw new Error(`SQL backup file not found: ${inputPath}`);
  }

  const persistDir = resolve(flags['--persist-to']);
  assertOutsideRepo(persistDir, 'restore-local --persist-to directory');

  if (findSqliteFiles(persistDir).length > 0) {
    throw new Error(
      `Target --persist-to directory already contains SQLite files (${persistDir}). Use a fresh empty directory for scratch restore.`,
    );
  }

  const configPath = resolve(REPO_ROOT, flags['--config'] ?? DEFAULT_LOCAL_CONFIG);
  if (!existsSync(configPath)) {
    throw new Error(`Wrangler config not found: ${configPath}`);
  }

  // Validate SQL dump in memory before touching local Wrangler state.
  const sql = readFileSync(inputPath, 'utf8');
  verifySqlDump(sql);

  mkdirSync(persistDir, { recursive: true, mode: 0o700 });
  const dbBinding = flags['--db'] ?? DEFAULT_DB_BINDING;

  runWrangler([
    'd1',
    'execute',
    dbBinding,
    '--local',
    '--persist-to',
    persistDir,
    '--config',
    configPath,
    '--file',
    inputPath,
  ]);

  if (flags['--clear-pending-deletes']) {
    runWrangler([
      'd1',
      'execute',
      dbBinding,
      '--local',
      '--persist-to',
      persistDir,
      '--config',
      configPath,
      '--command',
      'DELETE FROM pending_file_deletes;',
    ]);
  }

  const sqliteFiles = findSqliteFiles(persistDir);
  if (sqliteFiles.length === 0) {
    throw new Error(
      `Restore completed but no SQLite database file was found under ${persistDir}.`,
    );
  }

  const db = new DatabaseSync(sqliteFiles[0]);
  let verification;
  try {
    verification = inspectSqliteDatabase(db);
  } finally {
    db.close();
  }

  return {
    command: 'restore-local',
    input: inputPath,
    persistTo: persistDir,
    sqliteFile: sqliteFiles[0],
    clearedPendingDeletes: Boolean(flags['--clear-pending-deletes']),
    verification,
  };
}

function formatSummary(result) {
  const parts = [`command=${result.command}`];
  if (result.mode) parts.push(`mode=${result.mode}`);
  if (result.output) parts.push(`output=${result.output}`);
  if (result.persistTo) parts.push(`persistTo=${result.persistTo}`);
  if (result.bytes !== undefined) parts.push(`bytes=${result.bytes}`);
  if (result.verification) {
    parts.push(`integrity=${result.verification.integrity}`);
    for (const [table, count] of Object.entries(result.verification.counts)) {
      parts.push(`${table}=${count}`);
    }
  }
  return parts.join(' ');
}

export function main(argv = process.argv.slice(2)) {
  const { command, flags } = parseArgs(argv);
  if (command === 'help') {
    console.log(USAGE);
    return 0;
  }

  let result;
  if (command === 'backup') {
    result = handleBackup(flags);
  } else if (command === 'verify') {
    result = handleVerify(flags);
  } else if (command === 'restore-sqlite') {
    result = handleRestoreSqlite(flags);
  } else if (command === 'restore-local') {
    result = handleRestoreLocal(flags);
  }

  if (flags['--json']) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatSummary(result));
  }

  if (result.verification?.pendingFileDeletesWarning) {
    console.error(
      'Warning: restored snapshot contains pending_file_deletes rows. Clear pending_file_deletes before attaching a restored D1 database to a live R2 bucket.',
    );
  }

  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
