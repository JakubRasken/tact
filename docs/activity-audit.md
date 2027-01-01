# Tact Activity & Audit Trail Audit

This document audits Tact's activity/audit trail across every mutating API operation by reading the schema, migrations, Worker route handlers, export queries, and frontend components. Every claim cites verified `file:line` locations.

For the full HTTP API contract, database schema, and role matrix, see [docs/api-reference.md](api-reference.md), [docs/data-model.md](data-model.md), and [docs/roles-and-permissions.md](roles-and-permissions.md).

---

## 1. Executive Summary

1. **No dedicated activity/audit log exists on this branch.**
   - All 15 D1 tables defined across `apps/api/migrations/0001_users.sql`–`0008_owner_login.sql` and `apps/api/src/db/schema.ts:1-231` are domain and auth tables (`users`, `boards`, `board_members`, `lists`, `cards`, `card_members`, `labels`, `card_labels`, `checklists`, `checklist_items`, `comments`, `attachments`, `pending_file_deletes`, `owner_sessions`, `login_limits`). There is no `activity`, `activities`, `audit_log`, or `events` table.
   - `apps/api/src/index.ts:1-75` mounts no activity endpoints; `boardExport()` (`apps/api/src/db/details.ts:242-343`) exports no activity stream; `apps/web/src/card/CardDialog.tsx` and `apps/web/src/card/Sections.tsx` render only `card.updatedAt`, comments (`email`, `createdAt`, `updatedAt`), and attachments (`filename`, `size`, `createdAt`).
   - Adding a persisted activity trail requires a new D1 SQL migration (for example `0009_activity.sql`), which is intentionally out of scope for migration-free changes.
2. **Existing audit-adjacent metadata is partial and uneven.**
   - Only `comments` (`user_id`, `created_at`, `updated_at`), `attachments` (`user_id`, `created_at`), and `board_members` (`user_id`, `role`, `created_at`) record an acting `user_id` alongside creation timestamps.
   - `boards`, `lists`, and `cards` store `created_at`, `updated_at`, and `archived_at` without `created_by` or `updated_by` columns.
   - `labels`, `card_labels`, `checklists`, `checklist_items`, and `card_members` store neither actor nor timestamps.
3. **Safe, migration-free fixes applied during this audit:**
   - **Monotonic card timestamps (`cards.updated_at`) across all card-timestamping routes:** hardened `nextCardTimestamp()` and added `NEXT_CARD_TIMESTAMP_SQL` in `apps/api/src/db/cardVersion.ts` (using `coalesce(strftime(...), '')` so non-ISO legacy values cannot yield `NULL` in SQLite scalar `max()`), and applied it to `applyRebalance()` for `cards` (`apps/api/src/lib/order.ts`), `POST /api/lists/:id/move-cards` (`apps/api/src/routes/lists.ts`), and `PUT`/`DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts`). Previously these three paths wrote raw `now`, allowing same-millisecond timestamp collisions or regressions past a prior `PATCH /api/cards/:id`.
   - **Atomic write-time visibility rechecks:** `PATCH`/`DELETE /api/labels/:id`, `PATCH`/`DELETE /api/checklists/:id`, `PATCH`/`DELETE /api/checklist/:id` (`apps/api/src/routes/details.ts`), and `PATCH /api/lists/:id` (`apps/api/src/routes/lists.ts`) now re-check active board/card visibility inside the write `WHERE` clause and return `404` if 0 rows match (preventing concurrent post-revocation/post-archive mutations and preventing `200 undefined` responses on concurrent deletion).
   - **Pagination caps preserved:** PR #95 pagination (`readPage` in `apps/api/src/lib/page.ts`, 100/250/50 page sizes and `X-Next-Offset` headers) and `boardExport()` v1 wire shape are completely unchanged.

---

## 2. Complete Enumeration of Mutating Operations

Every registered mutating route (`POST`, `PUT`, `PATCH`, `DELETE`) in `apps/api/src/index.ts:36-56`, plus the two intentionally absent permanent delete routes:

