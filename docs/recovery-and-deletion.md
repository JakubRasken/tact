# Tact Recovery, Archive & Deletion Reference

This document inventories Tact's data-recovery story as implemented in the repository: archive/restore flows for boards, lists, and cards; every hard-delete path and its authorization rules; frontend undo, confirmation, rollback, and draft-recovery affordances; child-entity behavior (comments, checklists, attachments/R2 objects, labels, assignments); retention and expiry semantics; unrecoverable ("out of luck") scenarios; existing test coverage on `main`; and ranked low-effort recovery improvements.

Every claim below is grounded in source files read directly from this repository. Items that depend on live Cloudflare infrastructure or git history (which could not be inspected in a file-only pass) are explicitly marked **Unverified**.

For related references, see [docs/api-reference.md](api-reference.md), [docs/data-model.md](data-model.md), [docs/roles-and-permissions.md](roles-and-permissions.md), [docs/deployment.md](deployment.md), and [docs/testing.md](testing.md).

---

## 1. Archive & Restore (Soft-Delete Flows)

Tact implements soft archiving via nullable ISO-8601 UTC `archived_at` columns on `boards`, `lists`, and `cards` (`apps/api/migrations/0002_board_collab.sql`, `apps/api/src/db/schema.ts`). Archive timestamps are **independent** at each level: archiving a board or list sets `archived_at` only on that row and leaves child `archived_at` values untouched (`apps/api/src/routes/boards.ts`, `apps/api/src/routes/lists.ts`).

Visibility helpers in `apps/api/src/db/access.ts` (`visibleBoard`, `visibleList`, `visibleCard`, `visibleCardQuery`) require `archived_at IS NULL` along the entire ancestor chain (`boards` → `lists` → `cards`) and fail closed with `404 NOT_FOUND` for both unauthorized and archived targets.

### 1.1 Boards

| Operation | API Endpoint & Enforcing Code | Who May Invoke | Behavior & Edge Cases | Web UI Entry Point |
| --- | --- | --- | --- | --- |
| **Archive board** | `PATCH /api/boards/:id` with `{ archived: true }` (`apps/api/src/routes/boards.ts`, `UpdateBoardInputSchema` in `packages/shared/src/index.ts`) | Active board **`owner`** only (`board.role !== 'owner'` → `403`; re-checked inside SQL `UPDATE` via `writableBoard()`) | Sets `boards.archived_at = now` and `boards.updated_at = now`; returns `204`. Sibling `title`/`description` fields in the same payload are ignored. Child lists/cards keep their own `archived_at`. | Overview tile menu (`overviewActions`) and board header menu (`boardHeaderActions`) in `apps/web/src/App.tsx` → confirmation modal `Editor` (`"Archive board?"`) in `apps/web/src/components/Editor.tsx`. Hidden from `member`. |
| **List archived boards** | `GET /api/boards?archived=true` (`apps/api/src/routes/boards.ts`, paginated via `readPage`) | Any authenticated user (returns archived boards where caller is `owner` or `member`) | Returns `Board[]` ordered by `starred DESC, created_at ASC, id ASC`. Active board endpoints (`GET /api/boards/:id`, `/members`, `/archived`) return `404` while archived. | Overview header **Archived** button (`apps/web/src/App.tsx`) → `ArchivedBoardsModal` (`apps/web/src/components/ArchiveDrawer.tsx`). |
| **Export archived board** | `GET /api/boards/:id/export` (`apps/api/src/routes/boards.ts`, `boardExport()` in `apps/api/src/db/details.ts`) | Any board member (`owner` or `member`), **even while archived** | Returns full JSON snapshot including `archived`, `archivedAt`, members, labels, active and archived lists/cards, checklists, comments, and attachment metadata + download URLs (no binary bytes or `objectKey`). | **Export JSON** button on each row in `ArchivedBoardsModal` (`apps/web/src/components/ArchiveDrawer.tsx`), calling `downloadBoardJson()` (`apps/web/src/App.tsx`). |
| **Restore board** | `POST /api/boards/:id/restore` (`apps/api/src/routes/boards.ts`) | Archived board **`owner`** only (`found.role !== 'owner'` → `403`; re-checked in SQL via `writableBoard(..., true)`) | Clears `boards.archived_at = NULL`, returns `200`. Lists/cards that were active when the board was archived immediately reappear; individually archived lists/cards remain archived. Double-restore returns `404`. | **Restore** button in `ArchivedBoardsModal` (`apps/web/src/components/ArchiveDrawer.tsx`), rendered only when `board.role === 'owner'`. |

> **Archived-board membership lock:** Because `apps/api/src/routes/members.ts` gates every membership route behind `visibleBoard()` (which requires `boards.archived_at IS NULL`), a `member` sees an archived board in **Archived boards** and can export it, but cannot restore it (`403`) and cannot leave it (`404`) until an `owner` restores the board.

### 1.2 Lists

