# Tact Activity & Audit Trail Inventory

This document inventories Tact's current activity and audit capabilities as implemented in the repository. Every claim is grounded in the current Worker routes (`apps/api/src/`), D1 schema and migrations (`apps/api/src/db/schema.ts`, `apps/api/migrations/0001_users.sql`–`0007_read_order.sql`), shared schemas/scripts (`packages/shared/`), Wrangler configs (`wrangler.jsonc`, `wrangler.local.jsonc.example`), and SPA (`apps/web/src/`). Anything outside tracked repository files is explicitly marked **unverified**.

---

## Executive Summary

**Tact has no dedicated activity log, audit trail, event history table, or audit API today.**

- **Database (`apps/api/src/db/schema.ts`, `apps/api/migrations/0001_users.sql`–`0007_read_order.sql`):** None of Tact's 13 D1 tables store activity or audit records. There is no `activities`, `audit_logs`, `events`, or `history` table, and no `created_by`, `updated_by`, `archived_by`, or `deleted_by` column on boards, lists, cards, labels, checklists, or memberships.
- **API & Worker (`apps/api/src/index.ts`, `apps/api/src/routes/*.ts`):** None of the 51 HTTP endpoints (11 `GET`, 40 write routes) create activity records or emit structured audit logs. The only `console.*` call in `apps/api/src/` is `console.warn('Attachment cleanup pending retry.')` in `apps/api/src/routes/attachments.ts`, which omits user, card, and object identifiers. `app.onError` in `apps/api/src/index.ts` discards `_err` without logging.
- **Web UI (`apps/web/src/`):** No activity feed, card history timeline, or audit view exists. Only card `Comments` (`apps/web/src/card/Sections.tsx`) are rendered chronologically.
- **Retention & cron (`wrangler.jsonc`, `wrangler.local.jsonc.example`, `apps/api/src/index.ts`):** No `triggers.crons`, Queues, Durable Objects, or `scheduled()` handler exist. Archived data has no TTL or auto-purge; the only automated cleanup is the request-driven R2 deletion outbox (`pending_file_deletes` + `cleanup()` in `apps/api/src/routes/attachments.ts`).
- **Planned/future note only:** `README.md` (`## Future implementation notes` → Automation) mentions *"record runs for auditing"* as an unimplemented future note.

### Unverified Outside This Repository

The following cannot be verified from tracked files and must be checked in the live Cloudflare / Helicon environment:

- **Production Wrangler config (`wrangler.local.jsonc`):** Gitignored; only `wrangler.local.jsonc.example` is tracked. Whether production configures Workers Observability (`observability.logs`), Tail Workers, or Logpush is **unverified**.
- **Cloudflare account-level logs & retention:** Cloudflare Access authentication logs, D1 Time Travel retention window, R2 access logs / bucket lifecycle rules, and out-of-repo D1 backups (`wrangler d1 export`, `README.md`) are **unverified**.
- **Live remote D1 migration state (`d1_migrations`):** Cannot be inferred from git (as noted in `docs/deployment.md`); **unverified**.
- **Upstream Helicon audit logging:** When `POST /api/agents/tasks/:id/approve` (`apps/api/src/routes/agents.ts`) proxies to `https://helicon.jakubrasken.com/tasks/:id/approve`, whether Helicon itself records an audit entry is **unverified** in this repository.
- **Unreferenced files check:** Migrations `0001_users.sql` through `0007_read_order.sql` were read directly and match `apps/api/src/db/schema.ts` and `docs/deployment.md`. Whether any untracked or unreferenced files exist outside imported paths was not probed via shell directory listing.

---

## 1. Which Actions Create Activity Records Today

### 1.1 Dedicated Activity / Audit Records

**None.** Zero user or system actions create an activity or audit-trail row.

### 1.2 Closest Incidental Persisted Traces

The only persisted state in D1 that captures partial history consists of entity timestamps, user-authored comments, active attachment metadata, and a transient R2 deletion outbox. None of these form an immutable audit log:

