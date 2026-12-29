# Tact Data Export, Backup & Recoverability

This document maps Tact's real data-safety picture as verified against the SQL migrations (`apps/api/migrations/0001_users.sql`–`0007_read_order.sql`), Drizzle schema (`apps/api/src/db/schema.ts`), Worker routes (`apps/api/src/routes/*.ts`), Wrangler configuration (`wrangler.jsonc`, `wrangler.local.jsonc.example`), and web SPA (`apps/web/src/`). It answers one operational question: **if the D1 database, the R2 bucket, or the Worker died tomorrow, what could be recovered and how?**

For full column definitions and constraints, see [docs/data-model.md](data-model.md). For HTTP contracts, see [docs/api-reference.md](api-reference.md). For role-by-action permissions, see [docs/roles-and-permissions.md](roles-and-permissions.md). For deploy and migration sequencing, see [docs/deployment.md](deployment.md).

---

## 1. Data Inventory: Stores, Tables, and Recoverability

Tact persists user data across **two Cloudflare data stores** — D1 (`DB` binding) and R2 (`ATTACHMENTS` binding) — defined in `apps/api/src/env.ts`, `wrangler.jsonc`, and `wrangler.local.jsonc.example`.

### 1.1 Cloudflare D1 (`DB` — 13 Application Tables)

| Table | Source Migration(s) | What It Holds | Irreplaceable vs. Regenerable |
| --- | --- | --- | --- |
| `users` | `0001_users.sql` | `id` (UUID v4), lowercase `email`, `created_at`. Auto-provisioned on first login (`apps/api/src/db/users.ts`) or when invited to a board (`apps/api/src/routes/members.ts`). | **ID-sensitive / partially regenerable.** Email rows recreate on next Access login, but `id` is a random UUID referenced by `board_members`, `card_members`, `cards.assignee_id`, `comments`, and `attachments`. Losing `users` breaks all ownership/authorship FKs unless restored alongside child tables; unlogged-in invitees are also lost. |
| `boards` | `0002_board_collab.sql`, `0005_trello_parity.sql` | `id`, `title`, `description` (up to 20,000 chars), `created_at`, `updated_at`, `archived_at`. | **Irreplaceable.** Top-level user data. |
| `board_members` | `0002_board_collab.sql`, `0004_sharing.sql`, `0005_trello_parity.sql` | `(board_id, user_id)`, `role` (`owner`/`member`), per-user `starred` flag, `created_at`. | **Irreplaceable.** Sharing/ownership graph and per-user stars cannot be derived from Cloudflare Access (which only gates login). |
| `lists` | `0002_board_collab.sql`, `0007_read_order.sql` | `id`, `board_id`, `title`, float64 `position`, `created_at`, `updated_at`, `archived_at`. | **Irreplaceable.** Column structure, titles, ordering, and archive state. |
| `cards` | `0002_board_collab.sql`, `0003_card_details.sql`, `0005_trello_parity.sql`, `0007_read_order.sql` | `id`, `list_id`, `title`, Markdown `description` (up to 20,000 chars), `start_date`, `due_date`, `completed`, legacy `assignee_id`, `cover_color`, `cover_attachment_id`, float64 `position`, `created_at`, `updated_at`, `archived_at`. | **Irreplaceable.** Core task data (`assignee_id` is dual-written with `card_members` for backward compatibility, `apps/api/src/routes/cards.ts`, `apps/api/src/db/details.ts`). |
| `card_members` | `0005_trello_parity.sql` | `(card_id, user_id)`. | **Irreplaceable.** Multi-member card assignments. |
| `labels` | `0003_card_details.sql` | `id`, `board_id`, `name`, `#rrggbb` `color`. | **Irreplaceable.** Board-scoped label definitions (including unused labels). |
| `card_labels` | `0003_card_details.sql` | `(card_id, label_id)`. | **Irreplaceable.** Card-to-label tag links. |
| `checklists` | `0005_trello_parity.sql` | `id`, `card_id`, `title`, integer `position`. | **Irreplaceable.** Named checklist groups on cards. |
| `checklist_items` | `0003_card_details.sql`, `0005_trello_parity.sql`, `0006_checklist_completed.sql` | `id`, `card_id`, nullable `checklist_id` (legacy ungrouped items), `title`, `completed`, integer `position`. | **Irreplaceable.** Individual checklist steps and completion states. |
| `comments` | `0003_card_details.sql`, `0005_trello_parity.sql`, `0007_read_order.sql` | `id`, `card_id`, `user_id`, `body` (up to 5,000 chars), `created_at`, `updated_at`. | **Irreplaceable.** Card discussion history, authorship, and timestamps. |
| `attachments` | `0003_card_details.sql` | `id`, `card_id`, `user_id`, unique `object_key` (`cards/<card_id>/<id>`), sanitized `filename`, verified `content_type`, `size`, `created_at`. | **Irreplaceable metadata.** Links R2 blobs back to cards, uploaders, original filenames, and timestamps. R2 objects themselves do **not** store `filename`, `user_id`, or `created_at` (`apps/api/src/routes/attachments.ts`). |
| `pending_file_deletes` | `0003_card_details.sql` | `object_key` (PK). | **Regenerable / operational outbox.** Not user data; queues deleted attachment keys for asynchronous R2 cleanup (`cleanup()` in `apps/api/src/routes/attachments.ts`). Losing it only risks orphaned R2 objects. |

