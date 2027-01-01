# Tact Data Model Reference

This reference documents Tact's persisted schema, relations, storage conventions, and invariants as implemented in the repository. Every claim traces to SQL migrations under `apps/api/migrations/`, the Drizzle schema in `apps/api/src/db/schema.ts`, and the Worker/shared code that reads and writes the database.

---

## 1. Storage Architecture & Scope

- **Relational store:** Cloudflare D1 (SQLite), accessed through Drizzle ORM (`apps/api/src/db/client.ts`, `apps/api/src/db/schema.ts`) and raw D1 prepared statements where SQLite features like `UPDATE ... FROM json_each(...)` or multi-statement atomic batches are needed.
- **Schema migrations:** Ordered SQL files in `apps/api/migrations/` (`0001_users.sql` through `0008_owner_login.sql`), configured in `wrangler.jsonc` (`migrations_dir`) and `apps/api/drizzle.config.ts`. Foreign key enforcement (`PRAGMA foreign_keys = ON`) is assumed by cascading deletes and tested in `tests/api.test.ts` and `tests/card-features.test.ts`. See [docs/deployment.md](deployment.md) for deployment and migration operational details.
- **Blob store:** Cloudflare R2 (`ATTACHMENTS` binding in `apps/api/src/env.ts` and `wrangler.jsonc`) holds attachment file bytes under key `cards/<card_id>/<attachment_id>`, coordinated with D1 via the `pending_file_deletes` outbox table (`apps/api/src/routes/attachments.ts`).
- **Project / workspace model:** Tact has **no** `projects`, `workspaces`, or `organizations` table. `boards` is the top-level container, forming a three-level hierarchy (`boards` → `lists` → `cards`) with board-scoped membership (`board_members`) and labels (`labels`), plus card-scoped child records.
- **Agents / quota tables:** Tact has **no** D1 tables for agents, runners, tasks, or quotas. The `/agents` UI (`apps/web/src/Agents.tsx`) and `/api/agents/*` endpoints (`apps/api/src/routes/agents.ts`) act as a stateless authenticated proxy to an external Helicon hub (`https://helicon.jakubrasken.com`), validated and stripped through `OverviewSchema` (`packages/shared/src/agents.ts`) using `HELICON_TOKEN` and `HELICON_OWNER_EMAIL` Worker bindings.

### Entity Relationship Overview

```mermaid
erDiagram
    users ||--o{ board_members : "member of"
    boards ||--o{ board_members : "has"
    boards ||--o{ lists : "contains"
    boards ||--o{ labels : "defines"
    lists ||--o{ cards : "contains"
    users |o--o{ cards : "legacy assignee_id"
    attachments |o--o{ cards : "cover_attachment_id"
    cards ||--o{ card_members : "assigned"
    users ||--o{ card_members : "assigned to"
    cards ||--o{ card_labels : "tagged"
    labels ||--o{ card_labels : "applied to"
    cards ||--o{ checklists : "has groups"
    cards ||--o{ checklist_items : "has items"
    checklists |o--o{ checklist_items : "groups"
    cards ||--o{ comments : "has"
    users ||--o{ comments : "authored"
    cards ||--o{ attachments : "has"
    users ||--o{ attachments : "uploaded"
```

*(Standalone tables without foreign keys: `pending_file_deletes` outbox populated by `queue_attachment_cleanup` and upload-rollback handling in `apps/api/src/routes/attachments.ts`; `owner_sessions` and `login_limits` added in `0008_owner_login.sql` for single-owner login sessions and rate limiting in `apps/api/src/session.ts`.)*

---

## 2. Tables & Migrations Summary

All **15 tables** in D1:

| Table | Introduced / Altered | Primary Key | Purpose |
| --- | --- | --- | --- |
| `users` | `0001` | `id` | Authenticated or invited email accounts |
| `boards` | `0002`, `0005` | `id` | Top-level Kanban boards (soft-archivable) |
| `board_members` | `0002`, `0004`, `0005` | `(board_id, user_id)` | Board membership, role (`owner`/`member`), per-user star flag |
| `lists` | `0002`, `0007` | `id` | Ordered columns within a board (soft-archivable) |
| `cards` | `0002`, `0003`, `0005`, `0007` | `id` | Ordered tasks within a list (soft-archivable) |
| `card_members` | `0005` | `(card_id, user_id)` | Multi-member card assignments |
| `labels` | `0003` | `id` | Board-scoped colored tags |
| `card_labels` | `0003` | `(card_id, label_id)` | Many-to-many card-to-label links |
| `checklists` | `0005` | `id` | Named checklist groups on a card |
| `checklist_items` | `0003`, `0005`, `0006` | `id` | Individual checkable items (grouped or legacy ungrouped) |
| `comments` | `0003`, `0005`, `0007` | `id` | Card discussion entries |
| `attachments` | `0003` | `id` | Metadata for card files stored in R2 |
| `pending_file_deletes` | `0003` | `object_key` | Transactional outbox of R2 keys awaiting deletion |
| `owner_sessions` | `0008` | `digest` | Active single-owner login sessions with expiry |
| `login_limits` | `0008` | `bucket` | 15-minute login attempt rate-limit counters |

### Migration Sequence

1. `apps/api/migrations/0001_users.sql` — `users` table + `users_email_unique`.
2. `apps/api/migrations/0002_board_collab.sql` — `boards`, `board_members` (with partial unique index `board_members_single_owner_idx`), `lists`, `cards`.
3. `apps/api/migrations/0003_card_details.sql` — Adds `due_date`, `completed`, `assignee_id` to `cards`; creates `labels`, `card_labels`, `checklist_items`, `comments`, `attachments`, `pending_file_deletes`; adds triggers `queue_attachment_cleanup` and `clear_assignments`.
4. `apps/api/migrations/0004_sharing.sql` — Drops `board_members_single_owner_idx` (enabling multiple owners per board), adds `board_members_role_idx`, and adds last-owner guard triggers `keep_owner_on_leave` and `keep_owner_on_role_change`.
5. `apps/api/migrations/0005_trello_parity.sql` — Adds `boards.description`, `board_members.starred`, `cards.start_date`, `cards.cover_color`, `cards.cover_attachment_id`, `comments.updated_at`; creates `card_members` (backfilled from `cards.assignee_id`) and trigger `clear_card_members`; creates `checklists` and adds nullable `checklist_items.checklist_id`.
6. `apps/api/migrations/0006_checklist_completed.sql` — Adds covering index `checklist_completed_idx(card_id, completed)` on `checklist_items`.
7. `apps/api/migrations/0007_read_order.sql` — Recreates `lists_board_id_idx(board_id, archived_at, position, id)`, `cards_list_id_idx(list_id, archived_at, position, id)`, and `comments_card_idx(card_id, created_at, id)` with trailing `id` tie-breakers for deterministic paginated reads.
8. `apps/api/migrations/0008_owner_login.sql` — Creates `owner_sessions` and `login_limits` for single-owner app login.

---

## 3. Table-by-Table Reference

Notation used below:
- **[DB]** — Enforced by SQLite constraints, unique indexes, foreign keys, or triggers.
- **[App: `<path>`]** — Enforced only in application code (SQLite itself permits violating rows).

### 3.1 `users`

**Purpose:** Canonical account record per email address. Rows are auto-provisioned on first authenticated request (`getOrCreateUser`) or when a board owner invites an email that has not signed in yet (`POST /api/boards/:boardId/members`).

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 from `crypto.randomUUID()` |
| `email` | `TEXT NOT NULL` (unique index) | `email` | Normalized lowercase email |
| `created_at` | `TEXT NOT NULL` | `createdAt` | ISO-8601 UTC timestamp |