| Action / Trigger | Endpoint & Source File | Persisted Trace Created or Modified | What Is Missing / Overwritten |
| --- | --- | --- | --- |
| Account auto-provisioning | `GET /api/me` (`apps/api/src/index.ts`), `POST /api/boards/:boardId/members` (`apps/api/src/routes/members.ts`) → `getOrCreateUser` (`apps/api/src/db/users.ts`) | Inserts `users` row with `created_at` | No actor or source recorded; cannot distinguish first Access sign-in from owner invite pre-provisioning. |
| Create board | `POST /api/boards` (`apps/api/src/routes/boards.ts`) | Sets `boards.created_at`, `boards.updated_at`, and initial `board_members.created_at` (`role = 'owner'`) | No `created_by` on `boards`; if the creator promotes another owner and leaves, creator identity is lost. |
| Edit / archive / restore board | `PATCH /api/boards/:id`, `POST /api/boards/:id/restore` (`apps/api/src/routes/boards.ts`) | Overwrites `boards.updated_at`; sets or clears `boards.archived_at` | No actor, no prior title/description; restoring clears `archived_at` to `NULL`. |
| Add board member | `POST /api/boards/:boardId/members` (`apps/api/src/routes/members.ts`) | Sets `board_members.created_at` | Write-only timestamp; no `invited_by` actor; row is hard-deleted if member leaves or is removed. |
| Create / rename / move / copy / archive / restore list | `apps/api/src/routes/lists.ts`; nested restore in `POST /api/cards/:id/restore` (`apps/api/src/routes/cards.ts`); rebalance in `apps/api/src/lib/order.ts` | Sets `lists.created_at`, overwrites `lists.updated_at`, sets/clears `lists.archived_at` | No actor, no previous title or position; restoring clears `archived_at`. |
| Create / edit / move / copy / sort / archive / restore card | `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts`, `apps/api/src/lib/order.ts`, `apps/api/src/db/cardVersion.ts` | Sets `cards.created_at`, overwrites `cards.updated_at`, sets/clears `cards.archived_at` | No actor, no field diffs; restoring clears `archived_at`. Child mutations (labels, checklists, comments, attachment upload) and member-removal triggers do **not** update `cards.updated_at`. |
| Assign / unassign card member | `PUT`/`DELETE /api/cards/:cardId/members/:userId`, `PATCH /api/cards/:id` (`apps/api/src/routes/cards.ts`) | Updates `cards.updated_at`; adds/removes `card_members` and syncs `cards.assignee_id` | `card_members` has no timestamp or actor; prior assignment history is not retained. |
| Post or edit card comment | `POST /api/cards/:id/comments`, `PATCH /api/comments/:id` (`apps/api/src/routes/details.ts`) | Inserts `comments` (`user_id`, `body`, `created_at`, `updated_at = NULL`); edit sets `updated_at` | Previous comment body is overwritten on edit; row is permanently deleted on `DELETE /api/comments/:id` or `DELETE /api/cards/:id`. Preserved when the author is removed from `board_members` (`ON DELETE NO ACTION` in `apps/api/migrations/0003_card_details.sql`). |
| Upload card attachment | `POST /api/cards/:id/attachments` (`apps/api/src/routes/attachments.ts`) | Inserts `attachments` (`user_id`, `filename`, `content_type`, `size`, `object_key`, `created_at`) | Preserved if uploader leaves the board (`ON DELETE NO ACTION`), but row is permanently deleted on `DELETE /api/attachments/:id` or `DELETE /api/cards/:id`. |
| Delete attachment / delete card / failed upload rollback | Trigger `queue_attachment_cleanup` (`apps/api/migrations/0003_card_details.sql`); rollback in `apps/api/src/routes/attachments.ts` | Inserts `object_key` (`cards/<card_id>/<attachment_id>`) into `pending_file_deletes` | **Transient outbox, not an audit log:** drained and deleted immediately by `cleanup()` on delete/upload; stores no actor or timestamp. |

---

## 2. Fields Stored in Existing Trace-Bearing Tables

