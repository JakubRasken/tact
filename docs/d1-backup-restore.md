# Tact D1 Backup & Scratch Recovery Runbook

This runbook documents Tact's guarded D1 SQL export, offline restore verification, and throwaway local recovery workflow implemented in [scripts/backup-d1.mjs](../scripts/backup-d1.mjs) and verified by [tests/backup-d1.test.ts](../tests/backup-d1.test.ts).

For the full storage inventory and R2 coupling analysis, see [docs/data-export-backup.md](data-export-backup.md). For production deployment and migration ordering, see [docs/deployment.md](deployment.md).

---

## 1. Scope & Explicit Boundaries

**What `scripts/backup-d1.mjs` does:**
- Exports Cloudflare D1 (`--remote` or `--local`) via Wrangler (`wrangler d1 export`) or exports a local SQLite file (`--sqlite`) via Node's built-in `node:sqlite` (`DatabaseSync`).
- Enforces safety guards before writing:
  - Refuses `--remote` against the development config `wrangler.jsonc` (defaults `--config` to `wrangler.local.jsonc` and fails if that file is missing).
  - Refuses writing backup dumps or restore targets anywhere inside the repository root.
  - Refuses overwriting an existing output file unless `--force` is passed.
  - Refuses `restore-local` into a `--persist-to` directory that already contains `.sqlite`, `.sqlite3`, or `.db` files.
  - Creates output directories with mode `0700`, writes dumps atomically via a sibling temporary `.sql` file, and sets output file permissions to `0600` on POSIX.