### 2.1 Boards & Imports

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Create board | `POST /api/boards` (`apps/api/src/routes/boards.ts:51-89`) | None | Initial `owner` in `board_members.user_id` (`:76`) | `boards.created_at`, `boards.updated_at`, `board_members.created_at` (`:71-79`) | Non-idempotent (`crypto.randomUUID()`) — retry creates a second board | Yes (`boards` + `members` exported in `db/details.ts:242-343`) |
| Rename / edit board description | `PATCH /api/boards/:id` (`apps/api/src/routes/boards.ts:154-208`) | None | None | `boards.updated_at` (`:196`) | Idempotent for same payload | Yes (`boards.updatedAt` exported) |
| Archive board | `PATCH /api/boards/:id` `{ archived: true }` (`apps/api/src/routes/boards.ts:181-190`) | None | None | `boards.archived_at`, `boards.updated_at` (`:184`) | Second call returns `404` (already archived) | Yes (`archived: true`, `archivedAt` exported) |
| Restore board | `POST /api/boards/:id/restore` (`apps/api/src/routes/boards.ts:238-274`) | None | None | `boards.archived_at = NULL`, `boards.updated_at` (`:267`) | Second call returns `404` (already active) | Yes (`archivedAt` cleared; no history of prior archive) |
| Star / unstar board | `PATCH /api/boards/:id/star` (`apps/api/src/routes/boards.ts:210-236`) | None | `board_members.user_id` (`:230`) | None | Idempotent (`starred` boolean) | Caller's own `starred` exported; other members omitted (`db/details.ts:311`) |
| Delete board permanently | `DELETE /api/boards/:id` (not implemented — `404`, `apps/api/src/index.ts:57`) | N/A | N/A | N/A | N/A | Boards are archive-only |
| Import Trello board | `POST /api/imports/trello` (`apps/api/src/routes/trello.ts:115-174`) | None | Importer as `owner` in `board_members` (`:140`) | `created_at`, `updated_at`, optional `archived_at` (`:103,138`) | Idempotent via SHA-256 `trello-<hash>` key (`:109-131`, returns `200` on repeat) | Yes; Trello's own activity history is explicitly omitted (`README.md:226`) |

### 2.2 Board Members

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Add board member / co-owner | `POST /api/boards/:boardId/members` (`apps/api/src/routes/members.ts:38-60`) | None | Target `board_members.user_id` (not inviter) | `board_members.created_at` (`:51`) | Duplicate returns `409 CONFLICT` (`ON CONFLICT DO NOTHING`) | Yes (`members[].createdAt` exported in `db/details.ts:281-283`) |
| Change member role | `PATCH /api/boards/:boardId/members/:userId` (`apps/api/src/routes/members.ts:62-109`) | None | None | None | Idempotent for same role; last-owner demotion returns `409` | Current role exported; prior role history lost |
| Remove member / leave board | `DELETE /api/boards/:boardId/members/:userId` (`apps/api/src/routes/members.ts:62-109`) | None | None | None | Second call returns `404`; last-owner leave returns `409` | Membership row deleted; triggers clear `assignee_id` & `card_members`, while `comments` & `attachments` keep author `user_id` |