- **Indexes:** `users_email_unique` (`UNIQUE` on `email`, `0001_users.sql`).
- **Referenced by:** `board_members.user_id` (`CASCADE`), `cards.assignee_id` (`SET NULL`), `card_members.user_id` (`CASCADE`), `comments.user_id` (`NO ACTION`), `attachments.user_id` (`NO ACTION`).
- **Readers / Writers:** `apps/api/src/db/users.ts` (`getOrCreateUser`), `apps/api/src/db/details.ts`, `apps/api/src/routes/members.ts`, `apps/api/src/index.ts` (`/api/me`).
- **Invariants:**
  - **[DB]** `email` is unique (case-sensitive binary collation in SQLite).
  - **[App: `apps/api/src/auth.ts`, `packages/shared/src/index.ts`]** Emails are trimmed, lowercased, and validated against `UserSchema.shape.email` (or `AddMemberSchema`, max 254 chars) before calling `getOrCreateUser`. SQLite itself does not prevent mixed-case duplicate emails if called directly.
  - **[App: `apps/api/src/db/users.ts`]** Concurrent first-time logins for the same email are race-safe via `INSERT ... ON CONFLICT DO NOTHING RETURNING` followed by fallback `SELECT`.
  - **[App: API surface]** No user deletion endpoint exists. Even at the DB level, `comments.user_id` and `attachments.user_id` default to `ON DELETE NO ACTION`, which blocks deleting any user who has comments or attachments.

---

### 3.2 `boards`

**Purpose:** Top-level container for lists, cards, labels, and collaborators.

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 |
| `title` | `TEXT NOT NULL` | `title` | 1–200 trimmed chars |
| `description` | `TEXT NOT NULL DEFAULT ''` | `description` | Up to 20,000 chars (`0005_trello_parity.sql`) |
| `created_at` | `TEXT NOT NULL` | `createdAt` | ISO-8601 UTC; used only for list ordering in `GET /api/boards` |
| `updated_at` | `TEXT NOT NULL` | `updatedAt` | ISO-8601 UTC; written on mutations, never read or returned |
| `archived_at` | `TEXT` (nullable) | `archivedAt` | `NULL` = active; ISO-8601 UTC = archived |

- **Indexes:** `boards_archived_at_idx` on `(archived_at)` (`0002_board_collab.sql`).
- **Referenced by:** `board_members.board_id` (`CASCADE`), `lists.board_id` (`CASCADE`), `labels.board_id` (`CASCADE`).
- **Readers / Writers:** `apps/api/src/db/access.ts`, `apps/api/src/routes/boards.ts`, `apps/api/src/routes/members.ts`, `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts`, `apps/api/src/routes/attachments.ts`, `apps/api/src/routes/search.ts`.
- **Invariants:**
  - **[App: `apps/api/src/routes/boards.ts`]** Every new board is created atomically (`db.batch`) with an `owner` row in `board_members`. SQLite itself allows inserting a `boards` row with zero members.
  - **[App: `apps/api/src/routes/boards.ts`]** Only a current `owner` can edit `title`/`description`, archive, or restore a board. Ownership and archive state are re-checked inside the `UPDATE ... WHERE` clause via `writableBoard()`.
  - **[App: `packages/shared/src/index.ts`]** `title` is trimmed, 1–200 chars; `description` is at most 20,000 chars. No DB `CHECK` constraint enforces lengths.
  - **[App: API surface]** Boards cannot be permanently deleted via the API — only archived (`PATCH /api/boards/:id` with `{ archived: true }`) and restored (`POST /api/boards/:id/restore`).

---

### 3.3 `board_members`

**Purpose:** Associates users with boards, stores authorization role (`owner` or `member`), and stores each user's per-board star preference.

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `board_id` | `TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE` | `boardId` | Composite PK part 1 |
| `user_id` | `TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE` | `userId` | Composite PK part 2 |
| `role` | `TEXT NOT NULL` | `role` | `'owner'` or `'member'` (TS enum only; no SQL `CHECK`) |
| `starred` | `INTEGER NOT NULL DEFAULT 0` | `starred` | SQLite boolean (`0`/`1`, `0005_trello_parity.sql`) |
| `created_at` | `TEXT NOT NULL` | `createdAt` | ISO-8601 UTC; written on insert, never read |

- **Primary Key:** `(board_id, user_id)` (`0002_board_collab.sql`).
- **Indexes:**
  - `board_members_user_id_idx` on `(user_id)` (`0002_board_collab.sql`).
  - `board_members_role_idx` on `(board_id, role)` (`0004_sharing.sql`, replacing the dropped `board_members_single_owner_idx`).
- **Triggers:**
  - `keep_owner_on_leave` (`BEFORE DELETE`, `0004_sharing.sql`): executes `RAISE(IGNORE)` if `OLD.role = 'owner'`, the parent board still exists in `boards`, and no other `owner` exists on `OLD.board_id`. Allowing deletion when the board no longer exists keeps cascading `DELETE FROM boards` working.
  - `keep_owner_on_role_change` (`BEFORE UPDATE OF role`, `0004_sharing.sql`): executes `RAISE(IGNORE)` if `OLD.role = 'owner'`, `NEW.role <> 'owner'`, and no other `owner` exists on `OLD.board_id`.
  - `clear_assignments` (`AFTER DELETE`, `0003_card_details.sql`): clears `cards.assignee_id = NULL` for all cards (active and archived) in lists belonging to `OLD.board_id` where `assignee_id = OLD.user_id`.
  - `clear_card_members` (`AFTER DELETE`, `0005_trello_parity.sql`): deletes all `card_members` rows for `OLD.user_id` on cards (active and archived) in lists belonging to `OLD.board_id`.
- **Readers / Writers:** `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts`, `apps/api/src/routes/boards.ts`, `apps/api/src/routes/members.ts`, `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts`, `apps/api/src/routes/attachments.ts`, `apps/api/src/routes/search.ts`.
- **Invariants:**
  - **[DB]** At most one membership row per `(board_id, user_id)` (composite PK).
  - **[DB]** An existing board with at least one owner can never lose its last owner via `DELETE` or role `UPDATE` (`keep_owner_on_leave`, `keep_owner_on_role_change`). Multiple co-owners are allowed since `0004_sharing.sql`.
  - **[DB]** Removing a board member automatically clears their `cards.assignee_id` and `card_members` assignments across active and archived cards on that board, while preserving their `comments` and `attachments` authorship.
  - **[App: `packages/shared/src/index.ts`, `apps/api/src/routes/members.ts`]** `role` is restricted to `'owner' | 'member'` via `RoleSchema`; no DB `CHECK` constraint exists.
  - **[App: `apps/api/src/routes/members.ts`]** Only an active board's `owner` can add members, change roles, or remove other members (re-checked inside write queries via `isOwner()`). Any member (including a non-last owner) may remove themselves (`DELETE /api/boards/:boardId/members/:userId`). When a trigger silently ignores a write (`RAISE(IGNORE)`), `RETURNING` yields 0 rows and the route returns `409 CONFLICT`.
  - **[App: `apps/api/src/routes/boards.ts`]** Any member on an active board can toggle their own `starred` flag (`PATCH /api/boards/:id/star`). `GET /api/boards` sorts active/archived boards by `starred DESC, boards.created_at ASC`.