Verified against `apps/api/src/db/schema.ts`, `apps/api/migrations/0001_users.sql`–`0007_read_order.sql`, `apps/api/src/db/details.ts`, `apps/api/src/routes/*.ts`, `packages/shared/scripts/verify-export.mjs`, and `apps/web/src/card/Sections.tsx`:

| Table | Trace / Timestamp / Authorship Columns | API Exposure | Notes |
| --- | --- | --- | --- |
| `users` | `id`, `email`, `created_at` | `createdAt` returned only by `GET /api/me` (`apps/api/src/index.ts`). Member lists and `cardDetail` expose only `id`, `email`. | No `last_login_at` or `updated_at`. |
| `boards` | `created_at`, `updated_at`, `archived_at` | `created_at` used only for `ORDER BY` in `GET /api/boards`; **`updated_at` is write-only** (never read or returned); `archived_at` is exposed **only** in `GET /api/boards/:id/export` (`apps/api/src/db/details.ts`). | No `created_by` or `updated_by`. |
| `board_members` | `board_id`, `user_id`, `role`, `starred`, `created_at` | `role` and `starred` exposed; **`created_at` is write-only** (never read or returned, including in `/export`). | No `updated_at` (role changes overwrite `role` with no timestamp) and no `invited_by`. |
| `lists` | `created_at`, `updated_at`, `archived_at` | Omitted from normal board/list/archive endpoints (`apps/api/src/routes/boards.ts`, `lists.ts`); **`createdAt`, `updatedAt`, and `archivedAt` are all exposed in `GET /api/boards/:id/export`** (`boardExport` spreads `...list` in `apps/api/src/db/details.ts`, validated by `packages/shared/scripts/verify-export.mjs`). `archived_at` also orders `GET /api/boards/:id/archived`. | No `created_by` or `updated_by`. |
| `cards` | `created_at`, `updated_at`, `archived_at` | `created_at` used only for `newest`/`oldest` sort in `POST /api/lists/:id/sort` (omitted from `toCard()` and `/export`); `updated_at` exposed as `updatedAt` in `toCard()` (used for optional `expectedUpdatedAt` optimistic concurrency in `PATCH /api/cards/:id`, unused by SPA); `archived_at` orders `GET /api/boards/:id/archived` and is projected only as boolean `archived` in `/export` (`boardCards` in `apps/api/src/db/details.ts`). | Monotonic `+0.001s` via `nextCardTimestamp()` (`apps/api/src/db/cardVersion.ts`) on card patch/archive/restore/non-rebalance move and `POST /lists/:id/archive-cards`; plain `new Date().toISOString()` on rebalance move, list sort, `move-cards`, card-member put/delete, and cover-attachment delete; **unchanged** by label, checklist, comment, or attachment-upload mutations. |
| `comments` | `id`, `card_id`, `user_id`, `body`, `created_at`, `updated_at` | All fields (plus joined `users.email`) exposed by `GET /api/cards/:id` and `GET /api/boards/:id/export`. Rendered in `apps/web/src/card/Sections.tsx` (shows email, formatted `createdAt`, and `· edited` when `updatedAt` is non-null). | Only entity storing both actor (`user_id`) and edit timestamp (`updated_at`), but mutable and permanently deletable. |
| `attachments` | `id`, `card_id`, `user_id`, `object_key`, `filename`, `content_type`, `size`, `created_at` | `publicAttachment()` (`apps/api/src/db/details.ts`) exposes all fields except `objectKey` in `GET /api/cards/:id`. The board export also includes the stored key. `apps/web/src/card/Sections.tsx` does **not** render `userId` or `createdAt` in the UI. | `user_id` records the uploader only while the attachment exists. |
| `pending_file_deletes` | `object_key` | Never exposed by any API route. | Transient queue; no timestamp or actor. |
| `labels`, `card_labels`, `card_members`, `checklists`, `checklist_items` | *(none)* | N/A | Zero timestamp columns and zero actor columns (`apps/api/src/db/schema.ts`). |

---

## 3. Who Can Read Activity / Trace Data (Roles & Permissions)