### 2.3 Lists

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Create list | `POST /api/boards/:boardId/lists` (`apps/api/src/routes/lists.ts:45-100`) | None | None | `lists.created_at`, `lists.updated_at` (`:76`) | Deduplicated when `requestId` is supplied (`createId` in `lib/createId.ts:4-18`); non-idempotent without `requestId` | Yes (`createdAt`, `updatedAt`, `archivedAt` exported) |
| Rename list | `PATCH /api/lists/:id` (`apps/api/src/routes/lists.ts:102-144`) | None | None | `lists.updated_at` (`:124`) | Idempotent for same title | Yes |
| Archive list | `PATCH /api/lists/:id` `{ archived: true }` (`apps/api/src/routes/lists.ts:102-144`) | None | None | `lists.archived_at`, `lists.updated_at` (`:123`) | Second call returns `404` | Yes (`archived: true`, `archivedAt` exported) |
| Move / reorder list | `PATCH /api/lists/:id/move` (`apps/api/src/routes/lists.ts:146-239`) | None | None | `lists.updated_at` (`:197`, `lib/order.ts:87`) | Repeat of same stale neighbors returns `409` if neighbors changed | Final `position` & `updatedAt` exported |
| Restore list | `POST /api/lists/:id/restore` (`apps/api/src/routes/lists.ts:241-296`) | None | None | `lists.archived_at = NULL`, `lists.updated_at` (`:287`) | Second call returns `404` | Yes (`archivedAt` cleared) |
| Copy list | `POST /api/lists/:id/copy` (`apps/api/src/routes/lists.ts:298-554`) | None | None | New `lists` & `cards` `created_at`/`updated_at` (`:374,403`) | Non-idempotent (`crypto.randomUUID()`) — retry duplicates list | Copied list/cards exported; comments & attachments not copied |
| Sort list cards | `POST /api/lists/:id/sort` (`apps/api/src/routes/lists.ts:556-622`) | None | None | `cards.updated_at` monotonic via `NEXT_CARD_TIMESTAMP_SQL` (`lib/order.ts:83-87`) | Safe on retry (re-sorts active cards) | Final card positions & `updatedAt` exported |
| Move all cards to another list | `POST /api/lists/:id/move-cards` (`apps/api/src/routes/lists.ts:624-662`) | None | None | `cards.updated_at` monotonic via `NEXT_CARD_TIMESTAMP_SQL` (`:649`) | Second call is a no-op (`204`, 0 active cards left in source) | Final `listId`, `position`, `updatedAt` exported |
| Archive all cards in list | `POST /api/lists/:id/archive-cards` (`apps/api/src/routes/lists.ts:664-678`) | None | None | `cards.archived_at`, monotonic `cards.updated_at` (`:674`) | Second call is a no-op (`204`) | Archived cards preserved in export |
| Delete list permanently | `DELETE /api/lists/:id` (not implemented — `404`, `apps/api/src/index.ts:57`) | N/A | N/A | N/A | N/A | Lists are archive-only |

### 2.4 Cards (Create, Edit, Due Dates, Assignees, Move, Archive, Restore, Copy, Delete)

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Create card | `POST /api/lists/:listId/cards` (`apps/api/src/routes/cards.ts:46-99`) | None | None | `cards.created_at`, `cards.updated_at` (`:78`) | Deduplicated when `requestId` is supplied (`createId`); non-idempotent without `requestId` | Yes |
| Edit card (title, description, `startDate`, `dueDate`, `completed`, `coverColor`, `coverAttachmentId`, legacy `assigneeId`) | `PATCH /api/cards/:id` (`apps/api/src/routes/cards.ts:112-238`) | None | None (except `assigneeId` / `card_members` target) | Monotonic `cards.updated_at` (`:127`) | Idempotent for same fields; stale `expectedUpdatedAt` returns `409` | Yes (current field values & `updatedAt` exported; prior values not kept) |
| Archive card | `PATCH /api/cards/:id` `{ archived: true }` (`apps/api/src/routes/cards.ts:148-156`) | None | None | `cards.archived_at`, monotonic `cards.updated_at` (`:151`) | Second call returns `404` | Yes (`archived: true`, `archivedAt`, comments, attachments exported) |
| Restore card (and archived parent list) | `POST /api/cards/:id/restore` (`apps/api/src/routes/cards.ts:325-404`) | None | None | `cards.archived_at = NULL`, monotonic `cards.updated_at` (`:365`); `lists.updated_at` if list restored (`:395`) | Second call returns `404` | Yes |
| Move / reorder card | `PATCH /api/cards/:id/move` (`apps/api/src/routes/cards.ts:563-679`) | None | None | Monotonic `cards.updated_at` on both fast path (`:635`) and rebalance path (`lib/order.ts:83-87`) | Stale neighbors return `409` | Yes |
| Copy card | `POST /api/cards/:id/copy` (`apps/api/src/routes/cards.ts:406-561`) | None | None | New card `created_at`, `updated_at` (`:466-467`) | Non-idempotent (`crypto.randomUUID()`) — retry duplicates card | Copied card exported; comments & attachments not copied |
| Delete card permanently | `DELETE /api/cards/:id` (`apps/api/src/routes/attachments.ts:322-345`) | None | None | None (row deleted) | Second call returns `404` | Permanently removed (cascades comments, checklists, labels, assignees, attachments) |
| Assign member to card | `PUT /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts:240-313`) | None | Assigned `card_members.user_id` (not assigner) | Monotonic `cards.updated_at` (`:298`) | Idempotent (`ON CONFLICT DO NOTHING`) | Yes (`assigneeIds`, `cardMemberIds`, `badges.assignees` exported) |
| Unassign member from card | `DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts:314-334`) | None | None | Monotonic `cards.updated_at` (`:327`) | Idempotent (`204` even if already unassigned) | Yes |

