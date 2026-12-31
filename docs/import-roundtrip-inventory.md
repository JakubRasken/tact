# Tact Data Import & Export Round-Trip Inventory

This document answers the mirror question to Tact's completed board export (`GET /api/boards/:id/export`): **how does data enter Tact today, can an exported board be round-tripped back in, and what would moving a Trello board into Tact require?**

Every claim below is verified directly against the Worker routes (`apps/api/src/index.ts`, `apps/api/src/routes/*.ts`), export and DB helpers (`apps/api/src/db/*.ts`, `apps/api/migrations/0001_users.sql`–`0007_read_order.sql`), shared Zod schemas (`packages/shared/src/*.ts`), web SPA (`apps/web/src/`), and `package.json`.

**Related references (not repeated here):**
- Data stores, export coverage, backups, and delete cascades: [docs/data-export-backup.md](data-export-backup.md)
- Attachment upload, MIME screening, R2 storage, and cleanup: [docs/attachment-lifecycle.md](attachment-lifecycle.md)
- Board roles, authorization matrix, and UI-vs-API differences: [docs/roles-and-permissions.md](roles-and-permissions.md)
- HTTP API surface, validation limits, and API error contract (§1 & §9): [docs/api-reference.md](api-reference.md)
- Full D1 table schemas, triggers, and DB-vs-app invariants: [docs/data-model.md](data-model.md)

---

## Executive Verdict