*(Wrangler also maintains a `d1_migrations` bookkeeping table in D1; it is regenerable from `apps/api/migrations/*.sql`.)*

### 1.2 Cloudflare R2 (`ATTACHMENTS`)

- **What it holds:** Raw binary bytes of every uploaded attachment (up to 10 MiB per file) stored under key `cards/<card_id>/<attachment_id>`, with `httpMetadata.contentType = 'application/octet-stream'` and `customMetadata.verifiedType = <verified MIME>` (`apps/api/src/routes/attachments.ts`).
- **Irreplaceable vs. regenerable:** **Irreplaceable.** R2 is completely separate from D1. A D1 SQL export contains **zero** file bytes; restoring D1 without the corresponding R2 objects leaves every attachment link returning `404` on `/api/attachments/:id/download` and `/api/attachments/:id/preview`.

### 1.3 Entities Not Persisted in Tact (Verified Absent or External)

| Area | Where Checked | Storage Reality | Irreplaceable vs. Regenerable |
| --- | --- | --- | --- |
| **Activity / audit log / edit history** | `apps/api/migrations/*.sql`, `apps/api/src/db/schema.ts` | **Does not exist.** There is no `activity`, `events`, `audit_log`, or revision table. Edits to `boards`, `lists`, `cards`, and `comments` overwrite values in place; only `created_at`, `updated_at`, and `archived_at` timestamps are recorded. | N/A — historical versions are never retained. |
| **Agents, runners, tasks & quota snapshots** | `apps/api/src/routes/agents.ts`, `packages/shared/src/agents.ts`, `apps/web/src/Agents.tsx` | **Not persisted in Tact.** `/api/agents/overview` and `POST /api/agents/tasks/:id/approve` are a stateless proxy to `https://helicon.jakubrasken.com` using `HELICON_TOKEN` and `HELICON_OWNER_EMAIL` (`apps/api/src/env.ts`). The browser holds only the latest fetched snapshot in TanStack Query's in-memory cache (`queryKey: ['agents']`). | **Regenerable** from the external Helicon hub. |
| **Browser UI preferences & unsaved drafts** | `apps/web/src/components/Preferences.tsx`, `apps/web/index.html`, `apps/web/src/Recovery.tsx` | `localStorage` stores only two UI toggles: `tact.glass` (`clear`/`frosted`) and `tact.focus` (`true`/`false`). Unsaved editor drafts (`useRecoveryDraft`) live strictly in React memory for crash-boundary copy-out and are never written to disk/storage. | **Regenerable** (trivial preferences) / **ephemeral** (drafts). |
| **Worker code & SPA assets** | `package.json`, `wrangler.jsonc`, `apps/api/src/index.ts`, `apps/web/` | Built from git (`npm run build && npm run deploy`). | **Regenerable** from the GitHub repository. |
| **Production config & secrets** | `.gitignore`, `wrangler.local.jsonc.example`, `.dev.vars.example`, `docs/deployment.md` | `wrangler.local.jsonc` (custom domain route, D1/R2 IDs, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `HELICON_OWNER_EMAIL`) is gitignored; `HELICON_TOKEN` is stored as a Cloudflare Worker secret. | **Not in git**, but **reconstructable** manually from the Cloudflare dashboard (Zero Trust, D1, R2) and Helicon. |