| Operation | API Endpoint & Enforcing Code | Who May Invoke | Behavior & Edge Cases | Web UI Entry Point |
| --- | --- | --- | --- | --- |
| **Archive list** | `PATCH /api/lists/:id` with `{ archived: true }` (`apps/api/src/routes/lists.ts`, `UpdateListInputSchema`) | Any active board member (`owner` or `member` via `visibleList`) | Sets `lists.archived_at = now`; returns `204`. Sibling `title` is ignored. Child `cards.archived_at` values are **not** modified; active cards inside the list become hidden (`404`) until the list is restored. | List actions menu (`ListMenu` in `apps/web/src/board/BoardCanvas.tsx`) → **Archive list** → confirmation modal `Editor` (`"Archive list?"`) in `apps/web/src/components/Editor.tsx`. |
| **Archive all cards in list** | `POST /api/lists/:id/archive-cards` (`apps/api/src/routes/lists.ts`) | Any active board member (`visibleList`) | Sets `cards.archived_at = now` on every card in the list where `cards.archived_at IS NULL`; returns `204`. The list itself remains active. | `ListMenu` in `apps/web/src/board/BoardCanvas.tsx` → **Archive all cards**. **Executes immediately on click with no confirmation dialog.** |
| **View archived lists** | `GET /api/boards/:id/archived` (`apps/api/src/routes/boards.ts`, paginated via `readPage`) | Any active board member (`visibleBoard`) | Returns `{ lists, cards }` ordered by `archived_at DESC, id DESC`. | Board header actions → **Archived items** → **Lists** tab (`ArchiveDrawer` in `apps/web/src/components/ArchiveDrawer.tsx`). |
| **Restore list** | `POST /api/lists/:id/restore` (`apps/api/src/routes/lists.ts`) | Any active board member (board must be active; `isNull(boards.archivedAt)`) | Sets `lists.archived_at = NULL`, returns `200`. Preserves original `position` unless another active list occupies that exact position, in which case appends to `coalesce(max(position), 0) + 1024`. Cards with `archived_at IS NULL` reappear; individually archived cards remain archived. | **Archived items → Lists → Restore** (`ArchiveDrawer` in `apps/web/src/components/ArchiveDrawer.tsx`). |

### 1.3 Cards

| Operation | API Endpoint & Enforcing Code | Who May Invoke | Behavior & Edge Cases | Web UI Entry Point |
| --- | --- | --- | --- | --- |
| **Archive card** | `PATCH /api/cards/:id` with `{ archived: true }` (`apps/api/src/routes/cards.ts`, `UpdateCardInputSchema`) | Any active board member (`visibleCard`) | Sets `cards.archived_at = now` and monotonically advances `updated_at` via `nextCardTimestamp(now)` (`+0.001s` min step); returns `204`. Honors optional `expectedUpdatedAt` (`409` on mismatch, though the SPA never sends it). Sibling editable fields are ignored. | `CardDialog` (`apps/web/src/card/CardDialog.tsx`) → **Card actions** (`Picker` in `apps/web/src/card/Picker.tsx`) → **Archive** → confirmation modal (`"Archive this card?"`). |
| **View archived cards** | `GET /api/boards/:id/archived` (`apps/api/src/routes/boards.ts`) | Any active board member (`visibleBoard`) | Returns all cards on the board with `cards.archived_at IS NOT NULL` (with `listTitle`), **including cards whose parent list is also archived**. Cards that were active inside an archived list (`cards.archived_at IS NULL`) do **not** appear here. | Board header actions → **Archived items → Cards** tab (`ArchiveDrawer` in `apps/web/src/components/ArchiveDrawer.tsx`). |
| **Restore card** | `POST /api/cards/:id/restore` (`apps/api/src/routes/cards.ts`) | Any active board member (board must be active; `isNull(boards.archivedAt)`) | Atomic `db.batch`: sets `cards.archived_at = NULL` (collision-safe `position`, monotonic `updated_at`) **and**, if the parent list has `lists.archived_at IS NOT NULL`, also sets `lists.archived_at = NULL` (with collision-safe `position`). **Side effect:** reopening an archived parent list also makes any unarchived sibling cards in that list active again (verified in `tests/card-features.test.ts`). | **Archived items → Cards → Restore** (`ArchiveDrawer` in `apps/web/src/components/ArchiveDrawer.tsx`). |

---

## 2. Hard-Delete Paths & Authorization

No HTTP `DELETE` endpoint exists for **boards**, **lists**, or **users** (`apps/api/src/index.ts`, `apps/api/src/routes/*.ts`). Every permanent deletion path in the Worker is listed below:

| Entity | Endpoint & Enforcing File | Who May Invoke | Preconditions & Race Safety | UI Entry Point & Confirmation |
| --- | --- | --- | --- | --- |
| **Board** | *None* | Nobody via API | Only archivable (`PATCH /api/boards/:id`). Schema has `ON DELETE CASCADE` for direct SQL only. | None. |
| **List** | *None* | Nobody via API | Only archivable (`PATCH /api/lists/:id`). Schema has `ON DELETE CASCADE` for direct SQL only. | None. |
| **User** | *None* | Nobody via API | `comments.user_id` and `attachments.user_id` use `ON DELETE NO ACTION` (`0003_card_details.sql`), blocking even direct SQL deletion while rows exist. | None. |
| **Card** (active or archived) | `DELETE /api/cards/:id` (`apps/api/src/routes/attachments.ts`) | Any active board **`owner` or `member`** (outsiders → `404`) | **Atomic SQL check (`accessibleList`):** requires `board_members.user_id = user.id`, `boards.archived_at IS NULL`, and **`lists.archived_at IS NULL`**. Succeeds on active or archived cards in active lists; returns **`404 NOT_FOUND`** for archived cards whose parent list is also archived. | 1) Active card: `Picker.tsx` → **Card actions → Delete** → `"Permanently delete this card and its files?"`<br>2) Archived card: `ArchiveDrawer.tsx` → Trash icon → `"Delete card permanently?"` *(rendered even for cards in archived lists, where clicking fails with `"Item not found."`)*. |
| **Attachment** | `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts`) | Any active board **`owner` or `member`** (no uploader-only or owner-only check; outsiders → `404`) | Pre-checked via `authorizedAttachment()` → `visibleCard()` (active board, list, and card required; small TOCTOU window between `SELECT` and `DELETE`). | `Sections.tsx` (`Files`) → Trash icon → `"Permanently delete this attachment?"`. |
| **Comment** | `DELETE /api/comments/:id` (`apps/api/src/routes/details.ts`) | **Comment author only** (`comment.userId === user.id`) who still has active card access. Other members **and board owners/co-owners** get **`403 FORBIDDEN`** (`"Only the author can delete this comment."`). Outsiders & removed authors get `404`. | **Atomic SQL check (`writable`):** re-verifies `comments.id`, `comments.userId = user.id`, `comments.cardId`, and `exists(visibleCardQuery(...))` inside the `DELETE` statement; returns `404` if card/list archived, comment/card deleted, or member removed concurrently. | `Sections.tsx` (`CommentItem`, rendered only when `comment.userId === user.id`) → **Delete** → `"Delete this comment?"`. |
| **Checklist group** | `DELETE /api/checklists/:id` (`apps/api/src/routes/details.ts`) | Any active board **`owner` or `member`** (outsiders → `404`) | Pre-checked via `visibleCard()` (active card required; pre-delete `SELECT`). | `Sections.tsx` (`ChecklistBlock`) → **Delete** → ``Delete "${group.title}" checklist?``. |
| **Checklist item** | `DELETE /api/checklist/:id` (`apps/api/src/routes/details.ts`) | Any active board **`owner` or `member`** (outsiders → `404`) | Pre-checked via `visibleCard()` (active card required; pre-delete `SELECT`). | `Sections.tsx` (`Item`) → Trash icon → `"Delete checklist item?"`. |
| **Board label** | `DELETE /api/labels/:id` (`apps/api/src/routes/details.ts`) | Any active board **`owner` or `member`** (outsiders → `404`) | Pre-checked via `visibleBoard()` (active board required; pre-delete `SELECT`). | `Picker.tsx` (`Labels`) → edit label → Trash icon → `"Delete this label from the whole board?"`. |
| **Card–label link** *(detach)* | `DELETE /api/cards/:cardId/labels/:labelId` (`apps/api/src/routes/details.ts`) | Any active board **`owner` or `member`** | Pre-checked via `visibleCard()` + same-board label check. Idempotent (`204`). Easily reversible unless the board label itself is deleted. | `Picker.tsx` (`Labels`) checkbox toggle (no confirmation). |
| **Card–member assignment** *(unassign)* | `DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts`) | Any active board **`owner` or `member`** | Pre-checked via `visibleCard()`. Idempotent (`204`). Syncs legacy `cards.assignee_id` and `cards.updated_at`. Easily reversible. | `Picker.tsx` (`Members`) button toggle (no confirmation). |
| **Board membership** *(remove / leave)* | `DELETE /api/boards/:boardId/members/:userId` (`apps/api/src/routes/members.ts`) | Active board **`owner`** (for removing others, re-checked atomically via `isOwner()`), **or self** (`user.id === userId`) | Active board required (`visibleBoard`). DB trigger `keep_owner_on_leave` (`0004_sharing.sql`) blocks removing the board's last owner (`409 CONFLICT`). Triggers permanently wipe the user's card assignments on that board. | `Share.tsx` role `<select>` → **Remove** / **Leave** → confirmation (`"Remove member?"` / `"Leave board?"`; does **not** warn that card assignments will be cleared). |

---

## 3. What Happens to Comments, Checklists, Attachments & Other Children on Each Path

Grounded in SQL foreign keys and triggers (`apps/api/migrations/0002_board_collab.sql` through `0005_trello_parity.sql`), Drizzle schema (`apps/api/src/db/schema.ts`), and route handlers (`apps/api/src/routes/{boards,lists,cards,details,attachments,members}.ts`):