### 2.5 Labels

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Create board label | `POST /api/boards/:boardId/labels` (`apps/api/src/routes/details.ts:25-40`) | None | None | None | Non-idempotent (`crypto.randomUUID()`, duplicate names allowed) | Yes (`availableLabels` exported) |
| Edit label (name/color) | `PATCH /api/labels/:id` (`apps/api/src/routes/details.ts:42-73`) | None | None | None | Idempotent for same fields | Yes |
| Delete board label | `DELETE /api/labels/:id` (`apps/api/src/routes/details.ts:42-60`) | None | None | None | Second call returns `404` | Deleted; cascades `card_labels` |
| Attach label to card | `PUT /api/cards/:cardId/labels/:labelId` (`apps/api/src/routes/details.ts:75-101`) | None | None | None | Idempotent (`onConflictDoNothing()`) | Yes (`badges.labels` exported) |
| Detach label from card | `DELETE /api/cards/:cardId/labels/:labelId` (`apps/api/src/routes/details.ts:75-101`) | None | None | None | Idempotent (`204`) | Yes |

### 2.6 Checklists & Checklist Items

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Create checklist group | `POST /api/cards/:id/checklists` (`apps/api/src/routes/details.ts:103-118`) | None | None | None | Non-idempotent (`crypto.randomUUID()`) | Yes (`checklists` exported) |
| Rename checklist group | `PATCH /api/checklists/:id` (`apps/api/src/routes/details.ts:120-147`) | None | None | None | Idempotent for same title | Yes |
| Delete checklist group | `DELETE /api/checklists/:id` (`apps/api/src/routes/details.ts:120-137`) | None | None | None | Second call returns `404` | Deleted; cascades its `checklist_items` |
| Add checklist item | `POST /api/cards/:id/checklist` (`apps/api/src/routes/details.ts:149-174`) | None | None | None | Non-idempotent (`crypto.randomUUID()`) | Yes (`checklist` exported) |
| Edit / toggle checklist item | `PATCH /api/checklist/:id` (`apps/api/src/routes/details.ts:176-203`) | None | None | None | Idempotent for same `title`/`completed` | Yes |
| Delete checklist item | `DELETE /api/checklist/:id` (`apps/api/src/routes/details.ts:176-193`) | None | None | None | Second call returns `404` | Deleted |

### 2.7 Comments

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Add comment | `POST /api/cards/:id/comments` (`apps/api/src/routes/details.ts:205-234`) | None (comment row itself is the discussion record) | `comments.user_id` (`:215`) | `comments.created_at` (`:216`), `updated_at = NULL` | Deduplicated when `requestId` is supplied (`createId` in `lib/createId.ts:4-18`); non-idempotent without `requestId` | Yes (survives board/list/card archive & restore, member removal, and `boardExport()`) |
| Edit comment | `PATCH /api/comments/:id` (`apps/api/src/routes/details.ts:236-273`) | None | Original `comments.user_id` enforced (`:242,253`) | `comments.updated_at` (`:268`); `created_at` preserved | Idempotent for same body (advances `updated_at`) | Yes (`body`, `createdAt`, `updatedAt` exported; prior body not retained) |
| Delete comment | `DELETE /api/comments/:id` (`apps/api/src/routes/details.ts:236-263`) | None | Original `comments.user_id` enforced (`:242,253`) | None (row deleted) | Second call returns `404` | Permanently removed |