---

## 2. Existing Export Paths: Exact Inclusions & Exclusions

### 2.1 UI Action: Board Actions Menu → "Export JSON"

Implemented entirely client-side in `apps/web/src/App.tsx` (`downloadBoardJson()`, lines 86–95, wired in `boardHeaderActions()`, lines 269–273).

- **Mechanism:** Serializes the in-memory `BoardDetail` object fetched from `GET /api/boards/:id` (auto-paginated across `X-Next-Offset` by `api()` in `apps/web/src/lib/api.ts`) via `JSON.stringify(board, null, 2)` and downloads `<slug>.json`. Because it passes the raw `board` query result rather than `visibleBoard`, active UI filters do **not** filter the downloaded file.
- **Scope:** Single **active** board only. Archived boards cannot be opened to trigger it, and there is no workspace-wide export.
- **Included** (verified against `GET /api/boards/:id` in `apps/api/src/routes/boards.ts` and `boardCards()` in `apps/api/src/db/details.ts`):
  - Board: `id`, `title`, `description`, `role` (caller's role only), `starred` (caller's star flag only).
  - Active lists (`lists.archived_at IS NULL`): `id`, `boardId`, `title`, `position`.
  - Active cards (`cards.archived_at IS NULL` in active lists): `id`, `listId`, `title`, `description`, `completed`, `position`, `startDate`, `dueDate`, `assigneeId`, `assigneeIds`, `coverColor`, `coverAttachmentId`, `updatedAt`.
  - Card `badges`: `labels` (only labels applied to active cards), `assigneeEmail`, `assignees` (`{ id, email }`), and **numeric counts only** for `total` (checklist items), `done` (completed items), `comments`, and `attachments`.
- **Excluded (this export is NOT a restorable backup):**
  - **Comments:** Zero comment text, authors, or timestamps (only the integer `badges.comments` count).
  - **Checklists & checklist items:** Zero checklist group titles, item titles, completion booleans, or positions (only `badges.total` and `badges.done` counts).
  - **Attachments:** Zero attachment filenames, MIME types, sizes, uploaders, `object_key`s, or R2 file bytes (only the integer `badges.attachments` count and any `coverAttachmentId` UUID).
  - **Archived items:** All archived lists, archived cards, and archived boards.
  - **Board members & roles:** Full `board_members` roster, other users' roles, unassigned members, and other users' `starred` flags.
  - **Unused board labels:** Labels defined on the board that are not currently attached to at least one active card.
  - **Timestamps & history:** `boards.created_at`/`updated_at`, `lists.created_at`/`updated_at`, `cards.created_at`, `archived_at` values, and any edit history.

### 2.2 HTTP API Endpoints

Verified across every route module registered in `apps/api/src/index.ts` (`boards.ts`, `lists.ts`, `cards.ts`, `details.ts`, `attachments.ts`, `members.ts`, `search.ts`, `agents.ts`):