- **Export is strictly one-way today.** Tact has **no** JSON, CSV, Trello, or bulk import routes, UI controls, shared import schemas, or repository scripts.
- **Partial API replay is possible but lossy:** An external script calling existing authenticated REST endpoints can recreate board structure, labels, lists, cards, assignments, checklists, comments (text only), and archive states—**but** cannot preserve IDs, historical timestamps, third-party comment/attachment authorship, other members' star flags, or attachment bytes (unless fetched separately while the source board/list/card are active).
- **Direct SQL/R2 writes bypass the app:** Operator-level D1 SQL execution (`wrangler d1 execute`) and R2 object uploads can preserve all fields, but require custom conversion and must respect D1 foreign keys, triggers, and `pending_file_deletes` traps ([docs/data-export-backup.md](data-export-backup.md#43-subtle-recoverability-traps)).

---

## 1. Every Way Data Gets Into Tact Today

### 1.1 Ingestion Channels Inventory

| Channel | Status | Verified Code / Repo Evidence |
| --- | --- | --- |
| **Manual Web UI** | **Exists** | Interactive one-item-at-a-time forms in `apps/web/src/App.tsx`, `components/Editor.tsx`, `components/Share.tsx`, `board/BoardCanvas.tsx`, `card/CardDialog.tsx`, `card/Picker.tsx`, `card/Sections.tsx`, `card/Dates.tsx`. |
| **Authenticated REST API** | **Exists** | Single-entity JSON/multipart endpoints mounted in `apps/api/src/index.ts` across `routes/boards.ts`, `lists.ts`, `cards.ts`, `details.ts`, `attachments.ts`, and `members.ts`. Also includes same-board duplication (`POST /api/lists/:id/copy`, `POST /api/cards/:id/copy`). All routes require `authMiddleware` (`apps/api/src/auth.ts`). |
| **JSON / CSV / Trello / bulk import code** | **Confirmed absent** | No import routes in `apps/api/src/index.ts` (all 8 mounted modules audited: `agents`, `boards`, `lists`, `cards`, `details`, `attachments`, `members`, `search`). No import schemas in `packages/shared/src/index.ts`. No import UI or file picker in `apps/web/src/` (the only `<input type="file">` is single-card attachment upload in `apps/web/src/card/Picker.tsx`). No `scripts/` directory or import npm scripts in `package.json`. Only a 3-line future note exists in `README.md` (`## Future implementation notes` → **Trello import**). |
| **Operator direct D1 / R2 writes** | **Out-of-band only** | Manual Wrangler/SQLite CLI (`wrangler d1 execute`, `wrangler d1 time-travel restore`) and external R2 object tooling ([docs/data-export-backup.md](data-export-backup.md), [docs/deployment.md](deployment.md)). No converter or seed script exists in the repo. |

### 1.2 Entity Creation Capability Matrix

| Entity | Manual Web UI (`apps/web/src/`) | Authenticated REST API (`apps/api/src/routes/`) | Import Code / Scripts |
| --- | --- | --- | --- |
| **`users`** | **Implicit only:** auto-created on first sign-in (`GET /api/me`) or when a board owner invites an email via **Share board** (`Share.tsx`). | **Implicit only:** `getOrCreateUser()` (`apps/api/src/db/users.ts`) on authenticated requests or `POST /api/boards/:boardId/members`. **Cannot** supply custom `id` or `createdAt`; no `POST /api/users` route. | None. |
| **`boards`** | **Can create:** title (1–200 chars) + optional description (≤20,000 chars) via `Editor.tsx`; toggle own `starred` via `App.tsx`; archive later (`Editor.tsx`).<br>**Cannot:** create archived, set `id`/`createdAt`/`updatedAt`, or import. | **Can create:** `POST /api/boards` (`title`, optional `description`; caller becomes `owner`, `starred: false`), then `PATCH /api/boards/:id/star` (caller only) and `PATCH /api/boards/:id` `{ archived: true }`.<br>**Cannot:** set `id`, timestamps, other users' `starred`, or create directly archived. | None. |
| **`members` (`board_members`)** | **Can create:** board `owner` invites email via **Share board** (`Share.tsx`), always as `role: "member"` first; promoting to `owner` requires a second `PATCH`.<br>**Cannot:** invite directly as `owner`, bulk-add, or edit members on an archived board. | **Can create:** `POST /api/boards/:boardId/members` (owner-only, active board only) with `{ email, role?: "owner" \| "member" }`.<br>**Cannot:** set `createdAt`, set invitee's `starred`, or add members to an archived board. | None. |
| **`labels` & `card_labels`** | **Can create:** inside an open `CardDialog` → **Labels** (`Picker.tsx`); creating a label automatically attaches it to that card (`CardDialog.tsx`). Color picker offers 20 preset swatches.<br>**Cannot:** create board labels when the board has zero active cards, create an unattached label in one step, or pick arbitrary `#rrggbb` colors. | **Can create:** `POST /api/boards/:boardId/labels` (`name` 1–64 chars, any `#rrggbb` `color`) on active boards, even with zero cards; attach via `PUT /api/cards/:cardId/labels/:labelId`.<br>**Cannot:** set `id`, create labels on an archived board, or attach labels to an archived card. | None. |
| **`lists`** | **Can create:** title only (`BoardCanvas.tsx` `Composer`), or copy an active list (`POST /api/lists/:id/copy`, default `"<title> (Copy)"` name). Reorder via drag/`Alt+Arrow`.<br>**Cannot:** create archived, specify custom copy title in UI, or copy archived cards/comments/attachments. | **Can create:** `POST /api/boards/:boardId/lists` (`title`, appends at `max(position) + 1024`), `POST /api/lists/:id/copy` (same board, optional custom `title`; copies active cards, labels, assignees, checklists, `completed`, `coverColor`), `PATCH /api/lists/:id/move`, `PATCH /api/lists/:id` `{ archived: true }`.<br>**Cannot:** set `id`, raw float `position`, timestamps, or create inside an archived board. | None. |
| **`cards` & `card_members`** | **Can create:** title only (`BoardCanvas.tsx` `Composer`), then open `CardDialog` to add description, dates (`Dates.tsx`), `completed`, `coverColor` (10 preset swatches) or image `coverAttachmentId`, and multi-member assignees (`Picker.tsx`); or copy card (`Picker.tsx`, resets `completed: false`).<br>**Cannot:** create card with description/metadata in one step, pick arbitrary cover hex, or copy comments/attachments/cover image. | **Can create:** `POST /api/lists/:listId/cards` (`title`, optional `description`, appends at `max + 1024`), then `PATCH /api/cards/:id` (`startDate`, `dueDate`, `completed`, `coverColor`, `coverAttachmentId`, legacy `assigneeId`) and `PUT /api/cards/:cardId/members/:userId` (current board members only); or `POST /api/cards/:id/copy` (same board, resets `completed: false`). Archive via separate `PATCH` `{ archived: true }`.<br>**Cannot:** set `id`, raw `position`, timestamps, assign non-members, create inside an archived list, or patch fields in the same call as `{ archived: true }` (`archived: true` ignores sibling fields). | None. |
| **`checklists` & `checklist_items`** | **Can create:** named group via `Picker.tsx` (`AddChecklistForm`), then items one by one via `Sections.tsx` (always created unchecked; requires a second click to check).<br>**Cannot:** create ungrouped items (`checklistId: null`) unless a legacy ungrouped section already exists, create pre-checked items, or reorder groups/items. | **Can create:** `POST /api/cards/:id/checklists` (`title`, append-only integer `position`), `POST /api/cards/:id/checklist` (`title`, optional `checklistId` including `null`, always starts `completed: false`), then `PATCH /api/checklist/:id` `{ completed: true }`.<br>**Cannot:** set `id`, custom `position`, initial `completed: true` in one call, or reorder after creation. | None. |
| **`comments`** | **Can create:** plain-text comment body (1–5,000 chars) on an active card (`Sections.tsx`).<br>**Cannot:** attribute to another user, set timestamps, or comment on archived cards. | **Can create:** `POST /api/cards/:id/comments` (`body` 1–5,000 chars, active card only).<br>**Cannot:** set `id`, `userId` (always caller), `createdAt` (always server `now`), or historical `updatedAt` (`PATCH /api/comments/:id` sets `updatedAt = now`). | None. |
| **`attachments`** | **Can create:** one file per upload via `Picker.tsx` file input or drag-and-drop onto `CardDialog.tsx` (`<= 10 MiB`).<br>**Cannot:** upload multiple files at once, upload to archived cards, attach external URLs, or set uploader/timestamp. | **Can create:** `POST /api/cards/:id/attachments` (`multipart/form-data`, single `file <= 10 MiB`, active card only; writes R2 first, then D1).<br>**Cannot:** create metadata-only rows without bytes, set `id`/`userId`/`createdAt`, upload `> 10 MiB`, or attach to archived cards. | None. |

---

## 2. Round-Trip Analysis Against the Current Export Format

### 2.1 Exact Verified Export Format (`GET /api/boards/:id/export`)

Implemented in `apps/api/src/routes/boards.ts` → `boardExport()` and `boardCards()` in `apps/api/src/db/details.ts` (tested in `tests/card-features.test.ts` and downloaded by `downloadBoardJson()` in `apps/web/src/App.tsx`):

- Accessible to any current board `owner` or `member` for **both active and archived boards** (`404` for non-members/missing boards); unpaginated.
- **JSON v1** returns the board directly with numeric `formatVersion: 1` and no `exportedAt`. Older downloads have no version marker. No `BoardExportSchema` exists in `packages/shared/src/index.ts` (`apps/web/src/App.tsx` currently types the fetch loosely as `BoardDetail`).
- **Export boundaries:**
  1. **Attachment file bytes:** The export includes the stored R2 `objectKey` and relative `url` (`/api/attachments/<id>/download`). Fetching that URL requires live auth to the original Tact instance **and** active (unarchived) board, list, and card ([docs/attachment-lifecycle.md](attachment-lifecycle.md#14-serving-authorization--url-expiry)).
  2. **Attachment uploader `email`:** `attachments[]` exports `userId` (UUID) without joining `users`. If the uploader is no longer in `members[]` (and did not comment on a card), their email cannot be recovered from the export JSON.
  3. **Preserved timestamps:** `boards.createdAt`, `boards.updatedAt`, `board_members.createdAt`, `cards.createdAt` (used by `POST /api/lists/:id/sort` `{ by: "newest" | "oldest" }`), and `cards.archivedAt` (used to order `GET /api/boards/:id/archived`) are included in the export.
  4. **Other members' `starred` flags:** Only the exporting user's `board_members.starred` boolean is exported.

A future importer should validate the version and references before writing. Handle unversioned files separately because older exports can lack fields. Map users to confirmed accounts, remap IDs and links (including checklist groups, card members, labels and covers), preserve positions and timestamps, then apply independent archive states last. Re-upload separately saved files and regenerate download URLs. Report missing files and unresolved authors explicitly. JSON alone cannot restore file bytes, private account data or other members’ stars. Existing API writes also replace IDs, historical timestamps and authorship.

### 2.2 Field-by-Field Round-Trip Matrix

Columns below evaluate **replaying an export JSON through Tact's current REST API** (the only supported write surface today) versus **what a dedicated server-side importer writing D1 directly could preserve**.

| Export Path & Field | Source in `details.ts` | Replayable via Current API? | Loss / Remapping on API Replay |
| --- | --- | --- | --- |
| **Board** | `boardExport()` | | |
| `id` | `boards.id` | **No** | Replaced with fresh UUID v4 (`POST /api/boards`). |
| `title` | `boards.title` | **Yes** | Preserved verbatim (1–200 trimmed chars). |
| `description` | `boards.description` | **Yes** | Preserved verbatim (≤20,000 chars). |
| `role` | Caller's `board_members.role` | **Partial** | Ignored on create; importing caller always starts as `'owner'` (can be demoted only after another owner is added). |
| `starred` | Caller's `board_members.starred` | **Yes** (caller only) | Replayable via `PATCH /api/boards/:id/star` while board is active. Other members' star states are absent from the export. |
| `archivedAt` | `boards.archivedAt` (`string \| null`) | **No** (timestamp lost) | Archiving via `PATCH /api/boards/:id` `{ archived: true }` writes server `now` instead of original timestamp. |
| `archived` | `board.archivedAt !== null` | **Yes** (must run last) | Replayable via `PATCH /api/boards/:id` `{ archived: true }` **only after** all members, labels, lists, cards, and children are created. |
| **Members (`members[]`)** | `boardExport()` | | |
| `id` | `users.id` | **No** | Remapped by `email` via `getOrCreateUser()` (`POST /api/boards/:boardId/members`). Same user on same DB keeps UUID; on a fresh DB gets a new UUID. |
| `email` | `users.email` | **Yes** (with caveat) | Replayable via `POST /api/boards/:boardId/members` (except caller, who is already added as `'owner'`). Does **not** grant Cloudflare Access login permission. |
| `role` | `board_members.role` | **Yes** | Replayable via `POST /api/boards/:boardId/members` (`{ email, role }`). If importing user was only `'member'` in export, must add exported `'owner'`s first before demoting self. |
| **Labels (`availableLabels[]`)** | `boardExport()` | | |
| `id` | `labels.id` | **No** | Replaced with fresh UUID v4; importer must maintain an `oldLabelId -> newLabelId` map for `card_labels`. |
| `boardId` | `labels.boardId` | **Remapped** | Bound to new `boardId` via URL path `POST /api/boards/:boardId/labels`. |
| `name`, `color` | `labels.name`, `labels.color` | **Yes** | Preserved verbatim (including unused labels). |
| **Lists (`lists[]`)** | `boardExport()` (`SELECT * FROM lists`) | | |
| `id`, `boardId` | `lists.id`, `lists.boardId` | **No / Remapped** | Fresh UUID v4; importer maintains `oldListId -> newListId`. |
| `title` | `lists.title` | **Yes** | Preserved verbatim. |
| `position` | `lists.position` (float64) | **Relative order only** | API appends at `max + 1024`; exact float values are remapped to `1024, 2048, ...` when created in exported `(position ASC, id ASC)` order. |
| `createdAt`, `updatedAt`, `archivedAt` | `lists.*` | **No** | Overwritten with server `now` (or `null` for `archivedAt` if active). |
| `archived` | `list.archivedAt !== null` | **Yes** (after children) | Replayable via `PATCH /api/lists/:id` `{ archived: true }` **after** creating all cards (active and archived) inside the list. Preserves independent state (active card inside archived list!). |
| **Cards (`lists[].cards[]`)** | `boardCards(db, boardId, 'all')` + `toCard()` | | |
| `id`, `listId` | `cards.id`, `cards.listId` | **No / Remapped** | Fresh UUID v4; bound to remapped `listId`. |
| `title`, `description` | `cards.title`, `cards.description` | **Yes** | Preserved verbatim via `POST /api/lists/:listId/cards`. |
| `completed`, `startDate`, `dueDate`, `coverColor` | `cards.*` | **Yes** | Preserved verbatim via follow-up `PATCH /api/cards/:id`. |
| `position` | `cards.position` (float64) | **Relative order only** | Remapped to `1024, 2048, ...` when created in exported `(position ASC, id ASC)` order. |
| `assigneeId`, `assigneeIds` | `cards.assigneeId`, `card_members` | **Yes** (members only) | Remapped via `oldUserId -> newUserId` and replayed with `PUT /api/cards/:cardId/members/:userId` (auto-syncs legacy `assigneeId`). Fails with `400` if user is not in `board_members`. |
| `coverAttachmentId` | `cards.coverAttachmentId` | **Only if image bytes re-uploaded** | Remapped to new attachment UUID and set via `PATCH /api/cards/:id` **only after** uploading verified image bytes. Lost (`null`) on metadata-only replay. |
| `createdAt`, `updatedAt`, `archivedAt` | `cards.*` | **No** | Overwritten with server `now` (and bumped on each subsequent patch). |
| `archived` | `card.archivedAt !== null` | **Yes** (after card children) | Replayable via final `PATCH /api/cards/:id` `{ archived: true }` after labels, assignees, checklists, comments, and attachments are populated. |
| `badges` (`labels`, `assigneeEmail`, `assignees`, `total`, `done`, `comments`, `attachments`) | Computed in `boardCards()` | **Derived / read-only** | `badges.labels[].id` is the **only** place in the export JSON that records which labels are attached to a card (cards have no top-level `labelIds` array!). Importer must read `card.badges.labels` and call `PUT /api/cards/:cardId/labels/:newLabelId`. All count fields and `assignees` mirror other exported structures. |
| **Checklist groups (`checklists[]`)** | `boardExport()` | | |
| `id`, `cardId` | `checklists.id`, `checklists.cardId` | **No / Remapped** | Fresh UUID v4; importer maintains `oldChecklistId -> newChecklistId`. |
| `title` | `checklists.title` | **Yes** | Preserved verbatim via `POST /api/cards/:id/checklists`. |
| `position` | `checklists.position` (int) | **Relative order only** | Re-numbered `1, 2, ...` when created in exported `(position ASC, id ASC)` order. |
| **Checklist items (`checklist[]`)** | `boardExport()` | | |
| `id`, `cardId`, `checklistId` | `checklist_items.*` | **No / Remapped** | Fresh UUID v4; `checklistId` remapped (`null` preserved for legacy ungrouped items). |
| `title` | `checklist_items.title` | **Yes** | Preserved verbatim via `POST /api/cards/:id/checklist`. |
| `completed` | `checklist_items.completed` | **Yes** (2nd call) | Must issue `PATCH /api/checklist/:id` `{ completed: true }` for checked items. |
| `position` | `checklist_items.position` (int) | **Relative order only** | Re-numbered `1, 2, ...` per card when created in exported `(position ASC, id ASC)` order. |
| **Comments (`comments[]`)** | `boardExport()` | | |
| `id`, `cardId` | `comments.id`, `comments.cardId` | **No / Remapped** | Fresh UUID v4. |
| `userId`, `email` | `comments.userId`, `users.email` | **No (lost on API replay)** | `POST /api/cards/:id/comments` **always** attributes the comment to the authenticated caller. Original author (including former board members) cannot be preserved via the API. |
| `body` | `comments.body` | **Yes** | Preserved verbatim (1–5,000 trimmed chars). |
| `createdAt`, `updatedAt` | `comments.createdAt`, `comments.updatedAt` | **No (lost on API replay)** | Server writes `createdAt = now`, `updatedAt = null`. Note: `boardExport()` orders comments **`createdAt DESC`**, so an API replayer must iterate **in reverse** to preserve relative order (and even then, same-millisecond inserts sort by random `id DESC`). |
| **Attachments (`attachments[]`)** | `boardExport()` + `publicAttachment()` | | |
| `id`, `cardId` | `attachments.id`, `attachments.cardId` | **No / Remapped** | Fresh UUID v4 on upload (generates new R2 key `cards/<newCardId>/<newId>`). |
| `userId` | `attachments.userId` | **No (lost)** | Always attributed to uploading caller; uploader `email` is not even exported. |
| `filename`, `contentType`, `size` | `attachments.*` | **Only if bytes fetched & uploaded** | Re-derived by `POST /api/cards/:id/attachments` (`safeName()`, `attachmentType()`, `file.size`). Completely **lost** if only the JSON file is available. |
| `createdAt` | `attachments.createdAt` | **No** | Overwritten with server `now` on upload. |
| `url` | `/api/attachments/${id}/download` | **Not consumable by API** | Relative path on the source Tact instance; returns `404` if board/list/card is archived, deleted, or caller lost access. |

### 2.3 API-Replay Sequencing & Existing Worker Limits

Any **client-side API replay** must run in strict bottom-up archive order because Tact's visibility guards (`apps/api/src/db/access.ts`) reject writes under archived parents with `404`:
1. `POST /api/boards` → `PATCH /api/boards/:id/star` (if caller starred) → `POST /api/boards/:boardId/members` (all other exported members) → `POST /api/boards/:boardId/labels` (all `availableLabels`).
2. Create `lists` in exported `(position, id)` order (`POST /api/boards/:boardId/lists`).
3. Create `cards` per list in exported `(position, id)` order (`POST /api/lists/:listId/cards`), then `PATCH /api/cards/:id` (dates, `completed`, `coverColor`), `PUT /labels/:id`, `PUT /members/:userId`, `POST /checklists`, `POST /checklist` (+ `PATCH` checked items), `POST /comments` (reversed to oldest-first), and `POST /attachments` (+ `PATCH` `coverAttachmentId` if cover image was re-uploaded).
4. Archive in bottom-up order: archived cards (`PATCH /api/cards/:id` `{ archived: true }`) → archived lists (`PATCH /api/lists/:id` `{ archived: true }`) → archived board (`PATCH /api/boards/:id` `{ archived: true }`). *(If the importing user was originally a `member`, demote self only after adding an exported `owner` and before archiving the board.)*
5. **Non-atomic:** Failures mid-replay leave a partially populated board with no rollback (and boards cannot be hard-deleted via the API).

Any **future server-side `POST /api/boards/import` Worker route** faces two concrete code constraints verified in the repo:
- **`readJson()` caps (`apps/api/src/lib/http.ts`):** Rejects bodies over **`128 KiB`** (`413`) and rejects any JSON array with **`> 100` elements** (`400`, `hasOversizedArray()`). Real board exports routinely exceed both, so an import route cannot use `readJson()` unmodified.
- **Cloudflare D1 100 bound-parameter limit (`apps/api/src/lib/chunk.ts`, `tests/api.test.ts`):** Bulk inserts must be chunked per statement (existing copy routes chunk at 7 cards, 45 labels/members, 24 checklists, 16 checklist items) and kept within Worker CPU/subrequest budgets.

### 2.4 What a Minimal Faithful Re-Import Must Decide

1. **ID strategy (new UUIDs vs. preserved IDs):**
   - *Fresh UUIDs (recommended for normal import):* Safe to import alongside an existing copy of the board with zero primary-key or `attachments.object_key` collisions.
   - *Preserved IDs:* Only safe when restoring into a clean/non-overlapping D1 database; breaks if the original board still exists in the same DB.
2. **Member & former-author mapping:**
   - Whether to auto-invite all `members[]` emails (creating `users` rows via `getOrCreateUser()`) or import single-owner (current user only) and drop/remap assignees.
   - How to handle `comments[]` authored by users not in `members[]` (former members): resolve/auto-create `users` row by `comment.email` without adding them to `board_members` (requires server-side D1 insert), or rewrite authorship to the importer with a text attribution prefix.
3. **Duplicate / idempotency handling:**
   - Always create a new board (simplest, zero destructive merge risk; optionally suffix title on collision), or reject duplicate imports via a client-supplied idempotency key / content hash. Merging into an existing board is substantially more complex (conflict resolution, fractional positions, deletions).
4. **Timestamps & comment order:**
   - Accept reset-to-`now` timestamps (API replay) vs. preserve `createdAt`/`updatedAt`/`archivedAt` directly in D1 (server-side importer or SQL script).
5. **Attachments:**
   - Metadata-free skip with an explicit report of omitted attachments (when importing a standalone JSON), or define a companion bundle (e.g., ZIP containing `board.json` + binary files) or authenticated live-fetch mode.

---

## 3. Migration-from-Trello Analysis

### 3.1 What Exists Today

- **Implemented code:** **None.**
- **Schema readiness:** Migration `0005_trello_parity.sql` (`apps/api/migrations/0005_trello_parity.sql`) intentionally added Trello-parity columns/tables (`boards.description`, `board_members.starred`, `cards.start_date`, `cards.cover_color`, `cards.cover_attachment_id`, `card_members`, `checklists`, `comments.updated_at`), so Tact's core data model already supports the main Kanban primitives.
- **Documented intent:** Only a short note in `README.md` (`## Future implementation notes` → **Trello import**): idempotent one-time importer into a new Tact board, mapping lists/cards/labels/positions, queueing attachments within R2 size limits, reporting skipped files, and managing Cloudflare Access permissions separately.

### 3.2 Concrete Field Mapping (Trello Board JSON Export → Tact Schema)

Grounded in Tact's exact D1 schema (`apps/api/src/db/schema.ts`) and Zod validation limits (`packages/shared/src/index.ts`, `packages/shared/src/constants.ts`):

| Trello Board JSON Field | Tact Destination | Required Transformation & Validation Constraints |
| --- | --- | --- |
| `name`, `desc`, `closed`, `starred` | `boards.title`, `boards.description`, `boards.archived_at`, `board_members.starred` | Trim `title` (1–200 chars; fallback if empty; truncate if `> 200`); truncate `description` to `20,000` chars; `closed: true` → `archived_at` timestamp (Trello exports boolean `closed`, not an archive timestamp). |
| `lists[]` (`id`, `name`, `pos`, `closed`) | `lists` (`id`, `title`, `position`, `archived_at`) | Sort by `(pos ASC, id ASC)` and reassign spaced float64 positions `(i + 1) * 1024` (`POSITION_STEP`); trim/truncate `title` to 200 chars; `closed: true` → `archived_at`. |
| `labels[]` (`id`, `name`, `color`) | `labels` (`id`, `board_id`, `name`, `color`) | **Two mandatory transforms:** (1) Trello allows unnamed color-only labels (`name: ""`), whereas Tact `LabelInputSchema` requires trimmed `name` length `1–64` — converter must synthesize a fallback name (e.g., color name) and truncate `> 64`. (2) Trello stores named colors (`"green"`, `"sky_dark"`, `null`) rather than `#rrggbb` — converter must map Trello color names to hex (`HexColorSchema`) and pick a default hex for `color: null`. |
| `cards[]` (`id`, `idList`, `name`, `desc`, `pos`, `closed`, `dueComplete`, `idLabels`, `idMembers`) | `cards`, `card_labels`, `card_members` (+ dual-write `cards.assignee_id`) | Sort per list by `(pos ASC, id ASC)` and space by `1024`; trim/truncate `title` (200 chars) and `description` (20,000 chars); `dueComplete` → `cards.completed`; `closed: true` → `cards.archived_at`; link `idLabels` via remapped `labelId`; assign mapped board members into `card_members` and set legacy `cards.assignee_id` to first member (or `null`). |
| `cards[].start`, `cards[].due` | `cards.start_date`, `cards.due_date` | Trello exports ISO-8601 UTC datetimes (e.g. `"2026-03-15T14:00:00.000Z"`); Tact stores date-only `YYYY-MM-DD` (`z.iso.date()`). Converter must pick a target timezone (UTC vs. e.g. `Europe/Prague`) before slicing `YYYY-MM-DD`; **time-of-day is lost**. |
| `cards[].cover`, `cards[].idAttachmentCover` | `cards.cover_color`, `cards.cover_attachment_id` | Map Trello named cover color to `#rrggbb`, or link `idAttachmentCover` only if that attachment is an uploaded safe image (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`) imported into R2. Tact UI expects mutual exclusion (prefer image over color). |
| `checklists[]` (`id`, `idCard`, `name`, `pos`, `checkItems[]`) | `checklists` + `checklist_items` | Sort groups by `pos` → 1-based integer `checklists.position`; sort items by `pos` → 1-based integer `checklist_items.position` (note: Tact orders `checklist_items.position` across the whole `card_id`); map `state === "complete"` → `completed: true`; trim/truncate titles to 200 chars. |
| `actions[]` where `type === "commentCard"` (`data.card.id`, `data.text`, `date`, `idMemberCreator`) | `comments` | Trello stores comments in top-level `actions[]`, **not** inside `cards[]`. Filter `type === "commentCard"`, resolve card & author, trim/truncate `body` to `5,000` chars (or split long comments). **Truncation caveat:** Trello's standard JSON export caps `actions[]` at the **1,000 most recent actions across the entire board** (comments + moves + edits), so older comments may be missing unless fetched via Trello's API. |
| `cards[].attachments[]` (`url`, `fileName`, `mimeType`, `bytes`, `isUpload`) | `attachments` + R2 (`ATTACHMENTS`) or Markdown links | Only `isUpload: true` files `<= 10 MiB` (`MAX_ATTACHMENT_BYTES`) can be downloaded (requires Trello API key+token auth for private boards) and uploaded into R2. Non-upload URL/card links (`isUpload: false`) have **no** Tact attachment equivalent and must be appended to `cards.description` (within the 20,000-char cap) or logged as skipped. |
| `members[]` (`id`, `username`, `fullName`) | `users` + `board_members` | **Cannot be mapped automatically from Trello JSON alone:** Trello exports omit member emails, while Tact keys users strictly on lowercase `users.email` (matching Cloudflare Access JWTs in `apps/api/src/auth.ts`). Requires an explicit `trelloUsername/id -> email` map or collapsing all ownership/assignments/authorship to Jakub's email. |

### 3.3 Data Model Mismatches (No Direct Tact Counterpart)

| Trello Concept | Tact Reality (Verified in `schema.ts` & `apps/web/src/`) | Impact on Migration |
| --- | --- | --- |
| **Member identity (`username`, `fullName`, avatars) & 3-tier roles (`admin`/`normal`/`observer`)** | `users` has only `(id, email, created_at)`. `board_members.role` is `'owner' \| 'member'` (no read-only observer role). | Requires manual email mapping; `observer` cannot be preserved as read-only (must map to `member` or omit); any added email must separately be allowlisted in Cloudflare Access. |
| **URL / link attachments & card/board link mirrors** | `attachments` is strictly binary R2 files (`<= 10 MiB`, `apps/api/src/routes/attachments.ts`). | Must either append URLs to `cards.description` or skip and report. |
| **Attachments `> 10 MiB` or SVG covers** | `MAX_ATTACHMENT_BYTES = 10 MiB`; `SAFE_IMAGE_TYPES` excludes SVG (`attachments.ts`). | Files `> 10 MiB` must be skipped/reported; SVG uploads stay download-only and cannot be card covers. |
| **Comment Markdown & >5,000-char comments** | Comments render as plain text `<p>{comment.body}</p>` (`apps/web/src/card/Sections.tsx`); `CommentInputSchema` caps at 5,000 chars. | Markdown syntax displays literally; oversized comments must be truncated or split. |
| **Unnamed (color-only) labels** | `LabelInputSchema.name` requires `min(1)` (trimmed). | Must synthesize label names (e.g. `"Green"`). |
| **Time-of-day on `start` / `due` & `dueReminder`** | `start_date` and `due_date` are `YYYY-MM-DD` strings; no reminders or notification subsystem. | Time-of-day and reminder offsets are dropped. |
| **Checklist-item `due` date & `idMember` assignee** | `checklist_items` has only `(id, card_id, checklist_id, title, completed, position)`. | Must drop or inline into the item's `title` (within 200 chars). |
| **Activity / audit history (`actions[]` non-comment events)** | Tact has no `activity` / `events` table ([docs/data-export-backup.md](data-export-backup.md#13-entities-not-persisted-in-tact-verified-absent-or-external)). | Permanently omitted. |
| **Card cover `full` vs. `normal` size, `brightness`, Unsplash covers, board backgrounds** | Only `cover_color` (`#rrggbb`) or uploaded `cover_attachment_id`; board backdrop is global static `/backdrop.jpg`. | Dropped or downgraded to color/uploaded cover. |
| **Custom Fields, Power-Up `pluginData`, Stickers, Reactions, Votes, Watchers, Templates (`isTemplate`), `shortLink` URLs, Workspaces** | None of these tables or columns exist in D1 (`apps/api/src/db/schema.ts`). | Dropped (or optionally summarized in card description if Jakub wants Custom Fields preserved as text). |

---

## 4. Ranked Import Improvements (Cheapest-First)

No code, migration, or config changes are made in this task. Work is split into **green mechanical prerequisites** versus **product/policy decisions for Jakub**.

### 4.1 Green Mechanical Work (Cheapest-First)

| Rank | Improvement | Scope / Files | Why It Matters |
| --- | --- | --- | --- |
| **1** | **Sync stale export notes in existing docs** | `docs/api-reference.md` (add `GET /api/boards/:id/export` to Route Overview & §3), `docs/roles-and-permissions.md` (§2.2 still says client-side `GET /api/boards/:id`) | Keeps the API and permissions references accurate with the completed server export endpoint. Pure doc fix. |
| **2** | **Define a shared `BoardExportSchema` (with required `formatVersion` for v1) in `@tact/shared`** | `packages/shared/src/index.ts`, `apps/api/src/db/details.ts`, `apps/web/src/App.tsx`, `tests/card-features.test.ts` | Replaces the loose `api<BoardDetail>('/boards/' + id + '/export')` cast in `App.tsx` with a single Zod-validated export contract that any future importer or script can parse reliably. |
| **3** | **Close lossless-round-trip gaps in `boardExport()`** | `apps/api/src/db/details.ts`, `tests/card-features.test.ts` | Add `boards.createdAt`/`updatedAt`, `cards.createdAt`/`archivedAt`, and uploader `email` on `attachments[]` (joining `users`, matching `comments`), while continuing to exclude `objectKey` and file bytes. Prevents data that already exists in D1 from being dropped before an importer ever sees it. |
| **4** | **Pure-logic export/Trello validator & dry-run normalizer module (unit-tested, zero Worker changes)** *(after Jakub confirms target scope in §4.2 #1)* | Shared/local TS helper + `tests/*.test.ts` | Parses Tact export JSON (and/or Trello JSON), enforces Tact's exact Zod limits (`200` / `20,000` / `64` / `5,000` chars, `#rrggbb`, `YYYY-MM-DD`), checks member mappings, and produces a deterministic pre-flight report of truncations, unmapped users, and skipped attachments—without touching production D1/R2. |

### 4.2 Decisions for Jakub (Product & Policy)

| # | Decision Area | Why It Belongs to Jakub | Options |
| --- | --- | --- | --- |
| **1** | **Is import a product feature or a one-off script?** | Determines whether Tact adds new Worker attack surface, JSON size limits, and UI dialogs, or stays lean. | **(a) One-off local CLI script** (calls Tact REST API or emits D1 SQL + R2 uploads; zero Worker/UI surface).<br>**(b) In-app "Import JSON" UI + `POST /api/boards/import`** (requires bypassing `readJson()`'s `128 KiB` / 100-item caps with dedicated limits, D1 batch chunking, and error reporting). |
| **2** | **Which source formats matter?** | Avoids building unused parsers. | **(a) Tact Export JSON only** (backup/clone round-trip).<br>**(b) Trello Board JSON only** (one-time migration).<br>**(c) Both** (normalize Trello JSON into `BoardExportSchema`, then feed one importer). |
| **3** | **Fidelity bar: API-equivalent clone vs. forensic restore** | Drives whether import runs over existing REST endpoints or writes directly to D1. | **(a) API-equivalent:** fresh UUIDs, `now` timestamps, caller-attributed comments (works through existing API).<br>**(b) Faithful D1 import:** fresh UUIDs (or preserved on empty DB) with preserved `createdAt`/`updatedAt`/`archivedAt` and original comment authors. |
| **4** | **Member & former-author policy** | Affects sharing, Cloudflare Access alignment, and comment provenance. | **(a) Single-owner import:** assign only Jakub; prefix foreign comments with `[Author · Date]`.<br>**(b) Full member import:** auto-provision `users` by email, invite `members[]`, and (if D1-direct) keep former-member comment authorship without granting board access. *(Note: Access allowlist remains manual.)* |
| **5** | **Duplicate / re-import handling** | Defines behavior if the same JSON is imported twice. | **(a) Always create a new board** (simplest, no destructive merge).<br>**(b) Idempotency key / duplicate guard** to prevent accidental double-imports during retries. |
| **6** | **Attachment import & Trello mismatch policy** | Determines whether R2 transfer or Trello credentials are in scope. | **(a) Metadata report only (skip files)** when importing standalone JSON.<br>**(b) Companion ZIP/folder bundle** for Tact round-trip and/or **Trello API download** (skipping `> 10 MiB`, folding URL attachments into `cards.description`, choosing UTC vs. `Europe/Prague` for Trello date truncation). |