### 2.8 Attachments

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Upload attachment | `POST /api/cards/:id/attachments` (`apps/api/src/routes/attachments.ts:103-175`) | None | `attachments.user_id` (`:127`) | `attachments.created_at` (`:132`) | Non-idempotent (`crypto.randomUUID()`, up to 100 files/card) | Yes (metadata & R2 bytes survive archive/restore and member removal; metadata + `objectKey` + `url` exported) |
| Delete attachment | `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts:264-320`) | None | Uploader or board `owner` enforced (`:267-286`) | `cards.updated_at` (raw `now` only if clearing `cover_attachment_id`, `:297`) | Second call returns `404` | Permanently removed; R2 key queued in `pending_file_deletes` via trigger |

### 2.9 Auth & Agents

| Operation | Route & Code Location | Activity Entry | Actor Stored | Timestamp(s) Stored | Retry / Double-Submit | Survives Archive/Restore & Export |
| --- | --- | --- | --- | --- | --- | --- |
| Owner login | `POST /api/auth/login` (`apps/api/src/session.ts:69-108`) | None | Session digest bound to `OWNER_EMAIL` in `owner_sessions` | `owner_sessions.expires`, `login_limits.expires` | Creates a new session token; rate-limited (5/IP, 30/owner per 15 min) | N/A (not board data) |
| Owner logout | `POST /api/auth/logout` (`apps/api/src/session.ts:110-118`) | None | Deletes caller's `owner_sessions` row | None | Idempotent (`204`) | N/A |
| Approve Helicon task | `POST /api/agents/tasks/:id/approve` (`apps/api/src/routes/agents.ts:69-104`) | None (proxied statelessly to Helicon hub) | None in Tact D1 | None in Tact D1 | Never auto-retried; upstream returns `409` if no longer queued | N/A |

---

## 3. Audit Findings

### 3.1 Mutations With No Activity Entry

- **All 43 mutating routes** write zero rows to any activity/audit table because no such table exists in `apps/api/migrations/0001_users.sql`–`0008_owner_login.sql`.
- Consequently, Tact has no persisted history of:
  - Who created, renamed, moved, copied, archived, or restored a board, list, or card, or who changed a due date, start date, cover, completion state, label, or checklist item.
  - Prior values after edits (for example, previous card title, due date, list, or comment text).
  - Permanent deletions (`DELETE /api/cards/:id`, `DELETE /api/comments/:id`, `DELETE /api/attachments/:id`, `DELETE /api/labels/:id`, `DELETE /api/checklists/:id`, `DELETE /api/checklist/:id`).
  - Board membership changes (who invited, promoted, demoted, or removed whom).

### 3.2 Card Timestamp Consistency (`cards.updated_at`)

- `PATCH /api/cards/:id`, `POST /api/cards/:id/restore`, `PATCH /api/cards/:id/move` (non-rebalance path), and `POST /api/lists/:id/archive-cards` used monotonic `nextCardTimestamp(now)` (`apps/api/src/db/cardVersion.ts`) so rapid same-millisecond writes always advance `cards.updated_at` and invalidate stale `expectedUpdatedAt` tokens.
- **Fixed in this audit:**
  1. `applyRebalance()` (`apps/api/src/lib/order.ts:83-87`) previously wrote raw `now` when `table === 'cards'`, allowing both the rebalance path of `PATCH /api/cards/:id/move` and `POST /api/lists/:id/sort` to leave `cards.updated_at` unchanged or move it backwards past a prior same-millisecond edit. Now uses `NEXT_CARD_TIMESTAMP_SQL`.
  2. `POST /api/lists/:id/move-cards` (`apps/api/src/routes/lists.ts:647-649`) previously wrote raw `now` (unlike `archive-cards` directly below it). Now uses `NEXT_CARD_TIMESTAMP_SQL`.
  3. `PUT` and `DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts:298,327`) previously wrote raw `now` (unlike `PATCH /api/cards/:id` above them). Now use `NEXT_CARD_TIMESTAMP_SQL`.
  4. `nextCardTimestamp()` (`apps/api/src/db/cardVersion.ts:10-13`) now wraps `strftime(...)` in `coalesce(..., '')` so a legacy/non-ISO `updated_at` value cannot produce `NULL` in SQLite's scalar `max(now, NULL)` and violate `NOT NULL`.