- **No export endpoint exists.** There is no `/api/export`, `/api/boards/:id/export`, or workspace dump route, and no import route (`README.md` lists Trello import only under `## Future implementation notes`).
- **What an authenticated client can read across existing paginated endpoints** (`readPage()` in `apps/api/src/lib/page.ts` returns `X-Next-Offset`, 100 rows/page default, 250 slots/page on `GET /api/boards/:id`):
  - `GET /api/boards` and `GET /api/boards?archived=true` (`boards.ts`) — board summaries for the caller.
  - `GET /api/boards/:id` (`boards.ts`) — active lists, active cards, badges.
  - `GET /api/boards/:id/members` (`members.ts`) — full member list and roles (active boards only).
  - `GET /api/boards/:id/archived` (`boards.ts`) — archived lists and bare archived cards on active boards (no comments, checklists, labels, multi-assignees, or attachments).
  - `GET /api/cards/:id` (`cards.ts`, `db/details.ts`) — full `CardDetail` including `availableLabels`, `labels`, `checklists`, `checklist`, `comments`, and `attachments` metadata (`objectKey` omitted) — **active cards in active lists on active boards only** (`visibleCard()` in `apps/api/src/db/access.ts`).
  - `GET /api/attachments/:id/download` (`attachments.ts`) — raw R2 bytes — **active cards only**.
- **Unreachable through any HTTP route without unarchiving first:**
  - All contents of any **archived board** (`visibleBoard()` returns `404`).
  - Comments, checklists, labels, multi-member assignments, attachment metadata, and attachment downloads of any **archived card** or any card inside an **archived list** (`visibleCard()` returns `404`).
  - Internal fields: `attachments.object_key`, `pending_file_deletes`, `boards`/`lists`/`cards` `created_at` & `archived_at`, and other users' `starred` flags.

### 2.3 Admin Scripts & CLI Export Commands

- **Repository scripts:** None. `package.json` defines no backup, export, dump, or restore scripts, and no `scripts/` directory or `Makefile` exists in the repository.
- **Manual CLI snippet (`README.md` `## Backups`):**
  ```bash
  umask 077
  mkdir -p ../tact-backups
  backup="../tact-backups/tact-$(date +%Y%m%d-%H%M%S).sql"
  npx wrangler d1 export DB --remote --config wrangler.local.jsonc --output "$backup"
  test -s "$backup" && sqlite3 :memory: ".read $backup" 'PRAGMA integrity_check;'
  ```
  - **Includes:** The complete D1 SQLite schema, indexes, triggers, `d1_migrations`, and every row of all 13 application tables (active and archived boards/lists/cards, comments, checklists, labels, memberships, users, and `attachments` metadata including `object_key`).
  - **Excludes:** **All R2 attachment blobs** (`ATTACHMENTS`), Worker secrets (`HELICON_TOKEN`), gitignored `wrangler.local.jsonc`, and Cloudflare Access settings. `README.md` tells operators to back up R2 separately, but **provides no concrete R2 backup command, script, or tool**.

### 2.4 Export Coverage Matrix

| Data / Scope | UI "Export JSON" (`App.tsx`) | Scraping Existing `/api/*` | Manual `wrangler d1 export` (`README.md`) |
| --- | --- | --- | --- |
| All boards in one shot | No (1 active board) | Multi-request loop | **Yes** |
| Active boards, lists, cards | Yes (no `created_at`) | Yes (no `created_at`) | **Yes** |
| Archived boards | **No** | Summary only (contents `404`) | **Yes** |
| Archived lists & archived cards | **No** | Bare card fields only (no children) | **Yes** |
| Unused board labels | **No** | Only if ≥1 active card exists (`GET /cards/:id`) | **Yes** |
| Full `board_members` & roles | **No** (caller + assignees only) | Active boards only | **Yes** |
| Checklists & checklist items | **No** (counts only) | Active cards only (`GET /cards/:id`) | **Yes** |
| Comments (text, author, timestamps) | **No** (count only) | Active cards only (`GET /cards/:id`) | **Yes** |
| Attachment metadata | **No** (count + cover ID only) | Active cards only (no `object_key`) | **Yes** (with `object_key`) |
| Attachment binary files (R2) | **No** | Active cards only (1 request/file) | **No** |
| Activity / edit history | N/A (not stored) | N/A (not stored) | N/A (not stored) |