Because Tact has no activity/audit endpoints, **no role** (not board `owner`, board `member`, `HELICON_OWNER_EMAIL`, nor any global admin—Tact has no global admin role in D1) can read an audit trail through the application.

For the incidental traces that exist in D1, read access is enforced by `authMiddleware` (`apps/api/src/auth.ts`), `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts`, and `apps/api/src/routes/*.ts`:

| Principal | Incidental Trace Read Access | Code Path |
| --- | --- | --- |
| **Unauthenticated** | None (`401 UNAUTHORIZED` on all `/api/*`). | `apps/api/src/auth.ts`, `apps/api/src/index.ts` |
| **Authenticated non-member (outsider)** | Own `users.createdAt` via `GET /api/me` only. All foreign boards/cards/members/archives/exports fail closed with `404 NOT_FOUND`. | `apps/api/src/index.ts`, `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts` |
| **Board `member`** | Identical read access to board `owner` on every existing trace: `cards.updatedAt`, all `comments` (`userId`, `email`, `createdAt`, `updatedAt`) and `attachments` metadata (`userId`, `createdAt`) on active cards (`GET /api/cards/:id`); archived lists/cards on active boards (`GET /api/boards/:id/archived`); current member roster (`GET /api/boards/:boardId/members`); archived board list (`GET /api/boards?archived=true`); and **full board JSON export including archived boards, archived lists (`createdAt`, `updatedAt`, `archivedAt`), archived cards, all comments, all attachment metadata, and member roles** (`GET /api/boards/:id/export`). | `apps/api/src/routes/boards.ts`, `cards.ts`, `members.ts`, `apps/api/src/db/details.ts` |
| **Board `owner`** | Same trace read access as board `member`. Being `owner` grants **no** additional audit visibility, history endpoint, or read access to write-only columns (`boards.updated_at`, `board_members.created_at`). | `apps/api/src/routes/boards.ts`, `members.ts` |
| **Removed board member** | Immediate `404 NOT_FOUND` on all board, card, archive, and export endpoints—even for comments and attachments they authored (which remain visible to remaining board members). | `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts` |
| **Helicon owner (`HELICON_OWNER_EMAIL`)** | Can read stateless Helicon `/overview` (`GET /api/agents/overview`) and approve tasks; completely orthogonal to D1 `board_members` roles and grants no Tact audit access. | `apps/api/src/routes/agents.ts` |
| **Cloudflare / Wrangler operator** | Out-of-band D1 inspection (`wrangler d1 execute` / `d1 export`, `README.md`, `docs/deployment.md`) can read write-only columns (`boards.updated_at`, `board_members.created_at`, `cards.created_at`, `pending_file_deletes`). Production IAM and Cloudflare audit logging are **unverified**. | `wrangler.local.jsonc.example`, `docs/deployment.md` |

**Noteworthy permission detail on `GET /api/boards/:id/export`:** Unlike `GET /api/boards/:id` and `GET /api/boards/:boardId/members` (which call `visibleBoard()` requiring `boards.archived_at IS NULL` in `apps/api/src/db/access.ts`), `boardExport()` (`apps/api/src/db/details.ts`) filters only by `board_members.user_id = userId` and omits `isNull(boards.archivedAt)`. Any `member` (not just `owner`) can therefore read an archived board's full contents, comments, attachment metadata, and member roster via `/api/boards/:id/export` (and the SPA exposes the **Export JSON** button for archived boards to both roles in `apps/web/src/components/ArchiveDrawer.tsx`).

---

## 4. Retention, Cleanup & Expiration

- **No scheduled/cron jobs in the Worker:** Neither `wrangler.jsonc` nor `wrangler.local.jsonc.example` configures `triggers.crons`, Queues, or Durable Objects. `apps/api/src/index.ts` exports `default app` (Hono fetch handler only) and defines **no** `scheduled()` handler.
- **No retention or auto-purge for archived records or metadata:**
  - Soft-archived boards (`boards.archived_at`), lists (`lists.archived_at`), and cards (`cards.archived_at`) remain in D1 (with all child rows and R2 attachments) indefinitely until manually restored or—for cards in active lists only—permanently deleted via `DELETE /api/cards/:id` (`apps/api/src/routes/attachments.ts`).
  - Boards, lists, and users have **no** permanent `DELETE` endpoint anywhere in `apps/api/src/routes/*.ts` (`comments.user_id` and `attachments.user_id` also default to `ON DELETE NO ACTION` in `apps/api/migrations/0003_card_details.sql`).
  - Comments and attachments have no TTL or archival purge.