- **Unchanged by design / scope:**
  - Child-table mutations (`card_labels`, `checklists`, `checklist_items`, `comments`, attachment uploads) intentionally do not bump `cards.updated_at` so adding a comment does not trigger `409` conflicts on concurrent card title/description edits.
  - `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts:297`) still sets raw `now` when clearing `cover_attachment_id`; left untouched here to avoid conflicting with pending attachment-lifecycle work.

### 3.3 Retry & Double-Submit Behavior

- **Protected against duplicates on retry:**
  - `POST /api/boards/:boardId/lists`, `POST /api/lists/:listId/cards`, and `POST /api/cards/:id/comments` accept optional `requestId` (UUID) and derive deterministic UUIDv8 primary keys via `createId()` (`apps/api/src/lib/createId.ts:4-18`) with `ON CONFLICT DO NOTHING` + fallback `SELECT`, producing exactly one row on concurrent or delayed retry.
  - `POST /api/imports/trello` derives a deterministic account-scoped board ID (`trello-<sha256>`, `apps/api/src/routes/trello.ts:109-131`).
  - `PUT`/`DELETE /api/cards/:cardId/members/:userId`, `PUT`/`DELETE /api/cards/:cardId/labels/:labelId`, `PATCH /api/boards/:id/star`, and `POST /api/boards/:boardId/members` (returns `409` on duplicate) are safe under retries.
- **Not deduplicated on retry (create duplicates if retried after ambiguous network failure):**
  - `POST /api/boards`, `POST /api/boards/:boardId/labels`, `POST /api/cards/:id/checklists`, `POST /api/cards/:id/checklist`, `POST /api/cards/:id/attachments`, `POST /api/lists/:id/copy`, `POST /api/cards/:id/copy`.
  - Any future activity log writer MUST guard against double-writing entries on `requestId` retries (only insert an activity row when the primary `INSERT ... ON CONFLICT DO NOTHING RETURNING` actually inserted a new row, not when the retry branch returned the existing row).

### 3.4 Deleted-Entity & Removed-Member Reference Safety

- **Removed board members with existing comments/attachments:** `comments.user_id` and `attachments.user_id` reference `users(id)` with `ON DELETE NO ACTION` (`apps/api/migrations/0003_card_details.sql:33,43`), and removing a member only deletes from `board_members`. Therefore `INNER JOIN users` in `cardDetail()` (`apps/api/src/db/details.ts:106-112`) and `boardExport()` (`apps/api/src/db/details.ts:273-276`) always resolves `comment.email`, and `Sections.tsx:579-586` renders author avatar and email safely after member removal.
- **Deleted cover attachment:** `DELETE /api/attachments/:id` clears `cards.cover_attachment_id = NULL` atomically in the same batch (`apps/api/src/routes/attachments.ts:294-309`), backed by `ON DELETE SET NULL` (`0005_trello_parity.sql:9`), so `CardDialog.tsx:537` never renders a broken cover image URL.
- **Deleted card / checklist / label:** `ON DELETE CASCADE` removes `comments`, `attachments`, `checklists`, `checklist_items`, `card_labels`, and `card_members` cleanly with zero orphaned references (`PRAGMA foreign_key_check` clean).
- **Known legacy drift (`cards.assignee_id`):** When a card has multiple assignees in `card_members` and the member stored in legacy `cards.assignee_id` is removed from `board_members`, trigger `clear_assignments` (`0003_card_details.sql:57-61`) sets `cards.assignee_id = NULL` without promoting a remaining `card_members` row (`docs/data-model.md §5`). Rendering does not break because `boardCards()` and `cardDetail()` read `card_members`, though `assigneeId` and `badges.assigneeEmail` become `null`.