---

## 3. Backup Reality (Strictly What the Repository Proves)

Stating only what files in this repository establish, without assuming Cloudflare account defaults or out-of-band tooling:

- **No scheduled Worker exports / cron triggers:**
  - Neither `wrangler.jsonc` nor `wrangler.local.jsonc.example` contains a `triggers` / `crons` block or any backup-destination binding.
  - `apps/api/src/index.ts` exports `export default app;` (a Hono HTTP `fetch` app only) and defines **no `scheduled()` handler**. Even if `wrangler.local.jsonc` declared a cron trigger, the Worker has no code to execute it.
- **No CI or repo-managed backup jobs:** There are no `.github/workflows/` backup workflows, no backup scripts in `package.json`, and no `scripts/` directory.
- **Only manual backup instructions exist in docs:**
  - `README.md` (`## Backups`) documents a manual `wrangler d1 export` command and notes that R2 must be backed up separately.
  - `docs/deployment.md` (Section 2 Step 5 & Section 6) instructs taking a manual `wrangler d1 export` before pending migrations and noting the UTC timestamp for `wrangler d1 time-travel restore`.
- **What the repository does NOT prove (unknown without inspecting Jakub's live environment):**
  - Whether any `wrangler d1 export` dump has actually been run, how fresh it is, where it is stored, or whether a restore has ever been tested.
  - Whether any external backup automation (e.g., macOS `launchd`/cron, `rclone` R2 sync, or another host) runs outside this repo.
  - What Cloudflare D1 Time Travel retention window, plan tier, or R2 bucket versioning/lifecycle settings are active on the production Cloudflare account.

### Failure-Mode Summary (Based Solely on Repo Evidence)

| Failure Scenario | Recoverability Proven by Repo |
| --- | --- |
| **Worker deployment deleted or broken** | **Recoverable from git** via `npm run deploy` (`package.json`, `docs/deployment.md`), provided gitignored `wrangler.local.jsonc` and Worker secret `HELICON_TOKEN` are available locally or reconstructed from Cloudflare/Helicon. |
| **D1 logical corruption or accidental deletion** | **Not automated.** Depends entirely on whether an off-repo `wrangler d1 export` exists or whether Cloudflare D1 Time Travel covers the failure window (and restoring D1 does not recover deleted R2 objects). |
| **D1 database deleted / lost** | **Unrecoverable from repo alone.** Depends 100% on an off-repo SQL export (or partial, lossy UI JSON exports that omit comments, checklists, attachments, and archives, with no importer). |
| **R2 bucket (`ATTACHMENTS`) wiped or objects deleted** | **Unrecoverable from repo alone.** No R2 backup mechanism or command is configured or scripted anywhere in the repository. |

---

## 4. Deletion Behaviour & Cascade Paths

### 4.1 Hard vs. Soft Delete by Entity

| Entity | API / UI Delete Type | Who Can Trigger | Confirmation in UI? | Immediate Cascade / Side Effects | In-App Recovery? |
| --- | --- | --- | --- | --- | --- |
| `users` | **None** (no endpoint) | N/A | N/A | Direct SQL `DELETE` cascades to `board_members` & `card_members`, sets `cards.assignee_id = NULL`, and fails on `NO ACTION` FKs if `comments` or `attachments` exist (`0001`–`0005`). | N/A |
| `boards` | **Soft delete (archive) only** (`PATCH /api/boards/:id` `{ archived: true }`, `apps/api/src/routes/boards.ts`) | Board `owner` | Yes (`Editor.tsx`) | Sets `boards.archived_at` only; child rows and R2 files stay intact but return `404`. **No `DELETE /api/boards/:id` route exists.** | **Yes** (`POST /api/boards/:id/restore`, owner-only). |
| `board_members` | **Hard delete** (`DELETE /api/boards/:boardId/members/:userId`, `apps/api/src/routes/members.ts`) | Board `owner` or self (blocked with `409` for last owner by `keep_owner_on_leave`, `0004_sharing.sql`) | Yes (`Share.tsx`) | Triggers `clear_assignments` (`0003`) & `clear_card_members` (`0005`) permanently clear the user's card assignments across **active and archived** cards on that board; per-board `starred` is lost. `comments` and `attachments` authorship is **preserved**. | **No** (re-inviting does not restore prior card assignments or star state). |
| `lists` | **Soft delete (archive) only** (`PATCH /api/lists/:id` `{ archived: true }`, `apps/api/src/routes/lists.ts`) | Any active board `member` or `owner` | Yes (`Editor.tsx`) | Sets `lists.archived_at` only; child cards and R2 files stay intact. (`POST /api/lists/:id/archive-cards` also soft-archives all active cards in a list.) **No `DELETE /api/lists/:id` route exists.** | **Yes** (`POST /api/lists/:id/restore`, any board member). |
| `cards` | **Soft delete (archive) AND hard delete** (`PATCH /api/cards/:id` `{ archived: true }`, `cards.ts`; `DELETE /api/cards/:id`, `attachments.ts`) | Any active board `member` or `owner` | Yes (`Picker.tsx`, `ArchiveDrawer.tsx`) | Soft archive keeps all children and R2 files intact. **Hard delete (`DELETE /api/cards/:id`)** works on active and archived cards (when parent list & board are active; returns `404` if parent list is archived) and cascades to all card children + immediately purges R2 blobs via `queue_attachment_cleanup` + `await cleanup()`. | Archive: **Yes** (`POST /api/cards/:id/restore`, also restores archived parent list).<br>Hard delete: **No.** |
| `labels` | **Hard delete only** (`DELETE /api/labels/:id`, `apps/api/src/routes/details.ts`) | Any active board `member` or `owner` | Yes (`Picker.tsx`) | `ON DELETE CASCADE` deletes all `card_labels` rows for that label across **active and archived** cards on the board. | **No.** |
| `card_labels` / `card_members` | **Hard delete** (`DELETE /api/cards/:cardId/labels/:labelId`, `details.ts`; `DELETE /api/cards/:cardId/members/:userId`, `cards.ts`; or overwrite via `PATCH /api/cards/:id` `{ assigneeId }`) | Any active board `member` or `owner` | No (checkbox/toggle) | Removes link row immediately. | **No** (manual re-apply). |
| `checklists` | **Hard delete only** (`DELETE /api/checklists/:id`, `apps/api/src/routes/details.ts`) | Any active board `member` or `owner` | Yes (`Sections.tsx`) | `ON DELETE CASCADE` (`0005_trello_parity.sql`) permanently deletes every `checklist_items` row in that group. | **No.** |
| `checklist_items` | **Hard delete only** (`DELETE /api/checklist/:id`, `apps/api/src/routes/details.ts`) | Any active board `member` or `owner` | Yes (`Sections.tsx`) | Deletes the row immediately. | **No.** |
| `comments` | **Hard delete only** (`DELETE /api/comments/:id`, `apps/api/src/routes/details.ts`) | Comment author only (while still an active board member) | Yes (`Sections.tsx`) | Deletes the row immediately. (`PATCH /api/comments/:id` also overwrites `body` in place with no history.) | **No.** |
| `attachments` (D1 + R2) | **Hard delete only** (`DELETE /api/attachments/:id`, `apps/api/src/routes/attachments.ts`) | Any active board `member` or `owner` (not restricted to uploader or owner) | Yes (`Sections.tsx`) | Clears `cards.cover_attachment_id` if matching, deletes `attachments` row (trigger `queue_attachment_cleanup` inserts `object_key` into `pending_file_deletes`), and immediately `await cleanup()` to **permanently delete the object from R2**. | **No** (even D1 Time Travel cannot restore already-deleted R2 objects). |

### 4.2 Database Cascade Paths & R2 Purge Chain

Every foreign-key cascade below is enforced in SQLite (`apps/api/migrations/0002_board_collab.sql`–`0005_trello_parity.sql`). While the HTTP API exposes hard-delete only from `cards` downward (plus `labels` and `board_members`), **any direct SQL `DELETE` on `boards` or `lists` (e.g., via `wrangler d1 execute`) triggers the full chain below**:

```mermaid
flowchart TD
    B["boards (SQL DELETE only; API is archive-only)"] -->|"ON DELETE CASCADE"| BM["board_members (keep_owner_on_leave allows board-delete cascade)"]
    B -->|"ON DELETE CASCADE"| LB["labels (API: DELETE /api/labels/:id)"]
    B -->|"ON DELETE CASCADE"| L["lists (SQL DELETE only; API is archive-only)"]
    LB -->|"ON DELETE CASCADE"| CL["card_labels"]
    L -->|"ON DELETE CASCADE"| C["cards (API: DELETE /api/cards/:id)"]
    C -->|"ON DELETE CASCADE"| CM["card_members"]
    C -->|"ON DELETE CASCADE"| CL
    C -->|"ON DELETE CASCADE"| CG["checklists (API: DELETE /api/checklists/:id)"]
    C -->|"ON DELETE CASCADE"| CI["checklist_items (API: DELETE /api/checklist/:id)"]
    CG -->|"ON DELETE CASCADE"| CI
    C -->|"ON DELETE CASCADE"| CO["comments (API: DELETE /api/comments/:id)"]
    C -->|"ON DELETE CASCADE"| AT["attachments (API: DELETE /api/attachments/:id)"]
    AT -->|"AFTER DELETE trigger: queue_attachment_cleanup"| PFD["pending_file_deletes"]
    PFD -->|"cleanup() in attachments.ts (batches of 80)"| R2["R2 bucket ATTACHMENTS (permanent blob delete)"]
```

### 4.3 Subtle Recoverability Traps

1. **D1-to-R2 irreversible coupling:** `DELETE /api/cards/:id` and `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts`) call `await cleanup(db, c.env.ATTACHMENTS)` before returning `204`. If R2 is briefly unreachable, keys stay in `pending_file_deletes` and are purged on the very next attachment upload or deletion **on any board**. Therefore, restoring D1 via Time Travel or an old SQL dump does **not** bring back deleted R2 blobs — and worse, restoring a D1 snapshot that contains queued `pending_file_deletes` rows will cause the next file write to delete those keys from R2.
2. **Board-delete cascade bypasses the last-owner guard by design:** `keep_owner_on_leave` (`0004_sharing.sql`) checks `AND EXISTS (SELECT 1 FROM boards WHERE id = OLD.board_id)`. That keeps normal `DELETE FROM boards` working in SQL — meaning a mistaken manual SQL delete on `boards` will silently wipe all lists, cards, comments, checklists, labels, and queue every board attachment for R2 deletion without resistance.
3. **Unversioned browser overwrites:** `PATCH /api/cards/:id` (`apps/api/src/routes/cards.ts`) implements `expectedUpdatedAt` optimistic concurrency (`409 CONFLICT`), but the web SPA (`apps/web/src/card/CardDialog.tsx`, `apps/web/src/App.tsx`) never passes `expectedUpdatedAt`. Concurrent edits across tabs or collaborators perform silent last-write-wins overwrites with no revision history.