| Action / Path | Comments (`comments`) | Checklists & Items (`checklists`, `checklist_items`) | Attachments (`attachments` + R2 `ATTACHMENTS` bucket) | Labels, Assignees & Covers (`card_labels`, `card_members`, `cards.assignee_id`, `cards.cover_attachment_id`) |
| --- | --- | --- | --- | --- |
| **Archive card** (`PATCH /api/cards/:id`) | Preserved in D1; hidden (`404` on read/edit/delete, even for author); included in board JSON export. | Preserved in D1; mutations return `404`; included in export. | Metadata and R2 object bytes untouched; download/preview/delete return `404`; metadata included in export. | Preserved in D1 (including `cover_attachment_id`). Later board-member removal or board-label deletion still cascades/clears them. |
| **Archive list** (`PATCH /api/lists/:id`) | Preserved in D1; hidden (`404` for all cards in list); included in export. | Preserved in D1; mutations return `404`; included in export. | Metadata and R2 bytes untouched; download/preview/delete return `404`; metadata included in export. | Preserved in D1. `DELETE /api/cards/:id` also returns `404` for cards in this list until restored. |
| **Archive all cards** (`POST /api/lists/:id/archive-cards`) | Same as archiving each active card individually (all preserved). | Same as archiving each active card individually (all preserved). | Same as archiving each active card individually (metadata + R2 bytes preserved). | Preserved in D1. |
| **Archive board** (`PATCH /api/boards/:id`) | Preserved in D1; card/comment routes return `404`; included in `GET /api/boards/:id/export`. | Preserved in D1; routes return `404`; included in export. | Metadata and R2 bytes untouched; download/preview/delete return `404`; metadata included in export. | Preserved in D1; member routes return `404`. |
| **Restore card / list / board** (`POST .../:id/restore`) | Immediately visible again in original creation order (`created_at DESC, id DESC`). | Immediately visible again with completion state intact. | Immediately downloadable/previewable again from R2 (cover image intact). | Intact (except any labels deleted or members removed while archived). Restoring a card in an archived list also reopens the list and its unarchived sibling cards. |
| **Hard delete card** (`DELETE /api/cards/:id`) | **Permanently deleted** (`ON DELETE CASCADE` from `cards`). | **Permanently deleted** (`ON DELETE CASCADE` from `cards` to `checklists` and `checklist_items`). | `attachments` rows **permanently deleted** (`ON DELETE CASCADE`); trigger `queue_attachment_cleanup` (`0003`) inserts every `OLD.object_key` into `pending_file_deletes` in the same SQLite transaction; `await cleanup()` immediately deletes keys from R2 (retried on next upload/delete if R2 fails). | `card_labels` and `card_members` cascade-deleted; board `labels` and `users` untouched. |
| **Hard delete attachment** (`DELETE /api/attachments/:id`) | Untouched. | Untouched. | Row deleted in D1; trigger `queue_attachment_cleanup` queues `object_key` into `pending_file_deletes`; `await cleanup()` deletes R2 object immediately (or retries on next upload/delete). | Atomic `db.batch` sets `cards.cover_attachment_id = NULL` (and `updated_at = now`) if this attachment was the card's cover. |
| **Hard delete checklist group** (`DELETE /api/checklists/:id`) | Untouched. | Group deleted; **all `checklist_items` in that group permanently deleted** (`ON DELETE CASCADE` from `checklists`). | Untouched. | Untouched. |
| **Hard delete checklist item** (`DELETE /api/checklist/:id`) | Untouched. | Single item permanently deleted. | Untouched. | Untouched. |
| **Hard delete comment** (`DELETE /api/comments/:id`) | Single comment permanently deleted. | Untouched. | Untouched. | Untouched. |
| **Hard delete board label** (`DELETE /api/labels/:id`) | Untouched. | Untouched. | Untouched. | `labels` row deleted; **all `card_labels` links across active and archived cards on the board permanently deleted** (`ON DELETE CASCADE`). |
| **Remove board member / leave** (`DELETE /api/boards/:boardId/members/:userId`) | **Preserved** with author email/ID intact; former member gets `404` and regains edit/delete authority if re-invited. | Untouched. | **Preserved** with uploader `user_id` intact; former member gets `404`. | Triggers `clear_assignments` (`0003`) and `clear_card_members` (`0005`) **permanently clear** the user's `cards.assignee_id` and `card_members` across all active and archived cards on that board. Per-board `starred` flag deleted. |
| **Copy card / copy list** (`POST .../copy`) *(non-destructive)* | **Not copied.** | Copied (with remapped checklist group IDs). | **Not copied** (R2 blobs not duplicated). | Labels, valid assignees, `coverColor`, dates copied; `coverAttachmentId` reset to `null`. (`card/copy` resets `completed = false`; `list/copy` preserves `completed`.) |
| **Direct SQL delete of board or list** *(no HTTP route)* | Cascaded (`boards` → `lists` → `cards` → `comments`). | Cascaded (`checklists`, `checklist_items`). | Cascaded (`attachments`); `queue_attachment_cleanup` populates `pending_file_deletes`, which only drains when a Worker upload/delete later runs `cleanup()`. | `board_members`, `labels`, `card_labels`, `card_members` cascaded (`keep_owner_on_leave` allows cascade once parent `boards` row is gone). |

