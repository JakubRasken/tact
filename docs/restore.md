# Back up Tact and rehearse recovery

This is a manual procedure. No schedule or completed recovery drill is implied.
Jakub should run the full procedure once, record the UTC time, counts, checksums
and outcome privately, then repeat periodically and before risky migrations.

## Prepare and export

Use macOS or Linux, a trusted checkout at the repository root, Node and npm
as in the README, SQLite 3, shasum and private encrypted storage with room for
the dump, scratch database and attachments. Run `npm ci` if needed. Confirm the
gitignored `wrangler.local.jsonc` binds DB to the intended account and database.
Use an authorized Wrangler session with D1 export access. Keep credentials
out of commands, logs and git.

```bash
node scripts/backup-d1.mjs
```

This previews the UTC filename without calling Wrangler. The sibling directory
`../tact-backups` must be owned by you and private (0700). If it already exists,
check ownership and contents before restricting permissions. The filesystem
must support hard links. Pause writes and attachment cleanup for a consistent
D1/R2 pair. **Only the operator should run the following remote export.**
Run `./node_modules/.bin/wrangler whoami` and check the account first.
Use a Bash subshell so failure stops the sequence.

```bash
(
  set -eu
  umask 077
  dump=$(node scripts/backup-d1.mjs --execute-remote)
  cd ../tact-backups
  shasum -a 256 "${dump##*/}" > "${dump##*/}.sha256"
  printf 'Saved %s\n' "$dump"
)
```

Wrangler output is suppressed during export. On failure check
authentication, binding, free space and permissions. Retry with a new timestamp.
Keep the checksum in trusted storage and an encrypted copy off-machine.

## Restore to scratch first

Retrieve the pair into the private directory. Replace the example basename
with the saved one. Use only a trusted dump. This creates a fresh local SQLite
database without connecting to any Worker or live database.

```bash
(
  set -eu
  umask 077
  cd ../tact-backups
  dump=tact-20261230T120000Z.sql
  shasum -a 256 -c "$dump.sha256"
  scratch=$(mktemp -d ./drill.XXXXXXXX)
  echo "$scratch"
  sqlite3 -bail "$scratch/db.sqlite" < "$dump"
  sqlite3 -bail "$scratch/db.sqlite" <<'SQL'
PRAGMA integrity_check;
PRAGMA foreign_key_check;
SELECT 'boards', count(*) FROM boards
UNION ALL SELECT 'cards', count(*) FROM cards
UNION ALL SELECT 'attachments', count(*) FROM attachments
UNION ALL SELECT 'pending deletes', count(*) FROM pending_file_deletes;
SELECT name FROM d1_migrations ORDER BY id;
SQL
)
```

Require a matching checksum, successful import, one `ok`, zero foreign key
violations and expected counts and migration history for the snapshot.
Compare with known boards and cards, including archived records. Stop on any
discrepancy. Keep failed drills isolated. Remove scratch data securely after review.

For a separate current board **Export JSON** download, run from the repo root

```bash
npm run verify:export -- "../tact-backups/board.json"
```

Require exit 0 and compare the reported inventory with the selected board.
The [offline verifier](data-export-backup.md) checks board JSON only. It cannot
validate SQL, prove a D1 restore or check attachment bytes.

## Pair R2 and plan recovery

While writes are paused, use your authorized S3-compatible backup client to
copy the private ATTACHMENTS bucket to a separate versioned, encrypted location.
Preserve keys, bytes, HTTP and custom metadata (including verifiedType).
Record the snapshot ID, object sizes and hashes alongside the D1 timestamp.
Resume writes after both snapshots finish. Avoid propagating deletions to older copies.

Restore objects to a fresh private scratch bucket. Match every
`SELECT object_key, size FROM attachments;` row to the restored inventory,
verify hashes and sample downloads. Investigate missing objects and quarantine
extra keys. Review pending_file_deletes before enabling any cleanup.

For an actual incident, preserve current state first. After the local drill,
rehearse on an empty disposable D1 with a separate scratch-only Wrangler config
binding SCRATCH to its verified ID. Never reuse the live config for import.

```bash
./node_modules/.bin/wrangler d1 execute SCRATCH --remote --config ../tact-backups/scratch.jsonc --file ../tact-backups/tact-20261230T120000Z.sql
```

Substitute the same filename. Repeat the SQL checks using the same scratch
command with `--command 'PRAGMA foreign_key_check;'` in place of `--file PATH`
and similarly for each query. Test board access and attachment downloads with
an isolated Worker bound only to the restored pair. Require separate approval
for cutover, keep the previous pair for rollback and never replay over live DB.