---

## 5. Ranked Gaps & Cheapest Mitigation Proposals

The items below are ranked by **data-loss risk** to production boards, cards, comments, and attachments. Each mitigation is a **proposal for Jakub to approve** — none are implemented here.

| Rank | Gap & Risk | Cheapest Mitigation (Proposal for Jakub) |
| --- | --- | --- |
| **1 (Critical)** | **No automated D1 backup or tested restore.** Repo proves only a manual `wrangler d1 export` command in `README.md`. Logical corruption, a bad migration, accidental mass deletion, or D1 loss could lose all 13 tables with no proven recovery point. | Schedule a lightweight off-repo dump job (e.g., macOS `launchd`/cron on Jakub's Mac or a backup host) running `wrangler d1 export DB --remote --config wrangler.local.jsonc`, checking `sqlite3 :memory: ".read ..." "PRAGMA integrity_check;"`, keeping dated encrypted/private copies, and syncing off-machine. Confirm the live Cloudflare D1 Time Travel retention window and run one restore drill against a scratch database. |
| **2 (Critical)** | **Zero R2 (`ATTACHMENTS`) backup path + immediate R2 blob purge.** D1 exports contain zero attachment bytes, and `DELETE /api/cards/:id` / `DELETE /api/attachments/:id` purge R2 immediately. Bucket loss or accidental delete permanently destroys uploaded files even if D1 is restored. | Add a periodic `rclone copy` / `rclone sync --backup-dir` mirror of the private R2 bucket (via R2's S3-compatible endpoint) alongside the D1 dump job so D1 and R2 backups stay aligned. *(Optional follow-up if a soft-delete grace window is wanted: add a `delete_after` timestamp to `pending_file_deletes` instead of purging R2 immediately on card/attachment delete.)* |
| **3 (High)** | **"Export JSON" UI action is silently lossy.** `downloadBoardJson()` (`apps/web/src/App.tsx`) looks like a board backup but drops **all** comment bodies, checklist groups/items, attachment metadata/files, archived lists/cards, unused labels, and member roles (exporting only counts for comments/checklists/attachments). | Add a dedicated read-only API endpoint (e.g., `GET /api/boards/:id/export`, plus an optional all-boards export if desired) that queries D1 for complete board data (including comments, checklists, unused labels, members, attachment metadata, and archived items) and wire the UI's **Export JSON** button to it — or relabel the existing UI button clearly as a summary export until a full endpoint is approved. |
| **4 (Medium-High)** | **Any board `member` can immediately hard-delete cards, labels, checklists, and other users' attachments.** `DELETE /api/cards/:id`, `DELETE /api/labels/:id`, `DELETE /api/checklists/:id`, and `DELETE /api/attachments/:id` have no undo/trash window and are not restricted to `owner` (or uploader for attachments). | Decide on guardrails (either or both): (a) require cards to be archived before `DELETE /api/cards/:id` is permitted (removing direct hard-delete from active cards), and/or restrict permanent card/label/attachment deletion to `owner` (or uploader); (b) keep current permissions and rely on Ranks 1–2 backups for recovery. |
| **5 (Medium)** | **No documented/tested D1 + R2 paired restore runbook (and no JSON importer).** Restoring a D1 dump + R2 mirror into fresh resources has sharp edges (e.g., clearing `pending_file_deletes` so an old snapshot does not purge newer R2 files, and verifying `d1_migrations`). | Add a short, dry-run-verified D1 + R2 disaster-recovery section (tested against a local Wrangler `--persist-to` state or disposable D1/R2 pair) covering restore order and `DELETE FROM pending_file_deletes;` safety. Defer building a JSON importer unless selective single-board restore or Trello import is needed. |
| **6 (Medium-Low)** | **Silent last-write-wins card overwrites in the browser.** `PATCH /api/cards/:id` already supports `expectedUpdatedAt` conflict checks and `apps/web/src/lib/api.ts` already allowlists the `409` message, but `CardDialog.tsx` never sends `expectedUpdatedAt` and no edit history exists. | Pass `expectedUpdatedAt: card.updatedAt` on card patches in `apps/web/src/card/CardDialog.tsx` and surface the returned `current` card on `409`, preventing silent overwrites without adding a revision-history table. |
| **7 (Low-Medium)** | **Production config & secrets (`wrangler.local.jsonc`, `HELICON_TOKEN`, Access AUD/policy) live only locally/in Cloudflare.** If the local machine is lost during a Cloudflare outage, redeploying requires manually reconstructing bindings and Access settings. | Store a copy of `wrangler.local.jsonc` and the `HELICON_TOKEN` / Cloudflare Access config values in Jakub's password manager or encrypted personal vault (never in git). |