---

## 4. Frontend Undo, Confirmation, Rollback & Draft-Recovery Affordances

### 4.1 True User-Facing Undo: None

There is **no** user-facing undo system anywhere in `apps/web/src/`:
- No "Undo" action button in `Toast` (`apps/web/src/components/Controls.tsx` only renders `message` + a **Dismiss** `X` button).
- No client-side or server-side undo stack / command history.
- No global `Cmd/Ctrl + Z` handler (text undo only works natively inside an active focused `<input>` or `<textarea>`).

### 4.2 Preventive Confirmations (Where Present vs. Missing)

- **Confirmed before firing:**
  - Archive board (`Editor.tsx`: `"Archive board?"`), Archive list (`Editor.tsx`: `"Archive list?"`), Archive card (`Picker.tsx` / `CardDialog.tsx`: `"Archive this card?"`).
  - Hard-delete active card (`Picker.tsx` / `CardDialog.tsx`: `"Permanently delete this card and its files?"`), hard-delete archived card (`ArchiveDrawer.tsx`: `"Delete card permanently?"` + warning `"This cannot be undone."`).
  - Hard-delete attachment, comment, checklist group, checklist item, board label (`CardDialog.tsx` confirmation modal invoked from `Sections.tsx` and `Picker.tsx`).
  - Remove member / leave board / change role (`Share.tsx`).
  - Approve Helicon task (`Agents.tsx` browser `confirm()`).
- **Unconfirmed destructive or hard-to-reverse actions:**
  - **Archive all cards** (`ListMenu` in `apps/web/src/board/BoardCanvas.tsx`) calls `POST /api/lists/:id/archive-cards` immediately on click with **no confirmation modal**.
  - **Sort by** (`POST /api/lists/:id/sort`) and **Move all cards** (`POST /api/lists/:id/move-cards`) execute immediately with no confirmation and overwrite manual ordering.
  - **Remove cover** (`Picker.tsx`) and **Remove dates** (`Dates.tsx`) execute immediately (low impact, manually re-applicable).

### 4.3 Error Rollbacks & Crash/Draft Recovery (Not Undo)

Tact does include solid **transient-failure and crash recovery** mechanisms in the SPA, which should not be confused with deletion undo:

1. **Optimistic drag/keyboard move rollback (`boardMove()` in `apps/web/src/board/move.ts`):** Snapshots the cached `BoardDetail` before optimistically applying a card/list move and restores it on network/server failure — unless a newer board refresh already replaced the cache (tested in `tests/drag.test.ts`).
2. **Render-crash draft rescue (`Recovery` & `useRecoveryDraft()` in `apps/web/src/Recovery.tsx`, mounted at root in `apps/web/src/main.tsx`):**
   - Keeps an in-memory `Map` of currently mounted card editor drafts: card **Title** (`CardDialog.tsx`), **Description**, new **Comment**, and **Edited comment** (`Sections.tsx`).
   - If React throws a render error, `Fallback` renders read-only `<textarea>` elements so the user can copy unsaved text before clicking **Reload** (tested in `tests/recovery.test.ts`).
   - **Scope limits:** Strictly in-memory (comment in `Recovery.tsx`: *"Never persist it across sessions"* — lost on tab close/reload), cleared immediately on unmount, and **not** wired into board title/description (`Editor.tsx`) or checklist item inputs (`Sections.tsx`).
3. **Preserving mounted editors across refetch/auth failures:**
   - `RejectionNotice` (`Recovery.tsx`) portals an `unhandledrejection` toast inside an open `<dialog>` without remounting inputs.
   - `App.tsx` keeps `CardDialog` mounted on `dialogBoard = current.data` across transient board refetch errors (tested in `tests/recovery.test.ts`).
   - `apps/web/src/lib/api.ts` stops retrying on `401`/`403` (`AccessError`) and prompts `"Sign in again. Copy any unsaved text before reloading."`.
   - `saveCommentDraft()` (`apps/web/src/card/commentDraft.ts`) retains failed comment drafts for retry and preserves text typed while an earlier post is in flight (tested in `tests/commentDraft.test.ts`).
4. **Inline edit cancel / `Escape` asymmetry (`CardDialog.tsx`, `Sections.tsx`, `docs/keyboard-shortcuts.md`):**
   - Pressing `Escape` while editing a card **Title** or **Checklist group title** cancels just that field and preserves the dialog.
   - Pressing `Escape` while editing **Description**, **Comment**, **Edited comment**, or **Checklist item** does **not** intercept `Escape`, so `CardDialog`'s `onCancel` closes the entire modal and silently discards unsaved drafts without a confirmation prompt.
5. **Board JSON export (`GET /api/boards/:id/export` + `downloadBoardJson()` in `apps/web/src/App.tsx` + `packages/shared/scripts/verify-export.mjs`):**
   - Any member can download a complete JSON snapshot of an active or archived board (validated offline via `npm run verify:export -- <board.json>`).
   - **No import exists:** Tact has no API or UI to import/restore a board from JSON (`README.md` lists import only under *Future implementation notes*), and attachment binary contents are not embedded in the JSON.