- **Only automated cleanup mechanism — `pending_file_deletes` R2 outbox:**
  - Trigger `queue_attachment_cleanup` (`AFTER DELETE ON attachments`, `apps/api/migrations/0003_card_details.sql`) inserts `OLD.object_key` into `pending_file_deletes` inside the same SQLite transaction as direct attachment deletion (`DELETE /api/attachments/:id`) or cascaded card deletion (`DELETE /api/cards/:id`). Failed R2 rollbacks during `POST /api/cards/:id/attachments` also enqueue into `pending_file_deletes` (`apps/api/src/routes/attachments.ts`).
  - `cleanup(db, bucket)` (`apps/api/src/routes/attachments.ts`) drains up to 80 keys per loop (`bucket.delete(keys)` then `DELETE FROM pending_file_deletes`).
  - **Request-driven only:** `cleanup()` runs only on `POST /api/cards/:id/attachments` (via `c.executionCtx.waitUntil` with awaited catch fallback), `DELETE /api/attachments/:id` (awaited), and `DELETE /api/cards/:id` (awaited). If R2 fails during a delete and no subsequent upload or delete occurs, queued keys remain in `pending_file_deletes` and objects stay in R2 until the next file write/delete.
- **External / Cloudflare-layer retention (unverified):** D1 Time Travel history window, R2 bucket lifecycle policies, Workers Logs/Observability retention, Cloudflare Access logs, and manual `wrangler d1 export` backups (`README.md`) are outside tracked code and **unverified**.

---

## 5. Significant Mutations & Actions Leaving No Trace Today

All 40 write endpoints plus sensitive read/export endpoints leave no audit trail. The highest-impact blind spots in the current codebase are:

### 5.1 Permanent Deletes (Data & Authorship Destroyed Without Trace)

| Action | Endpoint & File | Allowed Roles | What Is Lost / Untraced |
| --- | --- | --- | --- |
| Permanently delete card (active or archived, in active list) | `DELETE /api/cards/:id` (`apps/api/src/routes/attachments.ts`) | **Any board `member`** or `owner` | Hard-deletes `cards` row and cascades `card_members`, `card_labels`, `checklists`, `checklist_items`, `comments`, and `attachments` (and deletes R2 blobs via `pending_file_deletes` + `cleanup()`). Zero record that the card existed or who deleted it. |
| Permanently delete any card attachment | `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts`) | **Any board `member`** or `owner` (no uploader check) | Any collaborator can permanently delete another user's (including an owner's) uploaded file and its `attachments` row. Only touches `cards.updated_at` if it was `cover_attachment_id`. Zero trace of deleted filename, uploader, or deleter. |
| Permanently delete board label | `DELETE /api/labels/:id` (`apps/api/src/routes/details.ts`) | **Any board `member`** or `owner` | Permanently deletes a board-wide label and cascades removal from `card_labels` across every card on the board. Does not update `boards.updated_at` or `cards.updated_at`; leaves zero trace. |
| Permanently delete comment | `DELETE /api/comments/:id` (`apps/api/src/routes/details.ts`) | Comment author (with active card access) | Hard-deletes `comments` row without touching `cards.updated_at`. Zero trace that a comment existed or was removed. |
| Permanently delete checklist group or item | `DELETE /api/checklists/:id`, `DELETE /api/checklist/:id` (`apps/api/src/routes/details.ts`) | **Any board `member`** or `owner` | Hard-deletes checklist group (cascading its `checklist_items`) or item without touching `cards.updated_at`. Zero trace. |

### 5.2 Permission, Role & Membership Changes