---

### 3.4 `lists`

**Purpose:** Ordered Kanban columns belonging to a board.

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 |
| `board_id` | `TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE` | `boardId` | Parent board |
| `title` | `TEXT NOT NULL` | `title` | 1–200 trimmed chars |
| `position` | `REAL NOT NULL` | `position` | IEEE-754 float64 fractional order key |
| `created_at` | `TEXT NOT NULL` | `createdAt` | ISO-8601 UTC; written on insert, never read |
| `updated_at` | `TEXT NOT NULL` | `updatedAt` | ISO-8601 UTC; written on mutations, never read |
| `archived_at` | `TEXT` (nullable) | `archivedAt` | `NULL` = active; ISO-8601 UTC = archived |

- **Indexes:** `lists_board_id_idx` on `(board_id, archived_at, position, id)` (`0002_board_collab.sql`, recreated with `id` in `0007_read_order.sql`).
- **Referenced by:** `cards.list_id` (`CASCADE`).
- **Readers / Writers:** `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts`, `apps/api/src/routes/boards.ts`, `apps/api/src/routes/lists.ts`, `apps/api/src/routes/cards.ts`, `apps/api/src/routes/attachments.ts`, `apps/api/src/routes/search.ts`, `apps/api/src/lib/order.ts`.
- **Invariants:**
  - **[DB]** Every list belongs to an existing board (`FK` with `ON DELETE CASCADE`).
  - **[App: `apps/api/src/routes/lists.ts`, `apps/api/src/lib/order.ts`]** Active list positions within a board are maintained as distinct strictly-increasing floats (step `1024`, midpoint insertion, localized rebalance, collision bump on restore). No DB `UNIQUE` constraint enforces position uniqueness.
  - **[App: `apps/api/src/routes/lists.ts`]** Any board member (not just owners) can create, rename, move, copy, sort, archive, and restore lists on an active board. Lists cannot be moved to another board or permanently deleted via the API.

---

### 3.5 `cards`

**Purpose:** Ordered task items belonging to a list.

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 |
| `list_id` | `TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE` | `listId` | Parent list |
| `title` | `TEXT NOT NULL` | `title` | 1–200 trimmed chars |
| `description` | `TEXT NOT NULL` | `description` | Markdown text, up to 20,000 chars (`''` default on create) |
| `start_date` | `TEXT` (nullable) | `startDate` | `YYYY-MM-DD` (`0005_trello_parity.sql`) |
| `due_date` | `TEXT` (nullable) | `dueDate` | `YYYY-MM-DD` (`0003_card_details.sql`) |
| `completed` | `INTEGER NOT NULL DEFAULT 0` | `completed` | SQLite boolean (`0003_card_details.sql`) |
| `assignee_id` | `TEXT REFERENCES users(id) ON DELETE SET NULL` | `assigneeId` | Legacy single-assignee column (`0003_card_details.sql`; see §5) |
| `cover_color` | `TEXT` (nullable) | `coverColor` | `#rrggbb` hex (`0005_trello_parity.sql`) |
| `cover_attachment_id` | `TEXT REFERENCES attachments(id) ON DELETE SET NULL` | `coverAttachmentId` | Image attachment cover (`0005_trello_parity.sql`; FK omitted in `schema.ts`, see §6) |
| `position` | `REAL NOT NULL` | `position` | IEEE-754 float64 fractional order key |
| `created_at` | `TEXT NOT NULL` | `createdAt` | ISO-8601 UTC; used for `newest`/`oldest` list sort, not returned by API |
| `updated_at` | `TEXT NOT NULL` | `updatedAt` | ISO-8601 UTC; exposed as optimistic version token on `Card` |
| `archived_at` | `TEXT` (nullable) | `archivedAt` | `NULL` = active; ISO-8601 UTC = archived |