---

## 5. Retention & Expiry

### 5.1 Application & Worker Layer (Verified from Code)

**Nothing in Tact is time-limited or automatically purged:**

- **Indefinite archives:** `boards.archived_at`, `lists.archived_at`, and `cards.archived_at` store archival timestamps for ordering (`archived_at DESC` in `GET /api/boards/:id/archived`) and state checks (`IS NULL` / `IS NOT NULL`), never for expiration. Archived boards, lists, cards, comments, checklists, and R2 attachments remain stored indefinitely until restored or explicitly hard-deleted.
- **No cron / scheduled jobs:** `apps/api/src/index.ts` exports only the Hono HTTP handler (`export default app;`) with no `scheduled()` handler. Both `wrangler.jsonc` and `wrangler.local.jsonc.example` contain no `triggers` or `crons` configuration.
- **R2 outbox (`pending_file_deletes`) has no TTL or grace window:** Rows have only `object_key TEXT PRIMARY KEY` (`0003_card_details.sql`). `cleanup()` (`apps/api/src/routes/attachments.ts`) drains up to 80 keys per loop **immediately** inside `DELETE /api/attachments/:id` and `DELETE /api/cards/:id` (awaited before returning `204`), and via `waitUntil` after `POST /api/cards/:id/attachments`. Only R2 outages leave keys queued for later retry.
- **Client-side caches:** `Recovery.tsx` drafts live only in memory until unmount/reload; `App.tsx`, `CardDialog.tsx`, `ArchiveDrawer.tsx`, and `Share.tsx` use `gcTime: 0` on TanStack Query caches.

### 5.2 Infrastructure & Backup Layer (**Unverified**)

- **Manual D1 & R2 backups:** `README.md` (`## Backups`) and `docs/deployment.md` document manual `wrangler d1 export DB --remote --config wrangler.local.jsonc` snapshots and separate R2 backups, plus Cloudflare **D1 Time Travel** (`wrangler d1 time-travel restore`).
- **Unverified production state:** Whether automated D1 exports, R2 backups, R2 bucket lifecycle/versioning rules, or paid-tier D1 Time Travel retention are actually enabled in the live Cloudflare account **cannot be verified from this repository**.
- **Critical D1/R2 recovery mismatch (verified in code and `docs/deployment.md` §6):** Because `DELETE /api/cards/:id` and `DELETE /api/attachments/:id` await `cleanup()` and delete R2 objects immediately, restoring D1 to an earlier point via D1 Time Travel or a SQL export **cannot bring back deleted attachment files** (subsequent downloads/previews return `404`), and rolls back every other board write made after the restore point.

---

## 6. Recent Hard-Delete Authorization & Archive/Restore Test Coverage on `main`

Direct inspection of `apps/api/src/` and `tests/` shows extensive test coverage for both authorization and archive/restore behavior currently on this branch (commit history/SHAs are **Unverified** because git commands were not run in this file-only pass):

### 6.1 Hard-Delete & Write-Time Authorization Coverage

- **Comment delete/edit authorization & concurrency (`apps/api/src/routes/details.ts`, `tests/card-features.test.ts`):**
  - `PATCH`/`DELETE /api/comments/:id` re-checks `userId`, `cardId`, and `exists(visibleCardQuery(...))` **atomically inside the SQL statement** (`writable` predicate in `apps/api/src/routes/details.ts`).
  - `tests/card-features.test.ts` verifies:
    - Author-only edit/delete across `owner`, co-owner, `member`, `otherMember` (`403 FORBIDDEN`), and `outsider` / missing ID (`404`).
    - Access revocation across 6 scenarios (`removed member`, `archived card`, `archived list`, `archived board`, `deleted card`, `deleted board`), plus re-gaining edit/delete authority when a removed member rejoins.
    - 10 parameterized concurrency race tests (`PATCH`/`DELETE` × `deleted comment`, `deleted card`, `archived list`, `removed member`, `archived card`) injecting mid-request DB changes and asserting `404` with no mutation.
    - Clean comment cascade on active card delete, archived card delete (in active list), direct SQL list delete, and direct SQL board delete, verified with `PRAGMA foreign_key_check` = `[]`.
- **Card & attachment hard-delete authorization (`apps/api/src/routes/attachments.ts`, `tests/card-features.test.ts`):**
  - `DELETE /api/cards/:id` uses an atomic `exists(accessibleList)` predicate allowing **both `owner` and `member`** on active boards/lists while rejecting outsiders and cards inside archived lists with `404`.
  - `tests/card-features.test.ts` explicitly asserts that:
    - Outsiders receive `404` on `DELETE /api/cards/:id` and `DELETE /api/attachments/:id`.
    - A regular board **`member`** succeeds with `204` on `DELETE /api/cards/:id` (`'round-trips an archived %s across active views and export'`).
    - Both `DELETE /api/cards/:id` and `DELETE /api/attachments/:id` return `404` while the parent list is archived (`'blocks direct card and file access while a list is archived...'`).
    - Deleting an active cover attachment clears `cards.cover_attachment_id` and removes the R2 object; deleting a card removes all remaining R2 objects.