| Action | Endpoint & File | Allowed Roles | What Is Lost / Untraced |
| --- | --- | --- | --- |
| Invite / add board member or co-owner | `POST /api/boards/:boardId/members` (`apps/api/src/routes/members.ts`) | Active board `owner` | Records only write-only `board_members.created_at`; no `invited_by` actor, no distinction between invited as `member` vs directly as `owner`, and silently auto-provisions `users` row if email is new. |
| Promote `member` to `owner` or demote co-owner to `member` | `PATCH /api/boards/:boardId/members/:userId` (`apps/api/src/routes/members.ts`) | Active board `owner` (guarded by `keep_owner_on_role_change` trigger in `0004_sharing.sql`) | Overwrites `board_members.role` in place with **no timestamp (`board_members` has no `updated_at`), no actor, and no previous role**. |
| Remove member/co-owner or self-leave board | `DELETE /api/boards/:boardId/members/:userId` (`apps/api/src/routes/members.ts`) | Active board `owner`, or target user (self-leave; guarded by `keep_owner_on_leave` trigger in `0004_sharing.sql`) | Hard-deletes `board_members` row and silently triggers `clear_assignments` (`0003_card_details.sql`) and `clear_card_members` (`0005_trello_parity.sql`) across all active and archived cards on the board (without updating `cards.updated_at`). Leaves zero record of who was removed, whether it was self-leave or owner removal, who acted, or which assignments were cleared. |

### 5.3 Data Exports & Bulk Reads

| Action | Endpoint & File | Allowed Roles | What Is Lost / Untraced |
| --- | --- | --- | --- |
| Export entire board JSON (including archived items, comments, members, attachment URLs) | `GET /api/boards/:id/export` (`apps/api/src/routes/boards.ts`, `apps/api/src/db/details.ts`; UI triggers in `apps/web/src/App.tsx` and `apps/web/src/components/ArchiveDrawer.tsx`) | **Any `owner` or `member` — including on archived boards** | Full board exfiltration leaves zero D1 record and zero Worker log. |
| Download or preview card attachment bytes | `GET /api/attachments/:id/download`, `GET /api/attachments/:id/preview` (`apps/api/src/routes/attachments.ts`) | Any active board member | Streams raw R2 object bytes with zero access record in Tact. |
| Cross-board card search | `GET /api/search` (`apps/api/src/routes/search.ts`) | Any authenticated user (scoped to active boards they belong to) | Leaves no query/access log. |

### 5.4 External Agent Execution Approvals

| Action | Endpoint & File | Allowed Roles | What Is Lost / Untraced |
| --- | --- | --- | --- |
| Approve queued Helicon agent task | `POST /api/agents/tasks/:id/approve` (`apps/api/src/routes/agents.ts`) | `HELICON_OWNER_EMAIL` only (when `HELICON_TOKEN` and `HELICON_OWNER_EMAIL` are configured) | Triggers external task execution on `https://helicon.jakubrasken.com` using the shared `HELICON_TOKEN` Bearer header with **no caller-identity header forwarded**, zero local D1 write, and zero Worker log. Upstream Helicon logging is **unverified**. |

### 5.5 Soft-Archives, Restores, Content Edits & Auth Failures

- **Archive & restore (`PATCH /api/boards/:id`, `POST /api/boards/:id/restore`, `PATCH /api/lists/:id`, `POST /api/lists/:id/restore`, `POST /api/lists/:id/archive-cards`, `PATCH /api/cards/:id`, `POST /api/cards/:id/restore`):** Archiving writes `archived_at` with no actor; restoring resets `archived_at` to `NULL`, erasing evidence that the item was ever archived.
- **In-place edits, moves, copies, sorts & bulk moves (`PATCH /api/boards/:id`, `PATCH /api/lists/:id*`, `POST /api/lists/:id/{copy,sort,move-cards}`, `PATCH /api/cards/:id*`, `POST /api/cards/:id/copy`, `PATCH /api/comments/:id`, `PATCH /api/labels/:id`, `PATCH /api/checklists/:id`, `PATCH /api/checklist/:id`, `PUT`/`DELETE /api/cards/:cardId/{members,labels}/*`, `PATCH /api/boards/:id/star`):** Overwrite current state with no actor and no before/after history. Label, checklist, and comment mutations do not even advance `cards.updated_at`.
- **Auth & authorization rejections (`401` in `apps/api/src/auth.ts`; `403`/`404` across `apps/api/src/routes/*.ts` and `agents.ts`):** Rejected silently with no application-level security event recorded.