### 3.5 Forgery, Actor Spoofing & Non-Owner Modification Controls

- **No client-side actor spoofing:** `authMiddleware` (`apps/api/src/auth.ts:19-59`) ignores `Cf-Access-*` headers and derives caller email exclusively from a verified `__Host-tact` D1 session cookie (or loopback `DEV_USER_EMAIL`). All write handlers resolve `user.id` server-side via `getOrCreateUser()`, and `.strict()` schemas on comments, checklists, labels, cards, and members reject client-supplied `userId`/`createdAt` fields.
- **Comment immutability against non-authors:** `PATCH` and `DELETE /api/comments/:id` (`apps/api/src/routes/details.ts:236-273`) enforce `comment.userId === user.id` (returning `403` even to board owners) and re-verify active card visibility inside the write `WHERE` clause.
- **Attachment deletion:** `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts:264-320`) enforces uploader-or-board-owner inside the delete statement.
- **Concurrent revocation/archive TOCTOU gaps fixed in this audit:**
  - `PATCH`/`DELETE /api/labels/:id` (`apps/api/src/routes/details.ts:48-73`), `PATCH`/`DELETE /api/checklists/:id` (`:126-147`), `PATCH`/`DELETE /api/checklist/:id` (`:182-203`), and `PATCH /api/lists/:id` (`apps/api/src/routes/lists.ts:125-131`) previously verified visibility only in a prior `SELECT`. They now re-verify `exists(visibleBoardQuery(...))` / `exists(visibleCardQuery(...))` inside the write `WHERE` clause and return `404` when 0 rows match.
- **Policy note (unchanged):** Any active board `member` can permanently delete any card on the board (`DELETE /api/cards/:id`), cascading other users' comments and attachments, and can edit/delete shared board labels and checklists (`docs/roles-and-permissions.md §2`).

---

## 4. Blueprint for a Future Activity Migration (`0009_activity.sql`)

When a schema migration PR adds a real activity log to Tact, it should preserve these invariants:

1. **Append-only schema:** `activity_events(id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, card_id TEXT REFERENCES cards(id) ON DELETE SET NULL, actor_user_id TEXT NOT NULL REFERENCES users(id), action TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL)` with covering index `(board_id, created_at DESC, id DESC)` and `(card_id, created_at DESC, id DESC)`.
2. **Surviving deleted targets without breaking rendering:** store lightweight target display snapshots (e.g., `title`, `filename`, `listTitle`) inside `payload_json` and use `ON DELETE SET NULL` on `card_id` so deleting a card, list, label, checklist, comment, or attachment never causes dangling joins or missing labels in the feed.
3. **Atomic & retry-safe writes:** insert the activity row inside the same `db.batch()` (or only after a confirmed non-conflicting `RETURNING` row) so rejected (`4xx`), conflicted (`409`), or `requestId`-deduplicated retries never write zero-mutation or duplicate entries.
4. **Immutable to non-owners (and all clients):** expose read-only `GET /api/boards/:id/activity` and `GET /api/cards/:id/activity` endpoints (no `POST`/`PATCH`/`DELETE` routes), using `readPage(c)` (PR #95 100-item cap + `X-Next-Offset` header) and strict board-membership visibility (`visibleBoard`/`visibleCard`).
5. **Archive, restore, and export:** retain activity rows across board/list/card archive and restore, and only extend `boardExport()` alongside an explicit export format/snapshot update (`packages/shared/scripts/verify-export.mjs` and `tests/card-features.test.ts`).