- **Note on untested hard-delete branches:** As also noted in `docs/testing.md` §6, `DELETE /api/labels/:id`, `DELETE /api/checklists/:id`, `DELETE /api/checklist/:id`, and `pending_file_deletes` retry after `bucket.failDelete = true` do not currently have dedicated integration tests.

### 6.2 Archive, Restore & Export Test Coverage

- **`tests/card-features.test.ts`:**
  - `'round-trips an archived %s across active views and export'` (`card`, `list`, `board`): checks outsider `404`, member `403` on board archive/restore, double-archive/double-restore `404`, hiding from `/api/search` and board/card GETs, intact restoration of comments, checklists, checklist items, attachments, badges, and positions, and independent archive state in `/api/boards/:id/export`.
  - `'exports complete board details and independent archive states'` + `'denies non-members the export even after archival'`: verifies `GET /api/boards/:id/export` captures active/archived states without leaking `objectKey` or raw bytes, rejects outsiders before and after archive, and confirms restoring a card inside an archived list reopens both the list and its active sibling card.
  - `'preserves independent archive flags, comments and file bytes across nested restores'`: verifies nested card → list → board archive and board → list → card restore preserves comments and R2 bytes while keeping direct card/download endpoints `404` until every ancestor is active.
  - `'blocks direct card and file access while a list is archived and restores the searchable card intact'`.
- **`tests/api.test.ts`:**
  - Starring, archiving, and restoring boards, lists, and cards (including nested card+list restore).
  - Role demotion blocking board archive/restore (`403`) while still listing archived boards in `GET /api/boards?archived=true`.
  - Collision-free position assignment on card, list, and nested card+list restores (`'assigns unique positions when restoring archived cards and lists'`).
  - Pre-archive `expectedUpdatedAt` invalidation even on same-millisecond archive+restore (`'invalidates pre-archive versions even when restored within the same millisecond'`).
  - Archive-vs-write race blocking for card `edit`, `comment`, and `move`.
  - Deterministic pagination of `GET /api/boards/:id/archived` across 0/100/101/250/251 rows.
- **`tests/verify-export.test.ts`:** Tests `packages/shared/scripts/verify-export.mjs` against valid minimal/archived exports and 10 corruption/mismatch cases.
- **Documentation drift spotted during this audit:** `docs/roles-and-permissions.md` §2.2 still describes board JSON export as client-side only (`GET /api/boards/:id`), whereas `main` now implements `GET /api/boards/:id/export` (`apps/api/src/routes/boards.ts`, `boardExport()` in `apps/api/src/db/details.ts`) for both active and archived boards.

---

## 7. Where a User Who Deleted the Wrong Thing Is Simply Out of Luck

A user who makes a mistake cannot self-recover in any of the following cases:

1. **Permanently deleted card (`DELETE /api/cards/:id`) — active or archived:** Any `member` or `owner` can permanently wipe a card, all of its comments (including other people's comments!), all checklists/items, and all attachments. R2 bytes are deleted synchronously before the `204` returns, so even an operator D1 Time Travel restore cannot recover the files.
2. **Permanently deleted attachment (`DELETE /api/attachments/:id`):** Any board member can delete any file uploaded by any other user. There is no archive/trash state for attachments, R2 deletion runs immediately in the request, and board JSON exports do not embed file bytes.
3. **Permanently deleted comment (`DELETE /api/comments/:id`):** Immediate permanent deletion by its author with no trash, edit history, or undo.
4. **Permanently deleted checklist group (`DELETE /api/checklists/:id`) or checklist item (`DELETE /api/checklist/:id`):** Immediate permanent deletion; deleting a group cascades all of its items with no recovery path.
5. **Permanently deleted board label (`DELETE /api/labels/:id`):** Any board member can permanently delete a board-wide label, cascading removal from every active and archived card on the board. Re-creating the label produces a new ID and leaves all cards untagged.
6. **Overwritten card/board/comment text or silent concurrent edit clobbering:** No version history or audit trail exists. Because `apps/web/src/card/CardDialog.tsx` never sends `expectedUpdatedAt`, concurrent edits silently overwrite each other (last-write-wins) despite backend conflict detection already existing. Additionally, pressing `Escape` inside Description, Comment, or Checklist-item editors closes `CardDialog` and silently discards unsaved text.
7. **Unconfirmed / non-reversible bulk list mutations:**
   - **Sort by** (`POST /api/lists/:id/sort`) permanently overwrites manual card positions with no undo.
   - **Move all cards** (`POST /api/lists/:id/move-cards`) merges cards into another list with no undo.
   - **Archive all cards** (`POST /api/lists/:id/archive-cards`) triggers in one click with **no confirmation dialog**; cards are not lost, but restoring them requires clicking **Restore** one card at a time in `ArchiveDrawer.tsx` (no bulk restore or filter by list).
8. **Cleared card assignments after removing a board member (`DELETE /api/boards/:boardId/members/:userId`):** `clear_assignments` and `clear_card_members` triggers permanently wipe all of that user's assignments across active and archived cards on that board (and `Share.tsx` does not warn the owner). Re-adding the user does not restore prior assignments.
9. **Exported JSON cannot be re-imported:** Even if a user exported a board before a mistake, Tact has no JSON import route or UI to recreate the board, and attachment URLs in the export point to deleted R2 objects.
10. **Broken delete UX for archived cards in archived lists *(stuck state, not data loss)*:** `ArchiveDrawer.tsx` shows a **Delete** button for archived cards whose parent list is archived, but `DELETE /api/cards/:id` rejects them with `404` (`"Item not found."`). Meanwhile, clicking **Restore** on that card unexpectedly unarchives the entire parent list and all its unarchived sibling cards.

---

## 8. Prioritized Next Steps (Smallest Recovery Improvements Ranked by Value / Effort)

Ranked highest value-per-effort first:

1. **Add confirmation to "Archive all cards" and an "Undo" action on archive toasts** *(Very High value / Very Low effort — frontend-only)*
   - Gate **Archive all cards** in `apps/web/src/board/BoardCanvas.tsx` (`ListMenu`) behind a confirmation modal (matching **Archive list**).
   - Add an optional `action?: { label: string; onClick: () => void }` prop to `Toast` (`apps/web/src/components/Controls.tsx`) so archiving a card, list, or board displays an **Undo** button for 5–8 seconds that calls the existing `POST /api/{cards,lists,boards}/:id/restore` endpoint.
2. **Require archive-before-delete for cards (remove direct hard delete from active `CardDialog`)** *(High value / Very Low effort — frontend-only)*
   - Remove the destructive **Delete** row from `Picker.tsx` (`panel === 'Actions'`) so active cards can only be archived from `CardDialog`, while permanent deletion remains available only in `ArchiveDrawer.tsx`. Prevents one-step accidental deletion of active cards with zero API or schema changes.
   - *Optional follow-up (requires updating `tests/card-features.test.ts`):* decide whether permanent `DELETE /api/cards/:id` and `DELETE /api/labels/:id` should remain `member`-accessible or be restricted to board `owner` (matching board archive/restore).
3. **Wire up existing `expectedUpdatedAt` conflict checks in `CardDialog.tsx` and guard dirty drafts on `Escape`** *(High value / Low effort — frontend-only)*
   - Pass `expectedUpdatedAt: card.updatedAt` in `CardDialog.tsx` `patch()` calls (`apps/api/src/routes/cards.ts` already returns `409` with `current`, and `apps/web/src/lib/api.ts` already allowlists the conflict message) and surface a reload/review prompt on conflict instead of silently clobbering concurrent edits.
   - Intercept `Escape` (or warn on dirty draft) in `Description`, `Comments`, and checklist-item inline editors (`apps/web/src/card/Sections.tsx`) so pressing `Escape` cancels the field edit instead of closing `CardDialog` and dropping unsaved text.
4. **Fix the `ArchiveDrawer.tsx` vs. `DELETE /api/cards/:id` mismatch and warn on assignment loss in `Share.tsx`** *(Medium-High value / Very Low effort)*
   - Align `ArchiveDrawer.tsx` with `DELETE /api/cards/:id`: either allow deleting already-archived cards (`cards.archived_at IS NOT NULL`) even when their parent list is archived (requires updating the `accessibleList` predicate in `apps/api/src/routes/attachments.ts` and the corresponding test in `tests/card-features.test.ts`), or include `listArchived` from `GET /api/boards/:id/archived` and disable/explain the delete button in `ArchiveDrawer.tsx`.
   - Add a one-line note in `Share.tsx`'s `"Remove member?"` / `"Leave board?"` confirmation explaining that the member's card assignments on this board will be cleared.
5. **Add a grace period before purging R2 blobs (`pending_file_deletes.delete_after` + Worker Cron Trigger)** *(High value / Medium effort)*
   - Instead of calling `await cleanup()` synchronously during `DELETE /api/attachments/:id` and `DELETE /api/cards/:id`, add a `delete_after` timestamp (e.g., 7–30 days) to `pending_file_deletes` and drain expired keys in a Cloudflare Worker `scheduled()` handler (`wrangler.jsonc` `triggers.crons`). This makes D1 Time Travel / SQL backup restores actually able to recover accidentally deleted attachments within the grace window.
6. **Add bulk restore in `ArchiveDrawer.tsx` and basic board JSON import** *(Medium value / Medium-High effort)*
   - Add a "Restore all" (or per-list batch restore) action for archived cards in `ArchiveDrawer.tsx` to make recovering from an accidental **Archive all cards** fast.
   - Implement `POST /api/boards/import` accepting the schema already validated by `packages/shared/scripts/verify-export.mjs` so board JSON exports become a self-service recovery mechanism (documenting that binary attachments must be re-uploaded unless backed up separately).