---

## 6. Ranked Smallest Useful Next Steps

Ordered by highest risk reduction per unit of change, scoped specifically to Tact's D1 + Drizzle + Hono Worker architecture:

1. **Add an append-only `audit_events` D1 table (`0008_audit_events.sql`) and log only high-risk mutations first.**
   - Schema: `id`, `board_id` (nullable for `/api/agents/*`; **no** `ON DELETE CASCADE` from `cards`/`attachments` so delete traces survive), `actor_user_id` (nullable for `/api/agents/*`), `actor_email` (snapshot so identity remains readable even if a member leaves), `action`, `target_type`, `target_id`, `metadata_json`, `created_at`, indexed on `(board_id, created_at, id)`.
   - Wire into existing atomic write paths (`db.batch` where possible) for the highest-impact blind spots only:
     - Membership & roles: `POST`/`PATCH`/`DELETE /api/boards/:boardId/members*` (`apps/api/src/routes/members.ts`) — capturing target email, old/new role, and `self_leave` vs `removed`.
     - Permanent deletes: `DELETE /api/cards/:id` and `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts`) — capturing deleted card title / attachment filename and uploader before deletion.
     - Board lifecycle & export: `PATCH /api/boards/:id` (`archived: true`), `POST /api/boards/:id/restore`, and `GET /api/boards/:id/export` (`apps/api/src/routes/boards.ts`).
     - External approvals: `POST /api/agents/tasks/:id/approve` (`apps/api/src/routes/agents.ts`) on upstream `2xx`, recording `task_id` and `c.get('email')`.

2. **Add an owner-only paginated read endpoint (`GET /api/boards/:id/activity`) reusing `readPage()` (`apps/api/src/lib/page.ts`).**
   - Restrict board audit reads to `board_members.role = 'owner'` (matching `apps/api/src/routes/members.ts` and `apps/api/src/routes/boards.ts`) so non-owner collaborators cannot inspect owner-level membership/export logs, and explicitly allow owners to read events for archived boards too.

3. **Align `GET /api/boards/:id/export` permissions on archived boards (`apps/api/src/db/details.ts`).**
   - `boardExport()` currently lets any `member` export an archived board's full contents and member roster even though `GET /api/boards/:id` and `GET /api/boards/:boardId/members` return `404` while archived. Explicitly decide whether archived-board exports should be owner-only (matching `POST /api/boards/:id/restore`) and update `ArchivedBoardsModal` (`apps/web/src/components/ArchiveDrawer.tsx`) to match.

4. **Add a Cloudflare Cron Trigger + `scheduled()` handler for bounded retention and stuck-outbox cleanup.**
   - Change `apps/api/src/index.ts` from `export default app` to `{ fetch: app.fetch, scheduled }` and add `triggers.crons` to `wrangler.local.jsonc.example` (and `wrangler.local.jsonc`) to prune `audit_events` older than a chosen retention window and opportunistically drain `pending_file_deletes` (`apps/api/src/routes/attachments.ts`) even when no file upload/delete happens.
   - Alongside this, verify live `wrangler.local.jsonc` and Cloudflare account settings for Workers Observability logs, Cloudflare Access logs, and D1 Time Travel retention (currently unverified from git).

5. **Optionally extend to card-level activity only after high-risk audit logging is proven.**
   - If user-facing card history is later desired, record lower-severity mutations (card moves, edits, archives/restores, label/checklist changes, comment edits/deletes) into the same event schema (with a `card_id` index) and render a read-only feed beside `Comments` in `apps/web/src/card/CardDialog.tsx` and `apps/web/src/card/Sections.tsx`.