- **Indexes:** `cards_list_id_idx` on `(list_id, archived_at, position, id)` (`0002_board_collab.sql`, recreated with `id` in `0007_read_order.sql`).
- **Referenced by:** `card_members.card_id` (`CASCADE`), `card_labels.card_id` (`CASCADE`), `checklists.card_id` (`CASCADE`), `checklist_items.card_id` (`CASCADE`), `comments.card_id` (`CASCADE`), `attachments.card_id` (`CASCADE`).
- **Readers / Writers:** `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts`, `apps/api/src/routes/boards.ts`, `apps/api/src/routes/lists.ts`, `apps/api/src/routes/cards.ts`, `apps/api/src/routes/attachments.ts`, `apps/api/src/routes/search.ts`, `apps/api/src/lib/order.ts`.
- **Invariants:**
  - **[DB]** Every card belongs to an existing list (`FK` `ON DELETE CASCADE`); `assignee_id` references `users(id)` (`ON DELETE SET NULL`); `cover_attachment_id` references `attachments(id)` (`ON DELETE SET NULL`).
  - **[App: `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts`]** Cards cannot be moved or copied across boards (returns `409 CONFLICT`).
  - **[App: `apps/api/src/routes/cards.ts`]** `assignee_id` must be a member of the card's board (checked atomically inside `UPDATE ... WHERE` via `EXISTS (... FROM board_members ...)`).
  - **[App: `apps/api/src/routes/cards.ts`]** `cover_attachment_id` must belong to the same `card_id` and have a `content_type` in `SAFE_IMAGE_TYPES` (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`). Checked by a pre-update `SELECT` (not inside the `UPDATE` statement).
  - **[App: `apps/web/src/card/Picker.tsx`, `apps/web/src/card/Sections.tsx`]** Mutual exclusion between `cover_color` and `cover_attachment_id` is enforced **only in the frontend UI** (the UI clears one when setting the other, and renders `coverAttachmentId` ahead of `coverColor`). Neither the DB nor `PATCH /api/cards/:id` rejects setting both.
  - **[App: `packages/shared/src/index.ts`]** `start_date` and `due_date` are validated as `YYYY-MM-DD` (`z.iso.date()`); `start_date <= due_date` is **not** enforced by DB, API, or UI.
  - **[App: `apps/api/src/routes/cards.ts` vs `apps/api/src/routes/lists.ts`]** `POST /api/cards/:id/copy` resets `completed` to `false`, whereas `POST /api/lists/:id/copy` preserves each copied card's `completed` value. Both clear `coverAttachmentId` to `null` and skip `comments` and `attachments`.

---

### 3.6 `card_members`

**Purpose:** Multi-member card assignments introduced in `0005_trello_parity.sql` (backfilled from `cards.assignee_id`).

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `card_id` | `TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE` | `cardId` | Composite PK part 1 |
| `user_id` | `TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE` | `userId` | Composite PK part 2 |

- **Primary Key:** `(card_id, user_id)`.
- **Indexes:** `card_members_user_idx` on `(user_id)` (`0005_trello_parity.sql`).
- **Triggers:** Populated/cleaned indirectly by `clear_card_members` (`AFTER DELETE ON board_members`, `0005_trello_parity.sql`).
- **Readers / Writers:** `apps/api/src/db/details.ts` (`cardDetail`, `boardCards`), `apps/api/src/routes/cards.ts` (`PATCH /cards/:id`, `PUT/DELETE /cards/:cardId/members/:userId`, `POST /cards/:id/copy`), `apps/api/src/routes/lists.ts` (`POST /lists/:id/copy`).
- **Invariants:**
  - **[DB]** No duplicate `(card_id, user_id)` pairs; rows cascade-delete when the card or user is deleted, and are deleted by `clear_card_members` when the user leaves/is removed from the board.
  - **[App: `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts`]** Only current members of the card's board can be assigned:
    - `PUT /api/cards/:cardId/members/:userId` checks `board_members` and active card/list/board state inside the `INSERT ... SELECT` batch and verifies membership before returning `204` (else `400`).
    - `PATCH /api/cards/:id` with `assigneeId` replaces all `card_members` rows for that card inside an atomic batch (either clearing all when `null`, or replacing with the single `assigneeId` if the user is a board member and version matches).
    - `POST /api/cards/:id/copy` and `POST /api/lists/:id/copy` prune any copied `card_members` (and stale `cards.assignee_id`) whose user was concurrently removed from `board_members` inside the same write batch.

---

### 3.7 `labels`

**Purpose:** Board-scoped colored tags that can be attached to cards on that board.

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 |
| `board_id` | `TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE` | `boardId` | Owning board |
| `name` | `TEXT NOT NULL` | `name` | 1–64 trimmed chars; duplicates allowed |
| `color` | `TEXT NOT NULL` | `color` | `#rrggbb` hex |

- **Indexes:** `labels_board_idx` on `(board_id)` (`0003_card_details.sql`).
- **Referenced by:** `card_labels.label_id` (`CASCADE`).
- **Readers / Writers:** `apps/api/src/db/details.ts`, `apps/api/src/routes/details.ts`.
- **Invariants:**
  - **[DB]** Every label belongs to an existing board (`FK` `ON DELETE CASCADE`).
  - **[App: `packages/shared/src/index.ts`]** `name` is 1–64 trimmed chars; `color` matches `/^#[0-9a-f]{6}$/i` (`LabelInputSchema`). Duplicate label names on the same board are permitted.
  - **[App: `apps/api/src/routes/details.ts`]** Any member of an active board can create, edit, or delete labels (`POST /api/boards/:boardId/labels`, `PATCH/DELETE /api/labels/:id`). Note: `PATCH`/`DELETE` verify `visibleBoard` in a separate `SELECT` before executing the write.

---

### 3.8 `card_labels`

**Purpose:** Many-to-many join table linking cards to board labels.

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `card_id` | `TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE` | `cardId` | Composite PK part 1 |
| `label_id` | `TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE` | `labelId` | Composite PK part 2 |

- **Primary Key:** `(card_id, label_id)`.
- **Indexes:** `card_labels_label_idx` on `(label_id)` (`0003_card_details.sql`; supports `ON DELETE CASCADE` from `labels`).
- **Readers / Writers:** `apps/api/src/db/details.ts`, `apps/api/src/routes/details.ts`, `apps/api/src/routes/cards.ts` (copy), `apps/api/src/routes/lists.ts` (copy).
- **Invariants:**
  - **[DB]** At most one link per `(card_id, label_id)`; cascades on card or label deletion.
  - **[App: `apps/api/src/routes/details.ts`]** `label_id` must belong to the same `board_id` as `card_id` (`PUT/DELETE /api/cards/:cardId/labels/:labelId` checks `eq(labels.boardId, found.boardId)` in a prior `SELECT`; SQLite FKs do not enforce same-board scope). `boardCards()` (`apps/api/src/db/details.ts`) also filters `eq(labels.boardId, boardId)` on read.
  - **[App: `apps/api/src/routes/details.ts`]** `PUT` uses `onConflictDoNothing()`, making label attachment idempotent.

---

### 3.9 `checklists`

**Purpose:** Named checklist groups on a card (introduced in `0005_trello_parity.sql`).

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 |
| `card_id` | `TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE` | `cardId` | Parent card |
| `title` | `TEXT NOT NULL` | `title` | 1–200 trimmed chars |
| `position` | `INTEGER NOT NULL` | `position` | 1-based append-only integer per card |

- **Indexes:** `checklists_card_idx` on `(card_id, position)` (`0005_trello_parity.sql`).
- **Referenced by:** `checklist_items.checklist_id` (`CASCADE`).
- **Readers / Writers:** `apps/api/src/db/details.ts`, `apps/api/src/routes/details.ts`, `apps/api/src/routes/cards.ts` (copy), `apps/api/src/routes/lists.ts` (copy).
- **Invariants:**
  - **[DB]** Cascades when parent card is deleted; deleting a checklist group cascades to its `checklist_items`.
  - **[App: `apps/api/src/routes/details.ts`]** `position` is assigned atomically via `(SELECT coalesce(max(position), 0) + 1 FROM checklists WHERE card_id = ?)`. No DB `UNIQUE` constraint on `(card_id, position)` and no reorder endpoint exists.

---

### 3.10 `checklist_items`

**Purpose:** Individual checkable items on a card, optionally grouped under a `checklists` row.

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 |
| `card_id` | `TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE` | `cardId` | Parent card |
| `checklist_id` | `TEXT REFERENCES checklists(id) ON DELETE CASCADE` | `checklistId` | Nullable (`0005_trello_parity.sql`); `NULL` for legacy ungrouped items |
| `title` | `TEXT NOT NULL` | `title` | 1–200 trimmed chars |
| `completed` | `INTEGER NOT NULL DEFAULT 0` | `completed` | SQLite boolean |
| `position` | `INTEGER NOT NULL` | `position` | 1-based append-only integer per `card_id` |

- **Indexes:**
  - `checklist_order_idx` on `(card_id, position)` (`0003_card_details.sql`).
  - `checklist_items_group_idx` on `(checklist_id, position)` (`0005_trello_parity.sql`; supports `ON DELETE CASCADE` from `checklists`).
  - `checklist_completed_idx` on `(card_id, completed)` (`0006_checklist_completed.sql`; covering index for completed-item badge counts in `boardCards()`, verified by `EXPLAIN QUERY PLAN` in `tests/api.test.ts`).
- **Readers / Writers:** `apps/api/src/db/details.ts`, `apps/api/src/routes/details.ts`, `apps/api/src/routes/cards.ts` (copy), `apps/api/src/routes/lists.ts` (copy).
- **Invariants:**
  - **[DB]** Cascades on deletion of either the parent `cards` row or the parent `checklists` row.
  - **[App: `apps/api/src/routes/details.ts`]** When `checklist_id` is non-null, it must reference a `checklists` row with the same `card_id` (checked via pre-insert `SELECT` in `POST /api/cards/:id/checklist`; SQLite FKs do not enforce same-card scope).
  - **[App: `apps/api/src/routes/details.ts`]** `position` is computed per `card_id` (`coalesce(max(position), 0) + 1`), not per `checklist_id`. No reorder endpoint exists; `PATCH /api/checklist/:id` can only update `title` and/or `completed` (`ChecklistUpdateSchema`).

---

### 3.11 `comments`

**Purpose:** Card discussion entries authored by board members.

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 |
| `card_id` | `TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE` | `cardId` | Parent card |
| `user_id` | `TEXT NOT NULL REFERENCES users(id)` | `userId` | Author (`ON DELETE NO ACTION`) |
| `body` | `TEXT NOT NULL` | `body` | 1–5,000 trimmed chars |
| `created_at` | `TEXT NOT NULL` | `createdAt` | ISO-8601 UTC; comments sort by `created_at DESC` |
| `updated_at` | `TEXT` (nullable) | `updatedAt` | `NULL` until edited (`0005_trello_parity.sql`) |

- **Indexes:** `comments_card_idx` on `(card_id, created_at, id)` (`0003_card_details.sql`, recreated with `id` in `0007_read_order.sql`).
- **Readers / Writers:** `apps/api/src/db/details.ts`, `apps/api/src/routes/details.ts`.
- **Invariants:**
  - **[DB]** Cascades when the parent card is deleted. Removing a member from `board_members` does **not** delete their comments (`user_id` authorship is preserved).
  - **[App: `apps/api/src/routes/details.ts`]** `POST /api/cards/:id/comments` checks active card visibility atomically inside `INSERT ... SELECT ... WHERE EXISTS (visibleCardQuery)`.
  - **[App: `apps/api/src/routes/details.ts`]** Only the original author (`comment.userId === user.id`) who still has access to the active card can edit or delete a comment (`PATCH/DELETE /api/comments/:id`, returning `403 FORBIDDEN` for other board members and `404` for outsiders or archived cards).
  - **[App: `apps/api/src/db/details.ts`]** `cardDetail` returns comments ordered by `created_at DESC` (editing updates `updated_at` without changing display order).

---

### 3.12 `attachments`

**Purpose:** Metadata for files uploaded to a card, whose binary contents live in Cloudflare R2 (`ATTACHMENTS` bucket).

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `id` | `TEXT PRIMARY KEY NOT NULL` | `id` | UUID v4 |
| `card_id` | `TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE` | `cardId` | Parent card |
| `user_id` | `TEXT NOT NULL REFERENCES users(id)` | `userId` | Uploader (`ON DELETE NO ACTION`) |
| `object_key` | `TEXT NOT NULL UNIQUE` | `objectKey` | R2 key: `cards/<card_id>/<id>`; returned only in board exports |
| `filename` | `TEXT NOT NULL` | `filename` | Sanitized via `safeName()` (max 160 chars, fallback `'attachment'`) |
| `content_type` | `TEXT NOT NULL` | `contentType` | Normalized MIME; verified by magic bytes for safe image types |
| `size` | `INTEGER NOT NULL` | `size` | Byte length (`<= 10 MiB`) |
| `created_at` | `TEXT NOT NULL` | `createdAt` | ISO-8601 UTC; sorted `DESC` in `cardDetail` |

- **Indexes:** `attachments_card_idx` on `(card_id, created_at)` (`0003_card_details.sql`), plus SQLite auto-index for `UNIQUE(object_key)`.
- **Triggers:** `queue_attachment_cleanup` (`AFTER DELETE ON attachments`, `0003_card_details.sql`) inserts `OLD.object_key` into `pending_file_deletes` via `INSERT OR IGNORE`.
- **Readers / Writers:** `apps/api/src/db/details.ts`, `apps/api/src/routes/attachments.ts`, `apps/api/src/routes/cards.ts` (cover validation).
- **Invariants:**
  - **[DB]** `object_key` is globally unique; rows cascade-delete with parent card; every row deletion (direct or cascaded) queues its `object_key` into `pending_file_deletes` in the same SQLite transaction.
  - **[App: `apps/api/src/routes/attachments.ts`, `packages/shared/src/constants.ts`]** Max size is `MAX_ATTACHMENT_BYTES` (`10 * 1024 * 1024` bytes); `bodyLimit` caps multipart requests at `MAX_ATTACHMENT_BYTES + 32768`; exactly one `file` field per upload.
  - **[App: `apps/api/src/routes/attachments.ts`]** Declared image types (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`) are verified against 16-byte container magic signatures (`matchesImage`); mismatches or invalid MIME strings are downgraded to `'application/octet-stream'`. Uploads are written to R2 with `httpMetadata.contentType = 'application/octet-stream'` and `customMetadata.verifiedType = row.contentType`.
  - **[App: `apps/api/src/db/details.ts`]** `publicAttachment()` omits `objectKey` from ordinary responses. Board exports add the stored key.
  - **[App: `apps/api/src/routes/attachments.ts`]** Uploads write to R2 before inserting into D1; if D1 insert fails (e.g., concurrent card deletion invalidates FK), the handler attempts immediate `R2.delete(objectKey)` and falls back to inserting `objectKey` into `pending_file_deletes`.

---

### 3.13 `pending_file_deletes`

**Purpose:** Durable outbox of R2 object keys that must be deleted asynchronously/idempotently after their `attachments` metadata row has been deleted (or after an aborted upload).

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `object_key` | `TEXT PRIMARY KEY NOT NULL` | `objectKey` | R2 key pending deletion |

- **Indexes:** Primary key index on `object_key` (`0003_card_details.sql`).
- **Readers / Writers:** Written by SQL trigger `queue_attachment_cleanup` (`0003_card_details.sql`) and upload-rollback catch block (`apps/api/src/routes/attachments.ts`); read and deleted in batches of 80 by `cleanup()` in `apps/api/src/routes/attachments.ts`.
- **Invariants:**
  - **[DB]** Deduplicates queued keys via `PRIMARY KEY` (`INSERT OR IGNORE` / `onConflictDoNothing()`).
  - **[App: `apps/api/src/routes/attachments.ts`]** `cleanup()` runs in `waitUntil` (or awaited fallback) after `POST /api/cards/:id/attachments`, and awaited after `DELETE /api/attachments/:id` and `DELETE /api/cards/:id`. It deletes keys from R2 before deleting rows from `pending_file_deletes`; if R2 is unavailable, keys remain queued for retry on the next upload or deletion.

---

### 3.14 `owner_sessions`

**Purpose:** Server-side session store for Tact's single-owner production login (`0008_owner_login.sql`).

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `digest` | `TEXT PRIMARY KEY NOT NULL` | `digest` | Hex SHA-256 of `JSON.stringify([OWNER_EMAIL, OWNER_PASSWORD_HASH, token])` |
| `expires` | `INTEGER NOT NULL` | `expires` | Unix epoch seconds (`now + 43200`, fixed 12-hour lifetime) |

- **Indexes:** Primary key index on `digest` (`0008_owner_login.sql`).
- **Readers / Writers:** `apps/api/src/session.ts` (`sessionEmail`, `login`, `logout`).
- **Invariants:**
  - **[App: `apps/api/src/session.ts`]** Raw session tokens (`__Host-tact` cookie) are never stored in D1; digests bind `OWNER_EMAIL` and `OWNER_PASSWORD_HASH` so rotating either invalidates existing sessions. Expired rows are ignored (`expires > now`) and pruned on successful login; `POST /api/auth/logout` deletes the caller's row.

---

### 3.15 `login_limits`

**Purpose:** Atomic rate-limit counters for `POST /api/auth/login` (`0008_owner_login.sql`).

| Column | SQLite Type & Constraints | Drizzle Property | Notes |
| --- | --- | --- | --- |
| `bucket` | `TEXT PRIMARY KEY NOT NULL` | `bucket` | `'ip:' + CF-Connecting-IP` (or `'ip:unknown'`) or `'owner'` |
| `attempts` | `INTEGER NOT NULL` | `attempts` | Attempt count within the active 15-minute window |
| `expires` | `INTEGER NOT NULL` | `expires` | Unix epoch seconds (`now + 900`) |

- **Indexes:** Primary key index on `bucket` (`0008_owner_login.sql`).
- **Readers / Writers:** `apps/api/src/session.ts` (`reserve`, `login`).
- **Invariants:**
  - **[App: `apps/api/src/session.ts`]** Expired buckets (`expires <= now`) are pruned before reserving an attempt via atomic conditional upsert (`ON CONFLICT(bucket) DO UPDATE SET attempts = attempts + 1 WHERE attempts < ? RETURNING attempts`), enforcing 5 attempts per IP and 30 attempts globally (`owner`) per 15-minute window.

---

## 4. Cross-Cutting Invariants

### 4.1 Authorization & Visibility Model

*(For the complete role-by-action permissions matrix and UI-vs-API comparison, see [docs/roles-and-permissions.md](roles-and-permissions.md).)*

- **Authentication (`apps/api/src/auth.ts`, `apps/api/src/session.ts`):** Every `/api/*` request except `POST /api/auth/login` passes `authMiddleware`. Production/non-loopback requests require a valid `__Host-tact` session cookie matching an unexpired digest in D1 `owner_sessions` (bound to `OWNER_EMAIL` and `OWNER_PASSWORD_HASH`, fixed 12-hour lifetime). Cloudflare Access headers are ignored. Local dev fallback (`DEV_USER_EMAIL`) activates only when `APP_ENV === 'development'` and the request host is loopback.
- **Visibility helpers (`apps/api/src/db/access.ts`):** `visibleBoard`, `visibleList`, `visibleCard`, and `visibleCardQuery` enforce membership (`board_members.user_id = user.id`) and active ancestor status (`boards.archived_at IS NULL`, `lists.archived_at IS NULL`, `cards.archived_at IS NULL`). Unauthorized and archived targets both return `404` so non-members cannot probe resource existence.
- **Atomic vs non-atomic authorization checks:**
  - **Re-checked inside the write statement (race-safe):** `PATCH /api/boards/:id` and `POST /api/boards/:id/restore` (`writableBoard` in `boards.ts`), `POST/PATCH/DELETE /api/boards/:boardId/members*` (`isOwner` / `activeBoard` in `members.ts`), `PATCH/DELETE /api/labels/:id`, `DELETE /api/cards/:cardId/labels/:labelId`, `PATCH/DELETE /api/checklists/:id`, `PATCH/DELETE /api/checklist/:id`, `POST/PATCH/DELETE /api/cards/:id/comments` and `/api/comments/:id` (`visibleBoardQuery` / `visibleCardQuery` in `details.ts`), `DELETE /api/cards/:id` and `DELETE /api/attachments/:id` (`attachments.ts`), `PATCH /api/cards/:id` assignee check and `PUT /api/cards/:cardId/members/:userId` (`cards.ts`).
  - **Pre-checked via separate `SELECT` only (small TOCTOU window if archived or membership revoked mid-request):** `PUT /api/cards/:cardId/labels/:labelId`, `POST /api/cards/:id/checklists`, `POST /api/cards/:id/checklist`, `POST /api/lists/:id/archive-cards`, `POST /api/lists/:id/move-cards`, `PATCH /api/boards/:id/star`.

### 4.2 Ordering & Positioning Semantics

Tact uses two distinct positioning schemes:

1. **Fractional `REAL` positions (`lists.position`, `cards.position`):**
   - **Step size:** `POSITION_STEP = 1024` (`packages/shared/src/positioning.ts`).
   - **Append on create/copy:** Computed atomically inside `INSERT` via `(SELECT coalesce(max(position), 0) FROM ... WHERE parent = ? AND archived_at IS NULL) + 1024` (`lists.ts`, `cards.ts`). Copied list cards are assigned `(index + 1) * 1024` (`lists.ts`).
   - **Neighbor-based move (`PATCH /api/lists/:id/move`, `PATCH /api/cards/:id/move`):** Clients submit `previous*Id` and `next*Id` rather than raw floats.
     - `planInsertion()` (`apps/api/src/lib/order.ts`) verifies both neighbors are currently adjacent in the active siblings list ordered by `(position ASC, id ASC)`, returning `409 CONFLICT` if the board changed.
     - `positionBetween()` (`packages/shared/src/positioning.ts`) computes `(prev + next) / 2`, or `next > 0 ? next / 2 : next - 1024` at head, or `(prev ?? 0) + 1024` at tail.
     - **Fast path (`!needsRebalance`):** Single `UPDATE` guarded by `unchanged` (verifies `id`, current parent, current `position`, `archived_at IS NULL`) and `NOT EXISTS` on any active sibling in target parent holding `placement.position`. Fails with `409 CONFLICT` if violated.
     - **Precision exhaustion / collision rebalance (`needsRebalance`):** `computePlacement()` (`apps/api/src/lib/order.ts`) widens only the minimal congested right-hand suffix to maintain strict spacing; `applyRebalance()` executes a single `UPDATE ... FROM json_each(?)` that verifies the moving row's source state, target active sibling count, and every sibling's `(id, position, parent, archived_at IS NULL)` before committing. Returns `409 CONFLICT` if `meta.changes !== writes.length`.
   - **Bulk operations:**
     - `POST /api/lists/:id/sort` (`lists.ts`) sorts active cards in memory (`dueDate`, `title`, `newest`, `oldest`) and assigns `1024, 2048, ...` via `applyRebalance()`, rejecting with `409` if membership or positions changed mid-sort.
     - `POST /api/lists/:id/move-cards` (`lists.ts`) atomically appends all active source cards after the target list's `max(position)` using `row_number() OVER (ORDER BY position, id) * 1024` inside a single `UPDATE ... FROM`.
   - **Restore collision avoidance:** `POST /api/lists/:id/restore` (`lists.ts`) and `POST /api/cards/:id/restore` (`cards.ts`) keep the archived row's original `position` unless another active sibling already occupies that exact value, in which case they place it at `coalesce(max(other.position), 0) + 1024`.
   - **Tie-breaker:** Read queries order by `position ASC, id ASC` (`boards.ts`, `details.ts`, `lists.ts`, `cards.ts`, `search.ts`).

2. **Append-only `INTEGER` positions (`checklists.position`, `checklist_items.position`):**
   - Assigned on `INSERT` via `(SELECT coalesce(max(position), 0) + 1 FROM <table> WHERE card_id = ?)` (`apps/api/src/routes/details.ts`).
   - Note that `checklist_items.position` increments per `card_id` across all checklist groups on the card. No reorder API exists for either table.

### 4.3 Archive, Restore & Permanent Delete Semantics

- **Independent soft-archive timestamps:** Archiving a board or list only sets `archived_at` on that row (`boards.ts`, `lists.ts`); child rows keep their own `archived_at` values untouched (`NULL` or earlier timestamp).
- **Nested restore behavior:**
  - Restoring a board (`POST /api/boards/:id/restore`, owner-only) clears `boards.archived_at`; child lists/cards with `archived_at IS NULL` become visible again, while individually archived children remain archived.
  - Restoring a list (`POST /api/lists/:id/restore`, any board member on an active board) clears `lists.archived_at` (with position-collision bump); individually archived cards inside it remain archived.
  - Restoring a card (`POST /api/cards/:id/restore`, any board member on an active board) atomically clears `cards.archived_at` **and**, if the parent list is archived, clears `lists.archived_at` in the same `db.batch` (both with position-collision bumps) so the restored card is immediately visible on the board.
- **Permanent deletion:**
  - Only **cards** (and card/board sub-items: labels, checklists, checklist items, comments, attachments) have `DELETE` endpoints. Boards and lists have no `DELETE` route.
  - `DELETE /api/cards/:id` (`apps/api/src/routes/attachments.ts`) allows deleting both active and archived cards on an active board, **provided the card's parent list is not archived** (`isNull(lists.archivedAt)`). It explicitly deletes dependent plain DB rows (`card_members`, `card_labels`, `checklist_items`, `checklists`, `comments`, `attachments`) and clears `cards.cover_attachment_id` in the same atomic `db.batch` before deleting `cards` (defending alongside SQLite `ON DELETE CASCADE`), and relies on `queue_attachment_cleanup` + `cleanup()` to delete R2 objects.
  - `DELETE /api/labels/:id` and `DELETE /api/checklists/:id` (`apps/api/src/routes/details.ts`) explicitly delete their child rows (`card_labels` and `checklist_items`) in the same atomic `db.batch` as the parent delete, re-checking board/card visibility inside the write.
  - `DELETE /api/boards/:boardId/members/:userId` (`apps/api/src/routes/members.ts`) runs in an atomic `db.batch` that deletes the `board_members` row, explicitly removes the member's `card_members` rows on that board, and resyncs legacy `cards.assignee_id` to a remaining board-member assignee (or `NULL`) across active and archived cards on that board, while preserving `comments` and `attachments` authorship.

### 4.4 Version Guards & Optimistic Concurrency

- **Card conditional update (`PATCH /api/cards/:id`):**
  - Accepts optional `expectedUpdatedAt` (`UpdateCardInputSchema`, `packages/shared/src/index.ts`). When supplied, the `UPDATE` adds `cards.updated_at = expectedUpdatedAt` (`apps/api/src/routes/cards.ts`).
  - When `assigneeId` is also present, the `card_members` clear/insert statements in the `db.batch` are gated by `EXISTS` on the same pre-update condition so a stale request cannot mutate `card_members`.
  - On mismatch, the API reloads the card and returns `409 CONFLICT` with `{ error: { code: 'CONFLICT', message: 'Card changed. Review the latest version.' }, current: Card }`.
- **Monotonic timestamp advancement (`nextCardTimestamp` in `apps/api/src/routes/cards.ts`):**
  - Uses `max(now, strftime('%Y-%m-%dT%H:%M:%fZ', cards.updated_at, '+0.001 seconds'))` so rapid writes within the same millisecond (including under a frozen Worker clock) always produce a strictly newer `updated_at`.
  - **Applied by:** `PATCH /api/cards/:id` (edit & archive), `POST /api/cards/:id/restore`, and the non-rebalance path of `PATCH /api/cards/:id/move`.
  - **Not applied by (uses plain `new Date().toISOString()` or does not touch `cards.updated_at`):**
    - `applyRebalance()` (`apps/api/src/lib/order.ts`) — used by the rebalance path of `PATCH /api/cards/:id/move` and by `POST /api/lists/:id/sort` (sets `updated_at = now`).
    - `PUT`/`DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts`) — sets `updated_at = now`.
    - `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts`) — sets `updated_at = now` only when clearing `cover_attachment_id`.
    - `POST /api/lists/:id/move-cards` and `POST /api/lists/:id/archive-cards` (`apps/api/src/routes/lists.ts`) — sets `updated_at = now`.
    - Triggers `clear_assignments` (`0003`) and `clear_card_members` (`0005`), and child-table mutations (`card_labels`, `checklists`, `checklist_items`, `comments`, attachment upload) — do not update `cards.updated_at`.
- **Web client usage gap:** No call site in `apps/web` currently sends `expectedUpdatedAt` (`apps/web/src/card/CardDialog.tsx`, `apps/web/src/App.tsx`). Even though `apps/web/src/lib/api.ts` allowlists the `409` message, browser edits currently perform unversioned last-write-wins patches.
- **No version guards on boards/lists:** `PATCH /api/boards/:id` and `PATCH /api/lists/:id` have no `expectedUpdatedAt` parameter (partial updates still merge disjoint columns at the SQL `SET` level because omitted fields are `undefined`).

### 4.5 Search & Cloudflare D1 Limits

- **Search (`GET /api/search`, `apps/api/src/routes/search.ts`):** Searches `cards.title` and `cards.description` across the caller's active boards/lists/cards (`pageSize = 50`, offset pagination with `limit(51)` to compute `nextOffset`). Uses `instr(lower(...), lower(?)) > 0` instead of `LIKE` so `%`, `_`, and `\` match literally and queries never hit D1's 50-byte `LIKE`/`GLOB` pattern limit (`tests/api.test.ts`). Explicitly folds case for the 14 Czech diacritic letters (`áčďéěíňóřšťúůýž`) while preserving diacritics.
- **D1 100 bound-parameter limit:** Multi-row inserts in `POST /api/cards/:id/copy` (`cards.ts`) and `POST /api/lists/:id/copy` (`lists.ts`) are chunked via `chunk()` (`apps/api/src/lib/chunk.ts`: 7 cards, 45 labels/members, 24 checklists, 16 items per statement). `applyRebalance()` (`apps/api/src/lib/order.ts`) binds plans/snapshots as JSON strings parsed by `json_each(?)`. `cleanup()` (`apps/api/src/routes/attachments.ts`) drains `pending_file_deletes` in batches of 80 (`inArray`).

### 4.6 Summary Matrix: DB-Enforced vs Application-Only Invariants

| Invariant | Enforced By | Enforcing File(s) |
| --- | --- | --- |
| Unique user emails (exact match) | **DB** (`UNIQUE` index) | `apps/api/migrations/0001_users.sql` |
| Lowercase / valid email format | **App only** | `apps/api/src/auth.ts`, `packages/shared/src/index.ts` |
| One membership row per `(board_id, user_id)` | **DB** (composite PK) | `apps/api/migrations/0002_board_collab.sql` |
| Valid `board_members.role` (`owner`/`member`) | **App only** | `packages/shared/src/index.ts`, `apps/api/src/routes/members.ts` |
| Board created with initial owner | **App only** (`db.batch`) | `apps/api/src/routes/boards.ts` |
| Existing board keeps ≥ 1 owner | **DB** (`BEFORE DELETE`/`UPDATE` triggers) | `apps/api/migrations/0004_sharing.sql` |
| Owner-only board edit/archive/restore/member admin | **App only** (`writableBoard`, `isOwner`) | `apps/api/src/routes/boards.ts`, `apps/api/src/routes/members.ts` |
| Referential integrity & cascade deletes | **DB** (`FOREIGN KEY ... ON DELETE ...`) | `apps/api/migrations/0002`–`0005` |
| Member removal clears `assignee_id` & `card_members` | **DB** (`AFTER DELETE` triggers) | `apps/api/migrations/0003_card_details.sql`, `0005_trello_parity.sql` |
| Card assignees (`assignee_id`, `card_members`) belong to card's board | **App only** | `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts` |
| `card_labels.label_id` belongs to card's board | **App only** | `apps/api/src/routes/details.ts`, `apps/api/src/db/details.ts` |
| `checklist_items.checklist_id` belongs to item's `card_id` | **App only** | `apps/api/src/routes/details.ts`, `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts` |
| `cards.cover_attachment_id` belongs to card & is safe image | **App only** | `apps/api/src/routes/cards.ts`, `apps/api/src/routes/attachments.ts` |
| `cover_color` / `cover_attachment_id` mutual exclusion | **App only (UI)** | `apps/web/src/card/Picker.tsx`, `apps/web/src/card/Sections.tsx` |
| No cross-board card moves or copies | **App only** | `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts` |
| Unique active `position` per parent list/board | **App only** | `apps/api/src/lib/order.ts`, `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts` |
| Ancestor-chain archive visibility (`boards` → `lists` → `cards`) | **App only** | `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts`, `apps/api/src/routes/search.ts` |
| Author-only comment edit/delete | **App only** | `apps/api/src/routes/details.ts` |
| Optimistic card version guard (`expectedUpdatedAt`) | **App only** (API only; unused by SPA) | `apps/api/src/routes/cards.ts` |
| Attachment size (`<= 10 MiB`) & image magic-byte verification | **App only** | `apps/api/src/routes/attachments.ts`, `packages/shared/src/constants.ts` |
| Deleted attachment R2 keys queued atomically | **DB** (`AFTER DELETE` trigger) + **App** (upload rollback) | `apps/api/migrations/0003_card_details.sql`, `apps/api/src/routes/attachments.ts` |

---

## 5. Legacy, Dual-Written, and Low-Usage Elements

All 15 tables are actively used at runtime (no unused tables exist). The following columns and indexes are legacy, partially redundant, or write-only:

1. **`cards.assignee_id` (legacy single-assignee column — dual-written with `card_members`):**
   - **Evidence:** Added in `0003_card_details.sql` before multi-member `card_members` was introduced and backfilled in `0005_trello_parity.sql`. The web SPA (`apps/web/src/card/Picker.tsx`) only mutates assignments via `PUT`/`DELETE /api/cards/:cardId/members/:userId`, never sending `assigneeId` in `PATCH /api/cards/:id`. However, `cards.assignee_id` is still maintained for compatibility:
     - `PUT`/`DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts`) syncs `cards.assignee_id` to an unordered `LIMIT 1` row from `card_members`.
     - `PATCH /api/cards/:id` with `assigneeId` (`apps/api/src/routes/cards.ts`) overwrites all `card_members` rows for that card.
     - `cardDetail()` and `boardCards()` (`apps/api/src/db/details.ts`), `Badges.tsx`, and `filters.ts` still union `cards.assignee_id` / `badges.assigneeEmail` with `card_members`.
   - **Member-removal sync:** When a card has multiple assignees in `card_members` and the user currently stored in `cards.assignee_id` is removed via `DELETE /api/boards/:boardId/members/:userId` (`apps/api/src/routes/members.ts`), the API batch promotes another remaining board-member assignee into `cards.assignee_id` (or `NULL` if none remain). Note that a direct SQL `DELETE FROM board_members` outside the API only fires `clear_assignments` (`0003_card_details.sql`) and `clear_card_members` (`0005_trello_parity.sql`), which sets `cards.assignee_id = NULL` without promoting another assignee.

2. **`checklist_items.checklist_id` nullable (legacy ungrouped checklist items):**
   - **Evidence:** `checklist_items` predates `checklists` (`0003` vs `0005`). Existing rows were left with `checklist_id = NULL` rather than migrated into a default group. The web UI only creates new items inside named `checklists` groups (`Picker.tsx`), unless a card already has `checklist_id IS NULL` items, which `apps/web/src/card/Sections.tsx` renders in a synthetic `"Checklist"` block without rename/delete buttons. `POST /api/cards/:id/checklist` (`apps/api/src/routes/details.ts`) still accepts omitted or `null` `checklistId`.

3. **Write-only / internal-only timestamp columns:**
   - `boards.updated_at` — written in `apps/api/src/routes/boards.ts` (`POST /boards`, `PATCH /boards/:id`, `POST /boards/:id/restore`), never selected or returned by any route.
   - `board_members.created_at` — written in `apps/api/src/routes/boards.ts` and `apps/api/src/routes/members.ts`, never read anywhere.
   - `lists.created_at`, `lists.updated_at` — written in `apps/api/src/routes/lists.ts` and `apps/api/src/routes/cards.ts` (nested list restore), never selected or returned by any route.
   - `boards.created_at` — used only in `ORDER BY` for `GET /api/boards` (`apps/api/src/routes/boards.ts`); never returned in `Board` payloads.
   - `cards.created_at` — used only for `newest`/`oldest` sort in `POST /api/lists/:id/sort` (`apps/api/src/routes/lists.ts`); omitted from `toCard()` (`apps/api/src/db/details.ts`).

4. **Index notes:**
   - `boards_archived_at_idx` (`boards(archived_at)`, `0002_board_collab.sql`): low-cardinality standalone index; all runtime queries filter `boards` through `board_members(user_id)` or `boards(id)` first (`boards.ts`, `access.ts`, `search.ts`).
   - `card_labels_label_idx` (`0003_card_details.sql`) and `checklist_items_group_idx` (`0005_trello_parity.sql`): not queried directly by application `SELECT` statements (which query by `card_id`), but actively useful to SQLite for `ON DELETE CASCADE` when deleting rows from `labels` or `checklists`.
   - **Unindexed FK columns:** `cards.assignee_id` and `cards.cover_attachment_id` have no indexes (relevant to `ON DELETE SET NULL` scans if a `users` or `attachments` row is deleted, though `DELETE /api/attachments/:id` clears `cover_attachment_id` by `cards.id` first).

---

## 6. Known Discrepancies (Docs / Drizzle Schema vs Runtime Code)

1. **`apps/api/src/db/schema.ts` omits the `cards.cover_attachment_id` foreign key:**
   - Migration `apps/api/migrations/0005_trello_parity.sql` declares `cover_attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL`, whereas `apps/api/src/db/schema.ts` declares plain `text('cover_attachment_id')` without `.references(...)`. Additionally, `schema.ts` does not represent the five SQLite triggers (`0003`–`0005`), and its TypeScript `enum: ['owner', 'member']` and `{ mode: 'boolean' }` options have no corresponding SQL `CHECK` constraints in migrations.

2. **Permanent deletion of archived cards inside archived lists (`README.md` & `ArchiveDrawer.tsx` vs `apps/api/src/routes/attachments.ts`):**
   - `README.md` (`### Filters and archive`) states users can permanently delete archived cards from **Archived items**, and `GET /api/boards/:id/archived` (`apps/api/src/routes/boards.ts`) returns all archived cards on the board regardless of whether their parent list is archived (`ArchiveDrawer.tsx` renders a delete button for all of them).
   - In runtime code, `DELETE /api/cards/:id` (`apps/api/src/routes/attachments.ts`) requires `lists.archived_at IS NULL` (also verified in `tests/card-features.test.ts`), so attempting to permanently delete an archived card whose parent list is also archived returns `404 Not found.`.

3. **Optimistic concurrency `expectedUpdatedAt` implemented in API but unused by Web SPA:**
   - `PATCH /api/cards/:id` (`apps/api/src/routes/cards.ts`, `packages/shared/src/index.ts`) supports `expectedUpdatedAt` conflict detection and `apps/web/src/lib/api.ts` allowlists its error message, but `apps/web/src/card/CardDialog.tsx` and `apps/web/src/App.tsx` never pass `expectedUpdatedAt`.

4. **Agents staleness threshold and `quota_stale` precedence (`README.md` vs `apps/web/src/agentsOverview.ts`):**
   - `README.md` (`## Agents overview`) states heartbeat and quota are flagged stale when *"10 minutes or older"* and quota is flagged stale *"when missing, 10 minutes or older, or when the snapshot is offline"*.
   - In code (`runnerFreshness` in `apps/web/src/agentsOverview.ts`, verified in `tests/agentsOverview.test.ts`), the age check is strictly `> 600_000` ms (over 10 minutes, not `>=`), and an explicit hub-provided `quota_stale: false` takes precedence over both `age > 600_000` and `offline`.
