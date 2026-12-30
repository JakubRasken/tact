# Tact Roles & Permissions Reference

This reference documents every role and authorization principal in Tact, the exact permissions matrix derived from the Worker authorization code and SQLite triggers (not from UI visibility), the files enforcing each rule, and every case where the web UI diverges from API authorization.

For full HTTP request/response shapes and validation rules, see [docs/api-reference.md](api-reference.md). For table definitions, triggers, and persistence invariants, see [docs/data-model.md](data-model.md).

---

## 1. Roles & Authorization Principals

Tact enforces authorization in two layers:

1. **Authentication gate (`authMiddleware`)** — Mounted on every `/api/*` route in `apps/api/src/index.ts` and implemented in `apps/api/src/auth.ts`. Production and non-loopback requests require a verified Cloudflare Access RS256 JWT (`Cf-Access-Jwt-Assertion`) matching `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and `Cf-Access-Authenticated-User-Email`. Local development (`APP_ENV=development` on a loopback host: `localhost`, `127.0.0.1`, `::1`, or `0:0:0:0:0:0:0:1`) uses `DEV_USER_EMAIL` exclusively and ignores client identity headers. Any failure returns `401 UNAUTHORIZED`.
2. **Resource & role authorization** — Enforced per route in `apps/api/src/routes/*.ts` using visibility helpers in `apps/api/src/db/access.ts`, board-role checks (`board_members.role`), actor-identity checks (`comments.user_id`, `user.id === userId`), environment-identity checks (`HELICON_OWNER_EMAIL`), and SQLite triggers (`apps/api/migrations/0004_sharing.sql`).

### Defined Roles & Principals

| Principal | Where Defined / Checked | Scope & Semantics |
| --- | --- | --- |
| **Unauthenticated** | `apps/api/src/auth.ts`, `apps/api/src/index.ts` | Rejected with `401 UNAUTHORIZED` on every `/api/*` route. Static SPA assets (`/`, `/boards/*`, `/agents`) are served by Workers Static Assets (`wrangler.jsonc`) and gated externally by Cloudflare Access in production. |
| **Authenticated non-member (Outsider)** | `apps/api/src/db/access.ts` (no row in `board_members` for target `board_id`) | Signed-in user (`users` row auto-provisioned via `getOrCreateUser` in `apps/api/src/db/users.ts`). Can access self-scoped endpoints (`/api/me`, `/api/boards`, `/api/search`) and create new boards. Any request targeting a foreign board or its descendants fails closed with **`404 NOT_FOUND`** (never `403`) to prevent ID probing. |
| **Board `member`** | `RoleSchema` (`packages/shared/src/index.ts`), `boardMembers.role` (`apps/api/src/db/schema.ts`) | Collaborator on a specific board. Can archive and restore lists and cards, but can permanently delete only cards they authored. Has access to assignments, labels, checklists, attachments (including other users' uploads), comments (posting, plus editing/deleting own), archived items, per-board star preference, viewing the member list, and leaving the board. Cannot edit/archive/restore the board or manage other members (`403 FORBIDDEN`). |
| **Board `owner`** | `RoleSchema` (`packages/shared/src/index.ts`), `boardMembers.role` (`apps/api/src/db/schema.ts`), `apps/api/migrations/0004_sharing.sql` | Administrator of a specific board (board creators start as `owner`; multiple co-owners are supported). Has all `member` capabilities plus permanently deleting any accessible card, editing/archiving/restoring the board and adding/promoting/demoting/removing members. Subject to DB triggers preventing removal or demotion of the board's last owner (`409 CONFLICT`). **Does not** have override permission to edit or delete another user's comment (`403 FORBIDDEN`). |
| **Comment author** *(actor modifier)* | `apps/api/src/routes/details.ts` (`comment.userId === user.id` + `visibleCard`) | Orthogonal to `owner` vs `member`. Only the comment's original author—provided they still have active access to the card—can edit or delete it. Removing a member preserves their comments in D1 while revoking their access (`404`). |
| **Helicon owner** (`HELICON_OWNER_EMAIL`) | `apps/api/src/routes/agents.ts`, `apps/api/src/env.ts` | Global Worker-binding principal completely orthogonal to D1 `users` and `board_members` roles (being a Tact board `owner` grants **no** `/api/agents/*` access). Requires both `HELICON_TOKEN` and `HELICON_OWNER_EMAIL` to be configured (else `503`), and the authenticated email to match `HELICON_OWNER_EMAIL` case-insensitively (else `403`). |

### Status-Code Conventions for Authorization

- **`401 UNAUTHORIZED`** — Missing or invalid identity in `authMiddleware` (`apps/api/src/auth.ts`).
- **`403 FORBIDDEN`** — Caller is authenticated and (for board/comment routes) has visibility of the resource, but lacks the required role or identity: non-owner board edit/archive/restore or member admin, permanent card deletion by a member who is neither owner nor author, non-author comment edit/delete, or non-`HELICON_OWNER_EMAIL` `/api/agents/*` access (also used by `POST /api/agents/tasks/:id/approve` when `Content-Type` is not `application/json`).
- **`404 NOT_FOUND`** — Resource does not exist, caller is not a member of its board, or the resource / an ancestor (board or list) is archived when an active ancestor is required.
- **`409 CONFLICT`** — Last-owner protection triggered on demotion or leave (`keep_owner_on_role_change` / `keep_owner_on_leave` in `apps/api/migrations/0004_sharing.sql`), duplicate membership, or cross-board move/copy.
- **`503 INTERNAL_ERROR`** — `/api/agents/*` called when `HELICON_TOKEN` or `HELICON_OWNER_EMAIL` is missing or blank (`apps/api/src/routes/agents.ts`).

---

## 2. Permissions Matrix (Derived from Authorization Code)

Legend: **Allow** = permitted by API (success HTTP status shown); **401 / 403 / 404 / 409 / 503** = rejected with that status; **—** = no API endpoint exists.

### 2.1 Account & Global Workspace

| Action | Endpoint | Unauth | Outsider (Signed-in) | Board `member` | Board `owner` | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- |
| Load own account (auto-provisions `users` row) | `GET /api/me` | `401` | Allow (`200`) | Allow (`200`) | Allow (`200`) | `apps/api/src/auth.ts`, `apps/api/src/index.ts`, `apps/api/src/db/users.ts` |
| List own active boards | `GET /api/boards` | `401` | Own boards only (`200`) | Includes board (`200`) | Includes board (`200`) | `apps/api/src/routes/boards.ts` |
| List own archived boards | `GET /api/boards?archived=true` | `401` | Own archived boards (`200`) | Includes archived board with `role: "member"` (`200`) | Includes archived board with `role: "owner"` (`200`) | `apps/api/src/routes/boards.ts` |
| Create a board | `POST /api/boards` | `401` | Allow (`201`, caller becomes `owner`) | Allow (`201`, caller becomes `owner`) | Allow (`201`, caller becomes `owner`) | `apps/api/src/routes/boards.ts` |
| Global search across active cards | `GET /api/search` | `401` | Own active boards only (`200`) | Searches accessible active boards (`200`) | Searches accessible active boards (`200`) | `apps/api/src/routes/search.ts` |

### 2.2 Boards

| Action | Endpoint | Unauth | Outsider | Board `member` | Board `owner` | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- |
| View active board (lists, cards, badges) | `GET /api/boards/:id` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/boards.ts`, `apps/api/src/db/access.ts` (`visibleBoard`) |
| View archived board contents | `GET /api/boards/:id` | `401` | `404` | `404` | `404` | `apps/api/src/db/access.ts` (`isNull(boards.archivedAt)`) |
| Edit board title and/or description | `PATCH /api/boards/:id` | `401` | `404` | `403` | Allow (`200`) | `apps/api/src/routes/boards.ts` (`visibleBoard`, `board.role !== 'owner'`, `writableBoard`) |
| Archive active board | `PATCH /api/boards/:id` (`{ archived: true }`) | `401` | `404` | `403` | Allow (`204`) | `apps/api/src/routes/boards.ts` (`visibleBoard`, `board.role !== 'owner'`, `writableBoard`) |
| Restore archived board | `POST /api/boards/:id/restore` | `401` | `404` | `403` | Allow (`200`) | `apps/api/src/routes/boards.ts` (`found.role !== 'owner'`, `writableBoard(..., true)`) |
| Permanently delete board | — *(no endpoint)* | `401` | `404` | `404` | `404` | `apps/api/src/index.ts` (`app.notFound`) |
| Star / unstar active board (per-user) | `PATCH /api/boards/:id/star` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/boards.ts` (`visibleBoard`) |
| View archived lists & cards on active board | `GET /api/boards/:id/archived` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/boards.ts` (`visibleBoard`) |
| Export active board JSON | Client-side only (uses `GET /api/boards/:id`) | `401` | `404` | Allow | Allow | `apps/api/src/routes/boards.ts`, `apps/web/src/App.tsx` (`downloadBoardJson`) |

### 2.3 Board Members & Role Management

All member endpoints call `visibleBoard()` first, so they operate **only on active (unarchived) boards** (`404` on archived boards for all roles).

| Action | Endpoint | Unauth | Outsider | Board `member` | Board `owner` | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- |
| View board members and roles | `GET /api/boards/:boardId/members` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/members.ts` (`visibleBoard`) |
| Add/invite user as `member` | `POST /api/boards/:boardId/members` | `401` | `404` | `403` | Allow (`201`; `409` if already a member) | `apps/api/src/routes/members.ts` (`board.role !== 'owner'`, `isOwner`), `packages/shared/src/index.ts` (`AddMemberSchema`) |
| Add/invite user directly as `owner` | `POST /api/boards/:boardId/members` (`role: "owner"`) | `401` | `404` | `403` | Allow (`201`; `409` if already a member) | `apps/api/src/routes/members.ts`, `packages/shared/src/index.ts` (`AddMemberSchema`) |
| Change another member's role (promote/demote) | `PATCH /api/boards/:boardId/members/:userId` | `401` | `404` | `403` | Allow (`204`; `409` if demoting last owner) | `apps/api/src/routes/members.ts` (`board.role !== 'owner'`, `isOwner`), `apps/api/migrations/0004_sharing.sql` (`keep_owner_on_role_change`) |
| Change own role | `PATCH /api/boards/:boardId/members/:userId` (self) | `401` | `404` | `403` (cannot self-promote or patch self) | Allow (`204`) if ≥2 owners; `409` if last owner | `apps/api/src/routes/members.ts`, `apps/api/migrations/0004_sharing.sql` (`keep_owner_on_role_change`) |
| Remove another member or co-owner | `DELETE /api/boards/:boardId/members/:userId` | `401` | `404` | `403` | Allow (`204`); clears target's card assignments | `apps/api/src/routes/members.ts` (`!leaving && board.role !== 'owner'`, `isOwner`), `apps/api/migrations/0003_card_details.sql`, `0004_sharing.sql`, `0005_trello_parity.sql` |
| Leave active board (remove self) | `DELETE /api/boards/:boardId/members/:userId` (self) | `401` | `404` | Allow (`204`) | Allow (`204`) if ≥2 owners; `409` if last owner | `apps/api/src/routes/members.ts` (`leaving`), `apps/api/migrations/0004_sharing.sql` (`keep_owner_on_leave`) |
| View/manage members or leave an **archived** board | `GET`/`POST`/`PATCH`/`DELETE /api/boards/:boardId/members*` | `401` | `404` | `404` | `404` | `apps/api/src/routes/members.ts`, `apps/api/src/db/access.ts` (`isNull(boards.archivedAt)`) |

### 2.4 Lists

All list mutations require only active board membership; there are **no** owner-only list actions.

| Action | Endpoint | Unauth | Outsider | Board `member` | Board `owner` | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- |
| Create list on active board | `POST /api/boards/:boardId/lists` | `401` | `404` | Allow (`201`) | Allow (`201`) | `apps/api/src/routes/lists.ts` (`visibleBoard`, `visibleBoardQuery`) |
| Rename active list | `PATCH /api/lists/:id` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/lists.ts` (`visibleList`) |
| Archive active list | `PATCH /api/lists/:id` (`{ archived: true }`) | `401` | `404` | Allow (`204`) | Allow (`204`) | `apps/api/src/routes/lists.ts` (`visibleList`) |
| Reorder active list | `PATCH /api/lists/:id/move` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/lists.ts` (`visibleList`) |
| Restore archived list (on active board) | `POST /api/lists/:id/restore` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/lists.ts` (`boardMembers` + `isNull(boards.archivedAt)`) |
| Copy active list & its active cards | `POST /api/lists/:id/copy` | `401` | `404` | Allow (`201`) | Allow (`201`) | `apps/api/src/routes/lists.ts` (`visibleList`) |
| Sort active cards in list | `POST /api/lists/:id/sort` | `401` | `404` | Allow (`204`) | Allow (`204`) | `apps/api/src/routes/lists.ts` (`visibleList`) |
| Move all active cards to another list (same board) | `POST /api/lists/:id/move-cards` | `401` | `404` | Allow (`204`; `409` cross-board) | Allow (`204`; `409` cross-board) | `apps/api/src/routes/lists.ts` (`visibleList`) |
| Archive all active cards in list | `POST /api/lists/:id/archive-cards` | `401` | `404` | Allow (`204`) | Allow (`204`) | `apps/api/src/routes/lists.ts` (`visibleList`) |
| Permanently delete list | — *(no endpoint)* | `401` | `404` | `404` | `404` | `apps/api/src/index.ts` (`app.notFound`) |

### 2.5 Cards

All card operations require active board membership. Only a board owner or the card author may permanently delete a card. The API records the creator in `cards.author_id`. When copying a card or list, the person making the copy authors the new cards. Only owners can permanently delete older cards with no recorded author.

| Action | Endpoint | Unauth | Outsider | Board `member` | Board `owner` | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- |
| Create card in active list | `POST /api/lists/:listId/cards` | `401` | `404` | Allow (`201`) | Allow (`201`) | `apps/api/src/routes/cards.ts` (`visibleList`, `visibleListQuery`) |
| View active card details | `GET /api/cards/:id` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/cards.ts` (`visibleCard`) |
| Edit active card (title, description, dates, completed, cover, legacy `assigneeId`) | `PATCH /api/cards/:id` | `401` | `404` | Allow (`200`; `400` if `assigneeId` not board member) | Allow (`200`; `400` if `assigneeId` not board member) | `apps/api/src/routes/cards.ts` (`visibleCard`, `boardMembers` check) |
| Assign / unassign board member on active card | `PUT`/`DELETE /api/cards/:cardId/members/:userId` | `401` | `404` | Allow (`204`; `400` on `PUT` if target not board member) | Allow (`204`; `400` on `PUT` if target not board member) | `apps/api/src/routes/cards.ts` (`visibleCard`, `boardMembers` check) |
| Move / reorder active card (same board) | `PATCH /api/cards/:id/move` | `401` | `404` | Allow (`200`; `409` cross-board) | Allow (`200`; `409` cross-board) | `apps/api/src/routes/cards.ts` (`visibleCard`, `visibleList`) |
| Copy active card (same board) | `POST /api/cards/:id/copy` | `401` | `404` | Allow (`201`; `409` cross-board) | Allow (`201`; `409` cross-board) | `apps/api/src/routes/cards.ts` (`visibleCard`, `visibleList`) |
| Archive active card | `PATCH /api/cards/:id` (`{ archived: true }`) | `401` | `404` | Allow (`204`) | Allow (`204`) | `apps/api/src/routes/cards.ts` (`visibleCard`) |
| Restore archived card (also restores archived parent list) | `POST /api/cards/:id/restore` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/cards.ts` (`boardMembers` + `isNull(boards.archivedAt)`) |
| Permanently delete active card | `DELETE /api/cards/:id` | `401` | `404` | Author `204`, otherwise `403` | Allow (`204`) | `apps/api/src/routes/attachments.ts` (`accessibleList`) |
| Permanently delete archived card in **active** list | `DELETE /api/cards/:id` | `401` | `404` | Author `204`, otherwise `403` | Allow (`204`) | `apps/api/src/routes/attachments.ts` (`accessibleList`) |
| Permanently delete archived card in **archived** list | `DELETE /api/cards/:id` | `401` | `404` | **`404`** | **`404`** | `apps/api/src/routes/attachments.ts` (`isNull(lists.archivedAt)`) |

### 2.6 Labels

All label operations require active board membership; there are **no** owner-only label actions.

| Action | Endpoint | Unauth | Outsider | Board `member` | Board `owner` | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- |
| View board / card labels | `GET /api/boards/:id`, `GET /api/cards/:id` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts` |
| Create board label | `POST /api/boards/:boardId/labels` | `401` | `404` | Allow (`201`) | Allow (`201`) | `apps/api/src/routes/details.ts` (`visibleBoard`, `visibleBoardQuery`) |
| Edit board label (name/color) | `PATCH /api/labels/:id` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/details.ts` (`visibleBoard`) |
| Delete board label (removes from all cards on board) | `DELETE /api/labels/:id` | `401` | `404` | Allow (`204`) | Allow (`204`) | `apps/api/src/routes/details.ts` (`visibleBoard`) |
| Attach / detach label on active card (same board) | `PUT`/`DELETE /api/cards/:cardId/labels/:labelId` | `401` | `404` | Allow (`204`; `404` if label on another board) | Allow (`204`; `404` if label on another board) | `apps/api/src/routes/details.ts` (`visibleCard`, `eq(labels.boardId, found.boardId)`) |

### 2.7 Checklists & Attachments

All checklist and attachment operations require active card visibility (`visibleCard`); there are **no** owner-only or uploader-only checks.

| Action | Endpoint | Unauth | Outsider | Board `member` | Board `owner` | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- |
| Create / rename / delete checklist group | `POST /api/cards/:id/checklists`, `PATCH`/`DELETE /api/checklists/:id` | `401` | `404` | Allow (`201`/`200`/`204`) | Allow (`201`/`200`/`204`) | `apps/api/src/routes/details.ts` (`visibleCard`) |
| Create / edit / toggle / delete checklist item | `POST /api/cards/:id/checklist`, `PATCH`/`DELETE /api/checklist/:id` | `401` | `404` | Allow (`201`/`200`/`204`) | Allow (`201`/`200`/`204`) | `apps/api/src/routes/details.ts` (`visibleCard`) |
| Upload attachment to active card | `POST /api/cards/:id/attachments` | `401` | `404` | Allow (`201`) | Allow (`201`) | `apps/api/src/routes/attachments.ts` (`visibleCard`) |
| Download attachment / preview verified image | `GET /api/attachments/:id/download`, `GET /api/attachments/:id/preview` | `401` | `404` | Allow (`200`; `404` on preview if non-image) | Allow (`200`; `404` on preview if non-image) | `apps/api/src/routes/attachments.ts` (`authorizedAttachment` → `visibleCard`) |
| Delete **any** attachment on active card (including another user's upload) | `DELETE /api/attachments/:id` | `401` | `404` | Allow (`204`) | Allow (`204`) | `apps/api/src/routes/attachments.ts` (`authorizedAttachment`; no `userId` check) |

### 2.8 Comments

Comment editing and deletion are strictly **author-only** (not board-owner overridable) and still require active card visibility.

| Action | Endpoint | Unauth | Outsider | Board `member` (not author) | Board `owner` (not author) | Comment author (active board member/owner) | Comment author (removed from board) | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| View comments on active card | `GET /api/cards/:id` | `401` | `404` | Allow (`200`) | Allow (`200`) | Allow (`200`) | `404` | `apps/api/src/routes/cards.ts`, `apps/api/src/db/access.ts`, `apps/api/src/db/details.ts` |
| Post comment on active card | `POST /api/cards/:id/comments` | `401` | `404` | Allow (`201`) | Allow (`201`) | Allow (`201`) | `404` | `apps/api/src/routes/details.ts` (`visibleCard`, `visibleCardQuery`) |
| Edit comment | `PATCH /api/comments/:id` | `401` | `404` | **`403`** | **`403`** | Allow (`200`) | `404` | `apps/api/src/routes/details.ts` (`visibleCard`, `comment.userId !== user.id`) |
| Delete comment | `DELETE /api/comments/:id` | `401` | `404` | **`403`** | **`403`** | Allow (`204`) | `404` | `apps/api/src/routes/details.ts` (`visibleCard`, `comment.userId !== user.id`) |

### 2.9 Agents View (Helicon Proxy)

`/api/agents/*` does **not** query D1 `users` or `board_members`; board roles (`owner` vs `member`) have no effect.

| Action | Endpoint | Unauth | Signed-in user ≠ `HELICON_OWNER_EMAIL` (even if Tact board `owner`) | Signed-in user = `HELICON_OWNER_EMAIL` (configured) | Any signed-in user when `HELICON_TOKEN` or `HELICON_OWNER_EMAIL` is unset/blank | Enforcing File(s) |
| --- | --- | --- | --- | --- | --- | --- |
| Load Helicon overview (tasks, crew, quotas) | `GET /api/agents/overview` | `401` | **`403`** (`"Agents access is restricted."`) | Allow (`200`) | **`503`** (`"Helicon is not configured."`) | `apps/api/src/auth.ts`, `apps/api/src/routes/agents.ts` |
| Approve queued Helicon task | `POST /api/agents/tasks/:id/approve` | `401` | **`403`** (`"Agents access is restricted."`) | Allow (`204`; `403` if wrong `Content-Type`, `400` bad ID, `404`/`409` upstream) | **`503`** (`"Helicon is not configured."`) | `apps/api/src/auth.ts`, `apps/api/src/routes/agents.ts` |

---

## 3. UI vs. API Discrepancies

The table below flags every place where the web SPA (`apps/web/src/`) offers an action the API forbids/rejects, or hides/disables an action the API allows.

### 3.1 UI Offers Something the API Forbids or Rejects

| Action | What the UI Offers | What the API Enforces | Files |
| --- | --- | --- | --- |
| **Agents view (`/agents`) for non-Helicon users or unconfigured deploys** | The **Agents** link appears unconditionally in both the sidebar icon rail and expanded nav for **every** authenticated user (including board members and users on deployments without Helicon configured). Navigating to `/agents` renders the page and an enabled **Refresh** button even after a `403` or `503`. (`GET /api/me` does not expose whether the caller is `HELICON_OWNER_EMAIL` or whether Helicon is configured.) | `/api/agents/*` rejects anyone whose email does not match `HELICON_OWNER_EMAIL` with **`403 FORBIDDEN`** (`"Agents access is restricted."`), and rejects all users with **`503 INTERNAL_ERROR`** (`"Helicon is not configured."`) when `HELICON_TOKEN` or `HELICON_OWNER_EMAIL` is missing/blank. Note also that `"Helicon is not configured."` is not in `publicMessages` (`apps/web/src/lib/api.ts`), so the UI displays `"Unable to reach Tact."` on `503`. | UI: `apps/web/src/components/Sidebar.tsx`, `apps/web/src/App.tsx`, `apps/web/src/Agents.tsx`, `apps/web/src/lib/api.ts`<br>API: `apps/api/src/routes/agents.ts`, `apps/api/src/index.ts` |
| **Permanent deletion of archived cards** | **Archived items → Cards** lists every archived card returned by `GET /api/boards/:id/archived` (including cards whose parent list is also archived) and renders a **Delete** button + **Delete permanently** confirmation for every row, for both `owner` and `member`. | `DELETE /api/cards/:id` returns `403` for non-author members on active lists. It requires `lists.archived_at IS NULL` in `accessibleList` and returns **`404 NOT_FOUND`** (shown in UI as `"Item not found."`) until the parent list is restored—even though `GET /api/boards/:id/archived` returned the card and `POST /api/cards/:id/restore` succeeds on it. | UI: `apps/web/src/components/ArchiveDrawer.tsx`<br>API: `apps/api/src/routes/boards.ts` (`GET /boards/:id/archived`), `apps/api/src/routes/attachments.ts` (`DELETE /cards/:id`) |
| **Stale client role cache after concurrent demotion** *(transient)* | Board header actions (**Rename**, **Archive**, **Share board**) gate on the cached `board.role === 'owner'` from `GET /api/boards/:id`. If a co-owner demotes the current user to `member` while the board is open, those controls remain visible until the board query refetches. | `PATCH /api/boards/:id` and `POST`/`PATCH`/`DELETE /api/boards/:boardId/members*` re-check live ownership in D1 and reject the request with **`403 FORBIDDEN`** (or `404`/`409` on concurrent write race). Opening the **Share** modal itself refetches `/members` immediately (`gcTime: 0`) and recomputes `owner` from fresh server rows. | UI: `apps/web/src/App.tsx`, `apps/web/src/components/Share.tsx`<br>API: `apps/api/src/routes/boards.ts`, `apps/api/src/routes/members.ts` |

### 3.2 API Allows Something the UI Hides or Disables

| Action | What the API Allows | What the UI Hides / Restricts | Files |
| --- | --- | --- | --- |
| **Inviting a new member directly with `role: "owner"`** | `POST /api/boards/:boardId/members` accepts `{ email, role?: "owner" \| "member" }` (`AddMemberSchema`), letting an owner invite someone directly as a co-owner in one request. | The **Share board** invite form has only an email input (no role picker) and always sends `{ email }` (defaulting to `"member"`). Promoting the invitee to `"owner"` in the UI requires a second step via their row's role dropdown (`PATCH`). | API: `apps/api/src/routes/members.ts`, `packages/shared/src/index.ts` (`AddMemberSchema`)<br>UI: `apps/web/src/components/Share.tsx` |
| **Creating, viewing, editing, or deleting board labels on a board with no active cards** | `POST /api/boards/:boardId/labels`, `PATCH /api/labels/:id`, and `DELETE /api/labels/:id` are board-scoped and permitted for any active board member regardless of whether any card exists. | Label management exists only inside `CardDialog` → **Labels**, and creating a label in the UI automatically attaches it to that open card. When a board has no active cards, the UI offers no way to manage board labels. (Similarly, the board **Filter** menu only lists labels currently attached to at least one active card.) | API: `apps/api/src/routes/details.ts`<br>UI: `apps/web/src/card/Picker.tsx`, `apps/web/src/card/CardDialog.tsx`, `apps/web/src/board/FilterMenu.tsx` |
| **Approving a Helicon task when the overview snapshot is stale (>90 s) or offline** | `POST /api/agents/tasks/:id/approve` performs no snapshot-freshness check; any valid request from `HELICON_OWNER_EMAIL` is forwarded to Helicon (which returns `409` if no longer queued). | The `/agents` UI disables **Approve** whenever `offline` is true (`query.isError` or snapshot age >90 s) and requires a browser `confirm()` dialog before posting. *(Intentional client-side safety guard.)* | API: `apps/api/src/routes/agents.ts`<br>UI: `apps/web/src/Agents.tsx` |

*(Non-authorization UI omissions also exist where the API supports options the UI does not expose: custom title on `POST /api/lists/:id/copy`, creating ungrouped checklist items with `checklistId: null` via `POST /api/cards/:id/checklist`, legacy single-assignee replacement via `PATCH /api/cards/:id` `{ assigneeId }`, and no-op list bulk operations on empty/single-card lists in `BoardCanvas.tsx`.)*

---

## 4. Notable Authorization Semantics & Edge Cases

- **Collaborators (`member`) have broad destructive power on board contents:** A `member` can archive/restore lists and cards, permanently delete their own active or archived cards (with all comments, checklists, and attachments), delete board-wide labels, and delete attachments uploaded by other users (including board owners). Only board metadata (`title`/`description`), board archive/restore, and membership administration are restricted to `owner`.
- **Board `owner` cannot moderate other users' comments:** Both the API (`apps/api/src/routes/details.ts`) and UI (`apps/web/src/card/Sections.tsx`) restrict comment editing and deletion strictly to `comment.userId === user.id`. To remove another user's comment without deleting the whole card, no owner override exists.
- **Last-owner invariant is enforced at the database layer:** `keep_owner_on_leave` and `keep_owner_on_role_change` (`apps/api/migrations/0004_sharing.sql`) execute `RAISE(IGNORE)` if a `DELETE` or role `UPDATE` would leave an existing board with zero owners; `apps/api/src/routes/members.ts` translates the zero-row `RETURNING` result into `409 CONFLICT`. `Share.tsx` mirrors this by rendering a static `"Owner"` label instead of a `<select>` when only one owner exists.
- **Archived-board membership lock:** While a board is archived, `GET /api/boards?archived=true` still returns it to both `owner` and `member` (and `ArchivedBoardsModal` lists it, hiding **Restore** from members). However, because `visibleBoard()` requires `boards.archived_at IS NULL`, neither `member` nor `owner` can view or modify membership—so a `member` cannot leave an archived board (`404`) unless an `owner` restores it first.
- **Immediate revocation on member removal:** Removing a member (or leaving) immediately revokes access to the board, its children, and global search (`404` / omitted from `/api/search`), clears their `cards.assignee_id` and `card_members` assignments across active and archived cards via SQLite triggers (`clear_assignments` in `0003_card_details.sql` and `clear_card_members` in `0005_trello_parity.sql`), and preserves their `comments` and `attachments` rows with authorship intact.
- **Race-safe vs. pre-checked writes:** High-risk writes (`PATCH /api/boards/:id`, `POST /api/boards/:id/restore`, `POST`/`PATCH`/`DELETE /api/boards/:boardId/members*` for owner actions, `POST /api/boards/:boardId/lists`, `POST /api/lists/:listId/cards`, `POST /api/boards/:boardId/labels`, `POST /api/cards/:id/comments`, `DELETE /api/cards/:id`, and card assignee writes) re-verify authorization inside the SQL write statement. Other child-table mutations (see [docs/data-model.md §4.1](data-model.md#41-authorization--visibility-model)) rely on a pre-write `SELECT` check.