- Automatically verifies every backup (unless `--no-verify` is passed) by restoring the SQL dump into an ephemeral in-memory SQLite database (`node:sqlite`), checking:
  - `PRAGMA integrity_check` returns `ok`
  - `PRAGMA foreign_key_check` returns zero violations (including Tact's circular FK between `cards.cover_attachment_id` and `attachments.card_id`)
  - All 13 core Tact tables exist (`users`, `boards`, `board_members`, `lists`, `cards`, `card_members`, `labels`, `card_labels`, `checklists`, `checklist_items`, `comments`, `attachments`, `pending_file_deletes`)
  - Table row counts (including `owner_sessions` and `login_limits` when present) and a warning on `stderr` if `pending_file_deletes` is non-empty.
- Restores a SQL dump into a **throwaway local** SQLite file (`restore-sqlite`) or a **throwaway local** Wrangler D1 state directory (`restore-local`), with optional `--clear-pending-deletes`.

**What `scripts/backup-d1.mjs` does NOT do:**
- **No automatic scheduling:** Tact has no Cloudflare Cron Trigger or GitHub Actions backup job. Operators must invoke `npm run backup:d1` manually (for example, before migrations) or from an external off-repo scheduler.
- **No R2 blob backup:** D1 dumps contain only attachment **metadata** (`attachments.object_key`, `filename`, `content_type`, `size`), never the binary files stored in the `ATTACHMENTS` R2 bucket. Back up R2 separately with object-storage backup tooling.
- **No automated `--remote` production restore:** The script only restores into throwaway local targets. Production recovery into Cloudflare D1 remains an explicit manual operator action (`wrangler d1 time-travel restore` or manual `wrangler d1 execute --remote` into a fresh database).

---

## 2. Prerequisites

- **Node.js 22.19+** (22.x, 24 LTS, or 26) with built-in `node:sqlite`.
- Dependencies installed via `npm ci --include=dev` (provides local `wrangler` for `--remote`, `--local`, and `restore-local`).
- For `--remote` backups: gitignored `wrangler.local.jsonc` configured with the production D1 `database_id` and an authenticated Wrangler session (`npx wrangler login`).

---

## 3. Taking a Guarded Production D1 Backup

Run from the repository root, writing to a private directory **outside** the repository (for example `../tact-backups`):

```bash
backup="../tact-backups/tact-$(date +%Y%m%d-%H%M%S).sql"
npm run backup:d1 -- backup --remote --output "$backup"
```

What happens:
1. Confirms `--config` resolves to `wrangler.local.jsonc` (never `wrangler.jsonc`) and that `$backup` is outside the repository and does not already exist.
2. Runs `wrangler d1 export DB --remote --config wrangler.local.jsonc --output <temp.sql>`.
3. Restores `<temp.sql>` into an in-memory SQLite DB, verifying `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, and all 13 core tables.
4. Atomically renames `<temp.sql>` to `$backup` with `0600` permissions and prints table row counts (pass `--json` for machine-readable output).

Optional flags on `backup`:
- `--config <path>`: Override Wrangler config path (still rejects `wrangler.jsonc` in `--remote` mode).
- `--db <binding>`: Override D1 binding name (default: `DB`).
- `--force`: Overwrite an existing `--output` file.
- `--no-verify`: Skip the automatic post-export SQLite restore verification.
- `--json`: Print a JSON report to `stdout`.

---

## 4. Verifying an Existing SQL Backup Offline

Verify any `.sql` dump (from `backup-d1.mjs`, `wrangler d1 export`, or `sqlite3 .dump`) without touching Cloudflare or `.wrangler/state`:

```bash
npm run backup:d1 -- verify --input ../tact-backups/tact-20260601-100000.sql --json
```

To also inspect the restored data as a throwaway local SQLite file (outside the repository):

```bash
scratch=$(mktemp -d)
npm run backup:d1 -- restore-sqlite \
  --input ../tact-backups/tact-20260601-100000.sql \
  --output "$scratch/restored.sqlite" \
  --clear-pending-deletes \
  --json
```

---

## 5. Scratch Recovery Drill Into a Throwaway Local D1

To test restoring a backup into a fresh local Wrangler D1 state directory without touching `.wrangler/state`:

```bash
scratch=$(mktemp -d)
npm run backup:d1 -- restore-local \
  --input ../tact-backups/tact-20260601-100000.sql \
  --persist-to "$scratch/d1-state" \
  --clear-pending-deletes \
  --json
```

What happens:
1. Validates `$scratch/d1-state` is outside the repository and contains no existing `.sqlite`/`.sqlite3`/`.db` files.
2. Runs in-memory SQL verification on the input dump first.
3. Imports the dump into `$scratch/d1-state` using `wrangler d1 execute DB --local --persist-to "$scratch/d1-state" --config wrangler.jsonc --file <backup.sql>`.
4. If `--clear-pending-deletes` is passed, executes `DELETE FROM pending_file_deletes;` in the restored local database.
5. Opens the restored SQLite file under `$scratch/d1-state` and verifies `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, required Tact tables, and row counts.

You can then inspect the restored board locally by starting `wrangler dev --local --persist-to "$scratch/d1-state"` (with `DEV_USER_EMAIL` in `.dev.vars`) and remove `$scratch` when finished.

---

## 6. Handling `pending_file_deletes` During Recovery

`pending_file_deletes` is an operational outbox populated by the `queue_attachment_cleanup` trigger when attachments are deleted. On the next attachment upload or deletion, `cleanup()` in `apps/api/src/routes/attachments.ts` deletes every queued `object_key` from the `ATTACHMENTS` R2 bucket.

- If a backup snapshot contains queued `pending_file_deletes` rows, `scripts/backup-d1.mjs` prints a warning to `stderr` (`pendingFileDeletesWarning: true` in `--json` output).
- **Before pointing a restored D1 database at a live R2 bucket**, clear `pending_file_deletes` (`--clear-pending-deletes` for local drills, or `DELETE FROM pending_file_deletes;` after a manual remote restore) so stale rows from the snapshot do not purge R2 objects unexpectedly.

---

## 7. Automated Restore-Verification Tests

[tests/backup-d1.test.ts](../tests/backup-d1.test.ts) runs as part of `npm test` (`vitest run`) and verifies:
- CLI guardrails (`--remote` refusing `wrangler.jsonc`, missing config, inside-repo output/restore paths, overwrite protection without `--force`, and `verify` failing on truncated SQL, missing Tact tables, or foreign-key violations).
- Full local backup + restore round-trip (`backup --sqlite` → `restore-sqlite` with and without `--clear-pending-deletes`): seeds representative users, active/archived boards, board members, lists, cards (including Czech text, quotes, newlines, and circular `cover_attachment_id`), card members, labels, checklists/items, edited/unedited comments, attachments metadata (`object_key`, `filename`, `content_type`, `size`), `pending_file_deletes`, `owner_sessions`, and `login_limits`, then asserts row counts, key fields, SQLite triggers, and Tact Hono API reads against the restored DB.
- `sqlite3` CLI compatibility checks (skipped cleanly when the `sqlite3` binary is absent).
- Opt-in Wrangler local D1 export + restore drill (skipped cleanly unless `TACT_RUN_WRANGLER_D1_TESTS=1` and local `wrangler` is installed):

```bash
# Default Vitest run (guardrails + throwaway SQLite round-trip + sqlite3 check if installed)
npm test -- tests/backup-d1.test.ts

# Include the Wrangler local D1 export + restore-local drill
TACT_RUN_WRANGLER_D1_TESTS=1 npm test -- tests/backup-d1.test.ts
```
