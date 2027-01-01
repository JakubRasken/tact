# Tact HTTP API Reference

This reference documents every HTTP route served by the Tact Worker (`apps/api/src/index.ts`) under `/api`, along with authentication requirements, request/response shapes, validation limits, and error contracts verified directly against the route handlers (`apps/api/src/routes/*`), auth middleware (`apps/api/src/auth.ts`), session handlers (`apps/api/src/session.ts`), HTTP helpers (`apps/api/src/lib/http.ts`), and shared Zod schemas (`packages/shared/src/*`).

For database schema, triggers, and persistence invariants, see [docs/data-model.md](data-model.md). For the complete role-by-action authorization matrix and UI-vs-API discrepancies, see [docs/roles-and-permissions.md](roles-and-permissions.md).

---

## 1. Conventions, Headers & Error Format

### Base Path & Routing

- All API endpoints live under `/api`. In Wrangler (`wrangler.jsonc`), `run_worker_first: ["/api", "/api/*"]` routes API requests directly to the Hono Worker (`apps/api/src/index.ts`), while non-API paths fall through to the static SPA assets.
- Unmatched routes under `/api` or `/api/*` return `404` JSON `{ "error": { "code": "NOT_FOUND", "message": "Not found." } }`. Unmatched non-API routes that reach the Worker directly return `404` plain text `Not Found`.

### Response Headers

Applied by global middleware in `apps/api/src/index.ts` (and echoed on raw `Response` objects in `apps/api/src/routes/attachments.ts`):

| Header | Value | Scope |
| --- | --- | --- |
| `Cache-Control` | `private, no-store` | All `/api/*` responses (including errors and attachment downloads/previews) |
| `X-Content-Type-Options` | `nosniff` | All responses |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | All responses |
| `X-Frame-Options` | `DENY` | All responses |
| `Content-Security-Policy` | `frame-ancestors 'none'` | Default for all responses |
| `Content-Security-Policy` | `default-src 'none'; sandbox` | `GET /api/attachments/:id/download` |
| `Content-Security-Policy` | `default-src 'none'` | `GET /api/attachments/:id/preview` |

### Request Content-Type Rules

- **JSON write endpoints** using `readJson(c)` (`apps/api/src/lib/http.ts`) require `Content-Type: application/json` (parameters such as `; charset=utf-8` are allowed; checked case-insensitively before `;`).
  - Wrong or missing `Content-Type` returns **`415`** `{ "error": { "code": "VALIDATION_ERROR", "message": "Expected application/json." } }`.
  - Malformed JSON returns **`400`** `{ "error": { "code": "VALIDATION_ERROR", "message": "Invalid JSON body." } }`.
  - **Exception — optional empty body:** `POST /api/lists/:id/copy` and `POST /api/cards/:id/copy` call `readJson(c, true)`. An empty body (`""`) is accepted as `{}` without requiring a `Content-Type` header; a non-empty body still requires `application/json`.
  - **Exception — owner login:** `POST /api/auth/login` checks exact same-origin `Origin` and `Content-Type: application/json` manually (returning **`403`** `FORBIDDEN` `"Invalid request."` on mismatch) and caps the request body at `4096` bytes (`limitLogin` in `apps/api/src/session.ts`).
  - **Exception — agents approval:** `POST /api/agents/tasks/:id/approve` checks `Content-Type: application/json` manually and returns **`403`** `FORBIDDEN` (`"Invalid approval request."`) on mismatch, without parsing the request body.
- **Multipart upload endpoint:** `POST /api/cards/:id/attachments` expects `multipart/form-data` with a single `file` field.
- **Bodyless POST endpoints:** `POST /api/auth/logout` (requires same-origin `Origin`), `POST /api/boards/:id/restore`, `POST /api/lists/:id/restore`, `POST /api/lists/:id/archive-cards`, and `POST /api/cards/:id/restore` ignore the request body and do not require `Content-Type`.

### Standard Error Shape & Codes

Most errors are built by `apiError()` (`apps/api/src/errors.ts`) matching `ApiErrorSchema` (`packages/shared/src/index.ts`):

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid input.",
    "fields": {
      "title": ["Title is required."]
    }
  }
}
```

- `error.fields` (`Record<string, string[]>`) is included **only** for Zod validation errors (`validationError()` in `apps/api/src/lib/http.ts`). Root-level `.refine()` or `.strict()` issues are keyed under `"_"`.
- **Exception:** `PATCH /api/cards/:id` on an `expectedUpdatedAt` mismatch returns `409` with an extra top-level `current` field alongside `error` (see [Section 5](#patch-apicardsid) and [Section 9](#9-inconsistencies--discrepancy-notes)).

Defined `ApiErrorCode` values (`apps/api/src/errors.ts`):

| Code | HTTP Status(es) | Typical Usage |
| --- | --- | --- |
| `UNAUTHORIZED` | `401` | Missing/invalid/expired owner session, wrong owner password on `POST /api/auth/login`, or invalid local `DEV_USER_EMAIL` |
| `FORBIDDEN` | `403` | Non-owner board/member action, non-author comment edit/delete, non-owner `/api/agents/*`, cross-origin or non-JSON `POST /api/auth/login`, cross-origin `POST /api/auth/logout`, or invalid `Content-Type` on `/api/agents/tasks/:id/approve` |
| `NOT_FOUND` | `404` | Missing, unauthorized, or archived resource (fail-closed visibility) |
| `VALIDATION_ERROR` | `400`, `415` | Zod schema failure (`400`, with `fields`), malformed JSON (`400`), domain validation (`400`, no `fields`), missing/oversized login password (`400`), or wrong `Content-Type` (`415`, no `fields`) |
| `CONFLICT` | `409` | Optimistic card version mismatch, concurrent list/card move or sort conflict, cross-board move/copy, duplicate member invite, last-owner guard, or non-queued Helicon task |
| `FILE_TOO_LARGE` | `413` | Attachment upload exceeding `10 MiB` (`10,485,760` bytes) or body limit (`10 MiB + 32 KiB`) |
| `STORAGE_ERROR` | `503` | Missing `ATTACHMENTS` R2 binding or R2 read/write failure |
| `INTERNAL_ERROR` | `500`, `502`, `503` | Unhandled server error (`500`), `/api/me` DB error (`500`), Helicon upstream failure (`502`), or unconfigured owner login / Helicon bindings (`503`) |

*(Additionally, `POST /api/auth/login` emits **`429`** `{ "error": { "code": "RATE_LIMITED", "message": "Try again later." } }` inline in `apps/api/src/session.ts` with `Retry-After: 900`, outside the `ApiErrorCode` union in `apps/api/src/errors.ts`.)*

### Authorization & Visibility Model

- Every `/api/*` route except `POST /api/auth/login` runs `authMiddleware` first (`401` on failure).
- Board-scoped and child-scoped routes check membership in `board_members` and active archive status (`boards.archived_at IS NULL`, `lists.archived_at IS NULL`, `cards.archived_at IS NULL` via `apps/api/src/db/access.ts`), unless the endpoint explicitly operates on archived items (`GET /api/boards?archived=true`, `GET /api/boards/:id/archived`, `*/restore`, `DELETE /api/cards/:id`).
- Both nonexistent and inaccessible/archived resources return **`404`** so non-members cannot probe resource IDs.
- Roles on a board are `'owner'` and `'member'`:
  - **Owner-only:** `PATCH /api/boards/:id`, `POST /api/boards/:id/restore`, `POST /api/boards/:boardId/members`, `PATCH /api/boards/:boardId/members/:userId`, and removing *another* user via `DELETE /api/boards/:boardId/members/:userId`.
  - **Any board member:** reading boards/members/archived items, starring a board, managing lists/cards/labels/checklists/attachments, leaving a board (self-`DELETE`), creating comments, and editing/deleting their own comments.
  - **Comment author only (must still have active card access):** `PATCH /api/comments/:id`, `DELETE /api/comments/:id`.
  - **Helicon owner only (`HELICON_OWNER_EMAIL`):** all `/api/agents/*` routes.

### Route Overview

| Group | Method & Path | Auth / Role | Success |
| --- | --- | --- | --- |
| **Auth** | `POST /api/auth/login` | Public (same-origin JSON; owner password) | `204` |
| | `POST /api/auth/logout` | Authenticated (same-origin) | `204` |
| | `GET /api/me` | Authenticated | `200` |
| **Boards** | `GET /api/boards` | Authenticated | `200` |
| | `POST /api/boards` | Authenticated | `201` |
| | `POST /api/imports/trello` | Authenticated | `201` / `200` |
| | `GET /api/boards/:id` | Active board member | `200` |
| | `PATCH /api/boards/:id` | Active board owner | `200` / `204` |
| | `PATCH /api/boards/:id/star` | Active board member | `200` |
| | `POST /api/boards/:id/restore` | Archived board owner | `200` |
| | `GET /api/boards/:id/archived` | Active board member | `200` |
| | `GET /api/boards/:boardId/members` | Active board member | `200` |
| | `POST /api/boards/:boardId/members` | Active board owner | `201` |
| | `PATCH /api/boards/:boardId/members/:userId` | Active board owner | `204` |
| | `DELETE /api/boards/:boardId/members/:userId` | Active board owner, or self | `204` |
| | `POST /api/boards/:boardId/labels` | Active board member | `201` |
| | `PATCH /api/labels/:id` | Active board member | `200` |
| | `DELETE /api/labels/:id` | Active board member | `204` |
| **Lists** | `POST /api/boards/:boardId/lists` | Active board member | `201` |
| | `PATCH /api/lists/:id` | Active board member (active list) | `200` / `204` |
| | `PATCH /api/lists/:id/move` | Active board member (active list) | `200` |
| | `POST /api/lists/:id/restore` | Active board member (archived list) | `200` |
| | `POST /api/lists/:id/copy` | Active board member (active list) | `201` |
| | `POST /api/lists/:id/sort` | Active board member (active list) | `204` |
| | `POST /api/lists/:id/move-cards` | Active board member (active source & target) | `204` |
| | `POST /api/lists/:id/archive-cards` | Active board member (active list) | `204` |
| **Cards** | `POST /api/lists/:listId/cards` | Active board member (active list) | `201` |
| | `GET /api/cards/:id` | Active board member (active card) | `200` |
| | `PATCH /api/cards/:id` | Active board member (active card) | `200` / `204` |
| | `PATCH /api/cards/:id/move` | Active board member (active card & target list) | `200` |
| | `POST /api/cards/:id/restore` | Active board member (archived card) | `200` |
| | `POST /api/cards/:id/copy` | Active board member (active card & target list) | `201` |
| | `DELETE /api/cards/:id` | Active board member (active list; active or archived card) | `204` |
| | `GET /api/search` | Authenticated | `200` |
| | `PUT /api/cards/:cardId/members/:userId` | Active board member (active card) | `204` |
| | `DELETE /api/cards/:cardId/members/:userId` | Active board member (active card) | `204` |
| | `PUT /api/cards/:cardId/labels/:labelId` | Active board member (active card) | `204` |
| | `DELETE /api/cards/:cardId/labels/:labelId` | Active board member (active card) | `204` |
| | `POST /api/cards/:id/checklists` | Active board member (active card) | `201` |
| | `PATCH /api/checklists/:id` | Active board member (active card) | `200` |
| | `DELETE /api/checklists/:id` | Active board member (active card) | `204` |
| | `POST /api/cards/:id/checklist` | Active board member (active card) | `201` |
| | `PATCH /api/checklist/:id` | Active board member (active card) | `200` |
| | `DELETE /api/checklist/:id` | Active board member (active card) | `204` |
| | `POST /api/cards/:id/attachments` | Active board member (active card) | `201` |
| | `GET /api/attachments/:id/download` | Active board member (active card) | `200` |
| | `GET /api/attachments/:id/preview` | Active board member (active card; safe image) | `200` |
| | `DELETE /api/attachments/:id` | Board owner or current member who uploaded the file (active card) | `204` |
| **Comments** | `POST /api/cards/:id/comments` | Active board member (active card) | `201` |
| | `PATCH /api/comments/:id` | Comment author (active card access) | `200` |
| | `DELETE /api/comments/:id` | Comment author (active card access) | `204` |
| **Agents** | `GET /api/agents/overview` | `HELICON_OWNER_EMAIL` | `200` |
| | `POST /api/agents/tasks/:id/approve` | `HELICON_OWNER_EMAIL` | `204` |

---

## 2. Auth

Implemented in `apps/api/src/auth.ts`, `apps/api/src/session.ts`, and `apps/api/src/index.ts`.

### Authentication Mechanism (`authMiddleware`)

Applied to all `/api/*` routes except `POST /api/auth/login`. Static SPA assets (`/`, `/boards/*`, `/agents`) are served publicly by Workers Static Assets; the SPA triggers the **Sign in** screen when any `/api/*` request returns `401`.

1. **Local development mode:** Active **only** when `env.APP_ENV === 'development'` **and** the request URL hostname (with IPv6 brackets stripped) is one of `localhost`, `127.0.0.1`, `::1`, or `0:0:0:0:0:0:0:1`.
   - Reads `env.DEV_USER_EMAIL` (trimmed). All client-supplied identity headers are ignored.
   - Fails with `401` if `DEV_USER_EMAIL` is missing or empty.
2. **Production / non-loopback mode (fail-closed):**
   - Calls `sessionEmail()` (`apps/api/src/session.ts`), which requires a valid `__Host-tact` cookie (64 lowercase hex characters) whose SHA-256 digest of `JSON.stringify([OWNER_EMAIL, OWNER_PASSWORD_HASH, token])` matches an unexpired row (`expires > now`) in D1 `owner_sessions`.
   - Sessions have a fixed 12-hour (`43200` s) lifetime with no sliding renewal. Changing `OWNER_EMAIL` or rotating `OWNER_PASSWORD_HASH` immediately invalidates all existing sessions.
   - Cloudflare Access headers are not read and cannot supply an identity.
3. **Email normalization & validation:** The resolved email is trimmed, lowercased, and validated with `UserSchema.shape.email` (`z.string().email()`).
4. **Failure response:** Any failure at steps 1–3 returns **`401`** `{ "error": { "code": "UNAUTHORIZED", "message": "Authentication required." } }` with `Cache-Control: private, no-store` and no `Set-Cookie`.

> Most route handlers call `getOrCreateUser(db, email)` (`apps/api/src/db/users.ts`), which auto-provisions a row in `users` on first use. `/api/agents/*` does not query D1 or create a `users` row.

### `POST /api/auth/login`

Authenticates the single configured owner (`OWNER_EMAIL`) against `OWNER_PASSWORD_HASH` (PBKDF2-SHA256, 100,000 iterations + HMAC-SHA256 over `"tact-owner-v1"`) and issues a 12-hour D1-backed session cookie. Mounted before `authMiddleware`.

- **Auth:** Public (unauthenticated).
- **Headers & limits:**
  - Request body capped at `4096` bytes (`limitLogin`).
  - `Origin` header must exactly equal the request URL origin, and `Content-Type` must be `application/json` (optional `;` parameters allowed, case-insensitive) → else `403`.
- **Rate limits (`login_limits` in D1, 15-minute / `900` s window):**
  - Maximum `5` attempts per `CF-Connecting-IP` (or `'unknown'`) and `30` attempts globally (`owner` bucket). Expired buckets are pruned before reserving an attempt.
- **Request body:**
  ```json
  { "password": "your-owner-password" }
  ```
  - `password` (string, required) — non-empty, max `512` characters.
- **Response `204 No Content`:** Empty body; sets `Set-Cookie: __Host-tact=<64-hex-token>; Max-Age=43200; Path=/; HttpOnly; Secure; SameSite=Strict` and stores the session digest in `owner_sessions` (pruning expired sessions first).
- **Errors:**
  - `400 VALIDATION_ERROR` — `"Enter a password."` (missing, non-string, empty, or >512 chars, or invalid JSON)
  - `401 UNAUTHORIZED` — `"Invalid password."`
  - `403 FORBIDDEN` — `"Invalid request."` (origin or `Content-Type` mismatch)
  - `413` — Request body exceeds `4096` bytes (Hono `bodyLimit`)
  - `429 RATE_LIMITED` — `"Try again later."` with header `Retry-After: 900`
  - `503 INTERNAL_ERROR` — `"Login unavailable."` (`OWNER_EMAIL` or `OWNER_PASSWORD_HASH` missing or malformed)

### `POST /api/auth/logout`

Revokes the current session in D1 `owner_sessions` and expires the `__Host-tact` cookie. Mounted after `authMiddleware`.

- **Auth:** Authenticated.
- **Headers:** `Origin` header must exactly equal the request URL origin → else `403`.
- **Request body:** None (ignored).
- **Response `204 No Content`:** Empty body; sets `Set-Cookie: __Host-tact=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`.
- **Errors:**
  - `401 UNAUTHORIZED` — `"Authentication required."`
  - `403 FORBIDDEN` — `"Invalid request."` (origin mismatch)

### `GET /api/me`

Returns (and auto-provisions if needed) the caller's user record. When unauthenticated (including after logout or 12-hour session expiry), returns `401 UNAUTHORIZED` with `Cache-Control: private, no-store` and no `Set-Cookie`.

- **Auth:** Any authenticated user.
- **Response `200 OK`:** `User` (`UserSchema`):
  ```json
  {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "email": "user@example.com",
    "createdAt": "2026-01-01T00:00:00.000Z"
  }
  ```
- **Errors:**
  - `401 UNAUTHORIZED` — `"Authentication required."`
  - `500 INTERNAL_ERROR` — `"Unable to load account."` (explicit `try/catch` in `apps/api/src/index.ts`).

---

## 3. Boards

Implemented in `apps/api/src/routes/boards.ts`, `apps/api/src/routes/members.ts`, and `apps/api/src/routes/details.ts` (labels).

### `GET /api/boards`

Lists boards where the caller is a member, ordered by `starred DESC, boards.created_at ASC`.

- **Auth:** Any authenticated user.
- **Query parameters:**
  - `archived` (optional string) — Only exact value `true` returns archived boards (`boards.archived_at IS NOT NULL`); omitted or any other value returns active boards (`boards.archived_at IS NULL`).
- **Response `200 OK`:** `Board[]` (always includes `description` and `starred`):
  ```json
  [
    {
      "id": "uuid",
      "title": "Roadmap",
      "description": "",
      "role": "owner",
      "starred": true
    }
  ]
  ```
- **Errors:** `401 UNAUTHORIZED`.

### `POST /api/boards`

Creates a new board and atomically adds the caller as `'owner'`.

- **Auth:** Any authenticated user.
- **Request body (`CreateBoardInputSchema`, non-strict):**
  - `title` (string, required) — trimmed, 1–200 chars (`"Title is required."` / `"Title must be 200 characters or fewer."`).
  - `description` (string, optional, default `""`) — max 20,000 chars (`"Description must be 20000 characters or fewer."`), not trimmed.
- **Response `201 Created`:** `Board` (`id`, `title`, `role: "owner"`, and `description` **only when non-empty**; `starred` is omitted):
  ```json
  {
    "id": "uuid",
    "title": "Roadmap",
    "role": "owner",
    "description": "Q1 goals"
  }
  ```
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `415 VALIDATION_ERROR`.

### `POST /api/imports/trello`

Imports a single Trello board JSON export into a new Tact board owned by the caller. Implemented in `apps/api/src/routes/trello.ts`.

- **Auth:** Any authenticated user.
- **Request limits:** Requires `Content-Type: application/json`, body capped at `8 MiB` (`8,388,608` bytes; returns `413 VALIDATION_ERROR` `"Trello export exceeds 8 MiB."` if exceeded). Does not apply the standard 100-item array cap.
- **Idempotency:** Board ID is deterministically derived from `['trello', user.id, trelloBoard.id]` (`trello-<sha256>`). Repeat imports for the same account and Trello board ID return `200 OK` `{ "id": "trello-...", "archived": false, "created": false }` without modifying the existing board.
- **Mapping:**
  - **Board / lists / cards:** Preserves `closed` archive states (`archived_at`), `board.starred`, `board.desc`, `card.desc`, `card.start` (`startDate`, UTC calendar day), `card.due` (`dueDate`, UTC calendar day), `card.dueComplete` (`completed`), and `card.cover.color` (`coverColor`). Sorts lists and per-list cards by Trello `pos` and assigns `1024`-step Tact positions (`POSITION_STEP`).
  - **Labels:** Preserves all distinct Trello label IDs (including duplicate label names) from `board.labels` and inline `card.labels`; normalizes `_light`/`_dark` shades to Trello base hex colors and falls back to `#6b778c` for colorless/unrecognized values (unnamed labels fall back to trimmed color name or `'Unlabeled'`).
  - **Checklists:** Preserves checklist and item `pos` ordering (per-card 1-based positions) and `complete`/`incomplete` state.
  - **URL attachments:** Safe `http:`/`https:` non-upload attachments (`isUpload: false`) are appended to `cards.description` under `### Attached links` as Markdown links within the 20,000-character description limit.
  - **Comments:** `actions` entries with `type: "commentCard"` matching an imported card are inserted into `comments` under the importing account with the Trello author name prefixed, preserving UTC `createdAt` and `updatedAt` (`data.dateLastEdited`), truncating above 5,000 characters with a warning.
  - **Explicitly omitted (counted in `summary.omitted` and listed in `warnings`):** Unmatched Trello members and card/checklist assignees (no emails in Trello JSON), uploaded file attachments (`isUpload: true`) and card cover images (no file bytes in Trello JSON), non-`http(s)` or overflowing URL attachments, `customFields` and `customFieldItems`, checklist item `due` dates, comments on deleted/missing cards, and non-comment activity `actions` (plus a warning when `actions.length >= 1000` for Trello's export cap).
- **Response `201 Created`:** `TrelloImportResult`:
  ```json
  {
    "id": "trello-<sha256>",
    "archived": false,
    "created": true,
    "summary": {
      "imported": {
        "lists": 2,
        "archivedLists": 1,
        "cards": 3,
        "archivedCards": 1,
        "labels": 2,
        "checklists": 1,
        "checklistItems": 2,
        "comments": 1,
        "urlAttachments": 1
      },
      "omitted": {
        "members": 2,
        "cardAssignments": 2,
        "uploadedAttachments": 1,
        "urlAttachments": 0,
        "coverImages": 0,
        "customFields": 1,
        "customFieldValues": 1,
        "checklistItemDueDates": 0,
        "checklistItemAssignees": 0,
        "orphanedComments": 0,
        "truncatedComments": 0,
        "activityActions": 3
      }
    },
    "warnings": [
      "2 Trello members and 2 card assignments were not imported (Trello exports do not include email addresses)."
    ]
  }
  ```
- **Response `200 OK` (repeat import):** `{ "id": "trello-<sha256>", "archived": false, "created": false }`.
- **Errors:** `400 VALIDATION_ERROR` (`"Invalid or incomplete Trello board export."` or `"Invalid JSON body."`), `401 UNAUTHORIZED`, `413 VALIDATION_ERROR` (`"Trello export exceeds 8 MiB."`), `415 VALIDATION_ERROR`.

### `GET /api/boards/:id`

Returns an active board with its active lists (ordered by `position ASC, id ASC`) and active cards (ordered by `position ASC, id ASC`), including card badges and assignees.

- **Auth:** Member (`owner` or `member`) of the active board.
- **Response `200 OK`:** `BoardDetail` (`BoardDetailSchema`):
  ```json
  {
    "id": "uuid",
    "title": "Roadmap",
    "description": "",
    "role": "owner",
    "starred": false,
    "lists": [
      {
        "id": "uuid",
        "boardId": "uuid",
        "title": "Todo",
        "position": 1024,
        "cards": [
          {
            "updatedAt": "2026-01-01T00:00:00.000Z",
            "id": "uuid",
            "listId": "uuid",
            "title": "Ship API docs",
            "description": "",
            "completed": false,
            "position": 1024,
            "startDate": null,
            "dueDate": "2026-01-15",
            "assigneeId": "uuid",
            "assigneeIds": ["uuid"],
            "coverColor": null,
            "coverAttachmentId": null,
            "badges": {
              "labels": [{ "id": "uuid", "boardId": "uuid", "name": "Docs", "color": "#2f855a" }],
              "assigneeEmail": "user@example.com",
              "assignees": [{ "id": "uuid", "email": "user@example.com" }],
              "total": 3,
              "done": 1,
              "comments": 2,
              "attachments": 1
            }
          }
        ]
      }
    ]
  }
  ```
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Board not found."`).

### `PATCH /api/boards/:id`

Updates an active board's `title` / `description`, or archives the board.

- **Auth:** `owner` of the active board (ownership and active state are re-checked inside the SQL `UPDATE`).
- **Request body (`UpdateBoardInputSchema`, non-strict):** At least one of `title`, `description`, or `archived: true` must be provided (else `400` with `fields._: ["Provide a title, description, or set archived to true."]`).
  - `title` (string, optional) — trimmed, 1–200 chars.
  - `description` (string, optional) — max 20,000 chars.
  - `archived` (literal `true`, optional) — when `true`, archives the board and ignores `title`/`description`.
- **Response:**
  - When `archived: true`: **`204 No Content`** (empty body).
  - Otherwise: **`200 OK`** with `Board` (`id`, `title`, `role`, and `description` **only when non-empty**; `starred` is omitted).
- **Errors:**
  - `400 VALIDATION_ERROR` (validated before board lookup)
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Only the owner can modify this board."`)
  - `404 NOT_FOUND` (`"Board not found."`, or `"Not found."` if ownership/archive state changed concurrently before `UPDATE`)
  - `415 VALIDATION_ERROR`

### `PATCH /api/boards/:id/star`

Sets the calling user's per-board `starred` preference on an active board.

- **Auth:** Any member of the active board.
- **Request body (`StarBoardSchema`, `.strict()`):**
  - `starred` (boolean, required).
- **Response `200 OK`:** `{ "id": "<boardId>", "starred": true }`.
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Board not found."`), `415 VALIDATION_ERROR`.

### `POST /api/boards/:id/restore`

Restores an archived board (`boards.archived_at = NULL`). Individually archived child lists/cards remain archived.

- **Auth:** `owner` of the archived board (re-checked inside the SQL `UPDATE`).
- **Request body:** None (ignored).
- **Response `200 OK`:** `{ "id": "uuid", "title": "Roadmap", "role": "owner" }` (`description` and `starred` are omitted).
- **Errors:**
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Only the owner can restore this board."`)
  - `404 NOT_FOUND` (`"Board not found."`, or `"Not found."` on concurrent state/ownership change)

### `GET /api/boards/:id/archived`

Lists archived lists and archived cards belonging to an active board, ordered by `archived_at DESC`.

- **Auth:** Any member of the active board.
- **Response `200 OK`:** `ArchivedItems`:
  ```json
  {
    "lists": [
      { "id": "uuid", "boardId": "uuid", "title": "Old list", "position": 2048 }
    ],
    "cards": [
      {
        "updatedAt": "2026-01-01T00:00:00.000Z",
        "id": "uuid",
        "listId": "uuid",
        "listTitle": "Todo",
        "title": "Archived card",
        "description": "",
        "completed": false,
        "position": 1024,
        "startDate": null,
        "dueDate": null,
        "assigneeId": null,
        "coverColor": null,
        "coverAttachmentId": null
      }
    ]
  }
  ```
  - Cards returned here include archived cards whose parent list is also archived (note: those cannot be permanently deleted via `DELETE /api/cards/:id` until the list is restored).
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Board not found."`).

---

### Board Members (`apps/api/src/routes/members.ts`)

#### `GET /api/boards/:boardId/members`

Lists all members of an active board ordered by `email ASC`.

- **Auth:** Any member of the active board.
- **Response `200 OK`:** `BoardMember[]`:
  ```json
  [{ "id": "uuid", "email": "owner@example.com", "role": "owner" }]
  ```
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`).

#### `POST /api/boards/:boardId/members`

Adds an existing or new user (auto-created in `users` by email) to an active board.

- **Auth:** `owner` of the active board (checked before body parsing and re-checked inside `INSERT`).
- **Request body (`AddMemberSchema`, `.strict()`):**
  - `email` (string, required) — trimmed, lowercased, max 254 chars, valid email format.
  - `role` (`"owner" | "member"`, optional, default `"member"`).
- **Response `201 Created`:** `BoardMember` (`{ "id": "uuid", "email": "...", "role": "member" }`).
- **Errors:**
  - `400 VALIDATION_ERROR`
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Only owners can manage board members."`)
  - `404 NOT_FOUND` (`"Not found."`)
  - `409 CONFLICT` (`"Membership already exists or permissions changed."`)
  - `415 VALIDATION_ERROR`

#### `PATCH /api/boards/:boardId/members/:userId`

Changes a member's role on an active board. The DB trigger `keep_owner_on_role_change` prevents demoting the board's last owner.

- **Auth:** `owner` of the active board (checked before body parsing and re-checked inside `UPDATE`).
- **Request body (`ChangeRoleSchema`, `.strict()`):**
  - `role` (`"owner" | "member"`, required).
- **Response:** **`204 No Content`**.
- **Errors:**
  - `400 VALIDATION_ERROR`
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Only owners can manage board members."`)
  - `404 NOT_FOUND` (`"Not found."` — board missing/inaccessible or target user is not a member)
  - `409 CONFLICT` (`"A board needs at least one owner."` when target's prior role was `'owner'`, or `"Board permissions changed."` when prior role was `'member'`)
  - `415 VALIDATION_ERROR`

#### `DELETE /api/boards/:boardId/members/:userId`

Removes a member from an active board (or allows a user to leave the board). DB triggers automatically clear the user's card assignments (`cards.assignee_id` and `card_members`) on that board while preserving comments and attachments. Trigger `keep_owner_on_leave` blocks removing the board's last owner.

- **Auth:** `owner` of the active board, **or** the target user themselves (`user.id === userId`).
- **Response:** **`204 No Content`**.
- **Errors:**
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Only owners can manage board members."`)
  - `404 NOT_FOUND` (`"Not found."`)
  - `409 CONFLICT` (`"A board needs at least one owner."` or `"Board permissions changed."`)

---

### Board Labels (`apps/api/src/routes/details.ts`)

#### `POST /api/boards/:boardId/labels`

Creates a colored label on an active board. Duplicate label names are allowed.

- **Auth:** Any member of the active board (checked before body parsing).
- **Request body (`LabelInputSchema`, `.strict()`):**
  - `name` (string, required) — trimmed, 1–64 chars.
  - `color` (string, required) — hex color matching `/^#[0-9a-f]{6}$/i`.
- **Response `201 Created`:** `Label`:
  ```json
  { "id": "uuid", "boardId": "uuid", "name": "Bug", "color": "#e53e3e" }
  ```
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`), `415 VALIDATION_ERROR`.

#### `PATCH /api/labels/:id`

Updates a label's `name` and/or `color` on an active board.

- **Auth:** Any member of the label's active board (checked before body parsing).
- **Request body (`LabelInputSchema.partial().refine(...)`):** At least one key required (empty object returns `400` with `fields._: ["Invalid input"]`).
  - `name` (string, optional) — trimmed, 1–64 chars.
  - `color` (string, optional) — `/^#[0-9a-f]{6}$/i`.
- **Response `200 OK`:** `Label`.
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`), `415 VALIDATION_ERROR`.

#### `DELETE /api/labels/:id`

Permanently deletes a label and cascades removal from `card_labels`.

- **Auth:** Any member of the label's active board.
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`).

---

## 4. Lists

Implemented in `apps/api/src/routes/lists.ts`. All list endpoints require membership on the list's active board (any role). Lists cannot be permanently deleted via the API.

### `POST /api/boards/:boardId/lists`

Appends a new list to an active board at `max(position) + 1024`.

- **Auth:** Any member of the active board.
- **Request body (`CreateListInputSchema`, non-strict):**
  - `title` (string, required) — trimmed, 1–200 chars.
- **Response `201 Created`:** `List`:
  ```json
  { "id": "uuid", "boardId": "uuid", "title": "Todo", "position": 1024 }
  ```
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Board not found."`), `415 VALIDATION_ERROR`.

### `PATCH /api/lists/:id`

Renames or archives an active list.

- **Auth:** Any member of the active board.
- **Request body (`UpdateListInputSchema`, non-strict):** At least one of `title` or `archived: true` required (else `400` with `fields._: ["Provide a title or set archived to true."]`).
  - `title` (string, optional) — trimmed, 1–200 chars.
  - `archived` (literal `true`, optional) — when `true`, archives the list and ignores `title`.
- **Response:**
  - When `archived: true`: **`204 No Content`**.
  - Otherwise: **`200 OK`** with `List`.
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"List not found."`), `415 VALIDATION_ERROR`.

### `PATCH /api/lists/:id/move`

Reorders an active list within its board by specifying its intended adjacent active neighbor lists.

- **Auth:** Any member of the active board.
- **Request body (`MoveListInputSchema`, non-strict):**
  - `previousListId` (`string` min length 1, or `null`, required) — ID of the active list immediately before the target slot (`null` for start of board).
  - `nextListId` (`string` min length 1, or `null`, required) — ID of the active list immediately after the target slot (`null` for end of board).
- **Behavior:** Verifies `previousListId` and `nextListId` are adjacent in the active siblings list ordered by `(position ASC, id ASC)`. Computes a midpoint position (or performs a localized rebalance via `applyRebalance()` on float64 precision exhaustion). Rejects stale board state or concurrent collisions with `409`.
- **Response `200 OK`:** `List` (with updated `position`).
- **Errors:**
  - `400 VALIDATION_ERROR`
  - `401 UNAUTHORIZED`
  - `404 NOT_FOUND` (`"List not found."`)
  - `409 CONFLICT` (`"This board changed. Try moving again."`)
  - `415 VALIDATION_ERROR`
  - `500 INTERNAL_ERROR` (if extreme floating-point exhaustion throws `RangeError` in `computePlacement`)

### `POST /api/lists/:id/restore`

Restores an archived list on an active board. Keeps its prior `position` unless another active list occupies that exact position, in which case moves to `max(position) + 1024`. Individually archived cards inside the list remain archived.

- **Auth:** Any member of the active board.
- **Request body:** None (ignored).
- **Response `200 OK`:** `List`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"List not found."`).

### `POST /api/lists/:id/copy`

Copies an active list and all of its active cards (with labels, valid board-member assignees, checklists, checklist items, dates, `completed` status, and `coverColor`) to the end of the same board (`max(position) + 1024`). Comments, attachments, and `coverAttachmentId` are not copied.

- **Auth:** Any member of the active board.
- **Request body (`CopyListInputSchema`, `.strict()`):** Optional; an empty body is accepted as `{}` without `Content-Type: application/json`.
  - `title` (string, optional) — trimmed, 1–200 chars. Defaults to `${source.title} (Copy)`.slice(0, 200).
- **Response `201 Created`:** `List` (the newly created list).
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"List not found."`), `415 VALIDATION_ERROR` (non-empty body without `application/json`).

### `POST /api/lists/:id/sort`

Sorts all active cards in an active list and reassigns positions `1024, 2048, ...` via `applyRebalance()`. No-op (`204`) if the list has 0 or 1 active cards.

- **Auth:** Any member of the active board.
- **Request body (`SortListInputSchema`, `.strict()`):**
  - `by` (enum, required):
    - `"dueDate"` — soonest ISO date first; cards without `dueDate` placed last (preserving relative `position`).
    - `"title"` — `localeCompare(..., undefined, { sensitivity: 'base' })`.
    - `"newest"` — `createdAt` descending.
    - `"oldest"` — `createdAt` ascending.
- **Response:** **`204 No Content`**.
- **Errors:**
  - `400 VALIDATION_ERROR`
  - `401 UNAUTHORIZED`
  - `404 NOT_FOUND` (`"List not found."`)
  - `409 CONFLICT` (`"List changed. Try sorting again."`)
  - `415 VALIDATION_ERROR`

### `POST /api/lists/:id/move-cards`

Moves all active cards from an active source list to the end of an active target list on the **same board**, preserving their order. No-op (`204`) if `targetListId === id`.

- **Auth:** Any member of the active board.
- **Request body (`MoveListCardsInputSchema`, `.strict()`):**
  - `targetListId` (string, min length 1, required).
- **Response:** **`204 No Content`**.
- **Errors:**
  - `400 VALIDATION_ERROR`
  - `401 UNAUTHORIZED`
  - `404 NOT_FOUND` (`"List not found."` or `"Target list not found."`)
  - `409 CONFLICT` (`"Cards cannot be moved across boards."`)
  - `415 VALIDATION_ERROR`

### `POST /api/lists/:id/archive-cards`

Archives all active cards in an active list.

- **Auth:** Any member of the active board.
- **Request body:** None (ignored).
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"List not found."`).

---

## 5. Cards

Implemented across `apps/api/src/routes/cards.ts`, `apps/api/src/routes/details.ts` (card labels, checklists), `apps/api/src/routes/attachments.ts` (attachments and permanent card delete), and `apps/api/src/routes/search.ts`.

### `POST /api/lists/:listId/cards`

Appends a new card to an active list at `max(position) + 1024`.

- **Auth:** Any member of the active board.
- **Request body (`CreateCardInputSchema`, `.strict()`):**
  - `title` (string, required) — trimmed, 1–200 chars.
  - `description` (string, optional, default `""`) — max 20,000 chars.
- **Response `201 Created`:** Bare `Card` (`toCard()`, without `assigneeIds` or `badges`):
  ```json
  {
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "id": "uuid",
    "listId": "uuid",
    "title": "Write API reference",
    "description": "",
    "completed": false,
    "position": 1024,
    "startDate": null,
    "dueDate": null,
    "assigneeId": null,
    "coverColor": null,
    "coverAttachmentId": null
  }
  ```
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"List not found."`), `415 VALIDATION_ERROR`.

### `GET /api/cards/:id`

Returns full card details, including board members, assignees, labels, checklist groups/items, comments (`createdAt DESC`), and attachments (`createdAt DESC`).

- **Auth:** Any member of the active board (active list and active card).
- **Response `200 OK`:** `CardDetail` (bare `Card` fields plus):
  ```json
  {
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "id": "uuid",
    "listId": "uuid",
    "title": "Write API reference",
    "description": "Details...",
    "completed": false,
    "position": 1024,
    "startDate": "2026-01-02",
    "dueDate": "2026-01-10",
    "assigneeId": "uuid",
    "coverColor": "#2b6cb0",
    "coverAttachmentId": null,
    "members": [{ "id": "uuid", "email": "owner@example.com" }],
    "assigneeIds": ["uuid"],
    "availableLabels": [{ "id": "uuid", "boardId": "uuid", "name": "Docs", "color": "#2f855a" }],
    "labels": [{ "id": "uuid", "boardId": "uuid", "name": "Docs", "color": "#2f855a" }],
    "checklists": [{ "id": "uuid", "cardId": "uuid", "title": "Tasks", "position": 1 }],
    "checklist": [{ "id": "uuid", "cardId": "uuid", "checklistId": "uuid", "title": "Verify routes", "completed": true, "position": 1 }],
    "comments": [{ "id": "uuid", "cardId": "uuid", "userId": "uuid", "email": "owner@example.com", "body": "Looks good", "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": null }],
    "attachments": [{ "id": "uuid", "cardId": "uuid", "userId": "uuid", "filename": "diagram.png", "contentType": "image/png", "size": 12345, "createdAt": "2026-01-01T00:00:00.000Z" }]
  }
  ```
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Card not found."`).

### `PATCH /api/cards/:id`

Updates editable fields on an active card, or archives it. Supports optional optimistic concurrency via `expectedUpdatedAt` and advances `updatedAt` monotonically (`+0.001s` minimum step).

- **Auth:** Any member of the active board (active card).
- **Request body (`UpdateCardInputSchema`, `.strict()`):** Must include at least one key other than `expectedUpdatedAt` (else `400` with `fields._: ["No changes supplied."]`).
  - `expectedUpdatedAt` (ISO-8601 UTC datetime `z.iso.datetime()`, optional) — if provided and current `cards.updated_at !== expectedUpdatedAt`, fails with `409`.
  - `title` (string, optional) — trimmed, 1–200 chars.
  - `description` (string, optional) — max 20,000 chars.
  - `completed` (boolean, optional).
  - `assigneeId` (UUID or `null`, optional) — **legacy single-assignee field**: when set to a UUID, verifies board membership atomically and **replaces all** `card_members` rows with that user; when `null`, clears all `card_members` rows.
  - `startDate` (`YYYY-MM-DD` via `z.iso.date()`, or `null`, optional).
  - `dueDate` (`YYYY-MM-DD` via `z.iso.date()`, or `null`, optional). No `startDate <= dueDate` check is enforced.
  - `coverColor` (`/^#[0-9a-f]{6}$/i`, or `null`, optional).
  - `coverAttachmentId` (string min length 1, or `null`, optional) — must belong to this card and have a `contentType` in `SAFE_IMAGE_TYPES` (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`). Setting both `coverColor` and `coverAttachmentId` is permitted by the API.
  - `archived` (literal `true`, optional) — when `true`, archives the card (honoring `expectedUpdatedAt`) and ignores all other fields.
- **Response:**
  - When `archived: true`: **`204 No Content`**.
  - Otherwise: **`200 OK`** with bare `Card` (`toCard()`).
- **Errors:**
  - `400 VALIDATION_ERROR`:
    - Schema error (with `fields`)
    - `"Choose an attachment on this card."` (no `fields`)
    - `"Cover attachments must be images."` (no `fields`)
    - `"Choose a member of this board."` (no `fields`, when `assigneeId` is not a member of the board)
  - `401 UNAUTHORIZED`
  - `404 NOT_FOUND` (`"Card not found."`)
  - `409 CONFLICT` — **Non-standard envelope** including sibling `current`:
    ```json
    {
      "error": {
        "code": "CONFLICT",
        "message": "Card changed. Review the latest version."
      },
      "current": { "...Card..." }
    }
    ```
  - `415 VALIDATION_ERROR`

### `PATCH /api/cards/:id/move`

Moves an active card within its list or to another active list on the **same board**, positioned between `previousCardId` and `nextCardId`.

- **Auth:** Any member of the active board.
- **Request body (`MoveCardInputSchema`, non-strict):**
  - `listId` (string, min length 1, required) — destination active list ID (must be on the same board).
  - `previousCardId` (string min length 1, or `null`, required).
  - `nextCardId` (string min length 1, or `null`, required).
- **Response `200 OK`:** Bare `Card` (`toCard()`).
- **Errors:**
  - `400 VALIDATION_ERROR`
  - `401 UNAUTHORIZED`
  - `404 NOT_FOUND` (`"Card not found."` or `"Target list not found."`)
  - `409 CONFLICT` (`"Cards cannot be moved across boards."` or `"This board changed. Try moving again."`)
  - `415 VALIDATION_ERROR`
  - `500 INTERNAL_ERROR` (if extreme floating-point exhaustion throws `RangeError` in `computePlacement`)

### `POST /api/cards/:id/restore`

Restores an archived card on an active board. If the card's parent list is also archived, atomically restores the parent list too (both with position-collision bumps to `max(position) + 1024` if their original slot is occupied).

- **Auth:** Any member of the active board.
- **Request body:** None (ignored).
- **Response `200 OK`:** Bare `Card` (`toCard()`).
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Card not found."`).

### `POST /api/cards/:id/copy`

Copies an active card (with description, dates, `coverColor`, labels, valid board-member assignees, checklists, and checklist items) to the end of `listId` (defaulting to the source card's list) on the **same board**. Resets `completed` to `false` and `coverAttachmentId` to `null`; omits comments and attachments.

- **Auth:** Any member of the active board.
- **Request body (`CopyCardInputSchema`, `.strict()`):** Optional; an empty body is accepted as `{}` without `Content-Type: application/json`.
  - `title` (string, optional) — trimmed, 1–200 chars. Defaults to `${card.title} (Copy)`.slice(0, 200).
  - `listId` (string, min length 1, optional) — target active list ID on the same board.
- **Response `201 Created`:** Bare `Card` (`toCard()`).
- **Errors:**
  - `400 VALIDATION_ERROR`
  - `401 UNAUTHORIZED`
  - `404 NOT_FOUND` (`"Card not found."` or `"Target list not found."`)
  - `409 CONFLICT` (`"Cards cannot be copied across boards."`)
  - `415 VALIDATION_ERROR` (non-empty body without `application/json`)

### `DELETE /api/cards/:id`

Permanently deletes an **active or archived** card, provided both its parent board **and parent list** are active (`boards.archived_at IS NULL` and `lists.archived_at IS NULL`). Cascades to `card_members`, `card_labels`, `checklists`, `checklist_items`, `comments`, and `attachments`, and triggers R2 cleanup for deleted attachment objects. Implemented in `apps/api/src/routes/attachments.ts`.

- **Auth:** Any member of the active board.
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."` — including when the card's parent list is archived).

### `GET /api/search`

Searches active cards' `title` and `description` across all active lists on all active boards where the caller is a member. Implemented in `apps/api/src/routes/search.ts`.

- **Auth:** Any authenticated user.
- **Query parameters (`SearchQuerySchema`, non-strict):**
  - `q` (string, required) — validated with `TitleSchema` (trimmed, 1–200 chars; failure messages literally say `"Title is required."` / `"Title must be 200 characters or fewer."`). Matches literally (including `%`, `_`, `\`) with case-folding for ASCII and Czech diacritics (`áčďéěíňóřšťúůýž`).
  - `offset` (integer >= 0, optional, default `0`) — coerced from query string (`z.coerce.number().int().nonnegative().default(0)`).
- **Pagination & ordering:** Page size is `50`, ordered by `boards.title ASC, boards.id ASC, lists.position ASC, cards.position ASC, cards.id ASC`.
- **Response `200 OK`:** `SearchPage`:
  ```json
  {
    "results": [
      {
        "id": "uuid",
        "title": "Write API reference",
        "boardId": "uuid",
        "boardTitle": "Roadmap",
        "listTitle": "Doing"
      }
    ],
    "nextOffset": 50
  }
  ```
  (`nextOffset` is `null` when no more results exist.)
- **Errors:** `400 VALIDATION_ERROR` (with `fields`), `401 UNAUTHORIZED`.

---

### Card Members (`apps/api/src/routes/cards.ts`)

#### `PUT /api/cards/:cardId/members/:userId`

Assigns a board member to an active card (idempotent). Syncs legacy `cards.assignee_id` to an arbitrary (`LIMIT 1`) assigned board member and updates `cards.updated_at`.

- **Auth:** Any member of the active board (active card).
- **Request body:** None.
- **Response:** **`204 No Content`**.
- **Errors:**
  - `400 VALIDATION_ERROR` (`"Choose a member of this board."`, no `fields` — also returned if card/list/board is archived concurrently during the batch)
  - `401 UNAUTHORIZED`
  - `404 NOT_FOUND` (`"Card not found."`)

#### `DELETE /api/cards/:cardId/members/:userId`

Unassigns a user from an active card (idempotent; succeeds with `204` even if the user was not assigned). Syncs legacy `cards.assignee_id` to a remaining assigned board member (or `null`) and updates `cards.updated_at`.

- **Auth:** Any member of the active board (active card).
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Card not found."`).

---

### Card Labels (`apps/api/src/routes/details.ts`)

#### `PUT /api/cards/:cardId/labels/:labelId`

Attaches a board label to an active card on the same board (idempotent via `ON CONFLICT DO NOTHING`).

- **Auth:** Any member of the active board (active card).
- **Request body:** None.
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."` — card missing/inaccessible or label not on the card's board).

#### `DELETE /api/cards/:cardId/labels/:labelId`

Detaches a board label from an active card (idempotent).

- **Auth:** Any member of the active board (active card).
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`).

---

### Card Checklists & Checklist Items (`apps/api/src/routes/details.ts`)

#### `POST /api/cards/:id/checklists`

Creates a named checklist group on an active card with append-only 1-based integer `position`.

- **Auth:** Any member of the active board (active card; checked before body parsing).
- **Request body (`ChecklistGroupInputSchema`, `.strict()`):**
  - `title` (string, required) — trimmed, 1–200 chars.
- **Response `201 Created`:** `ChecklistGroup`:
  ```json
  { "id": "uuid", "cardId": "uuid", "title": "Release steps", "position": 1 }
  ```
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`), `415 VALIDATION_ERROR`.

#### `PATCH /api/checklists/:id`

Renames a checklist group on an active card.

- **Auth:** Any member of the active board (checked before body parsing).
- **Request body (`ChecklistGroupInputSchema`, `.strict()`):**
  - `title` (string, required) — trimmed, 1–200 chars.
- **Response `200 OK`:** `ChecklistGroup`.
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`), `415 VALIDATION_ERROR`.

#### `DELETE /api/checklists/:id`

Permanently deletes a checklist group and cascades to its `checklist_items`.

- **Auth:** Any member of the active board (active card).
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`).

#### `POST /api/cards/:id/checklist`

Adds a checklist item to an active card (either inside a checklist group or ungrouped with `checklistId: null`). `position` increments per `card_id`.

- **Auth:** Any member of the active board (active card; checked before body parsing).
- **Request body (`ChecklistInputSchema`, `.strict()`):**
  - `title` (string, required) — trimmed, 1–200 chars.
  - `checklistId` (string min length 1, or `null`, optional, default `null`) — if non-null, must belong to this `cardId` (else `404`).
- **Response `201 Created`:** `ChecklistItem`:
  ```json
  {
    "id": "uuid",
    "cardId": "uuid",
    "checklistId": "uuid",
    "title": "Verify routes",
    "completed": false,
    "position": 1
  }
  ```
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`), `415 VALIDATION_ERROR`.

#### `PATCH /api/checklist/:id`

Updates a checklist item's `title` and/or `completed` flag.

- **Auth:** Any member of the active board (active card; checked before body parsing).
- **Request body (`ChecklistUpdateSchema`, `.strict()`):** At least one key required (empty object returns `400` with `fields._: ["Invalid input"]`).
  - `title` (string, optional) — trimmed, 1–200 chars.
  - `completed` (boolean, optional).
- **Response `200 OK`:** `ChecklistItem`.
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`), `415 VALIDATION_ERROR`.

#### `DELETE /api/checklist/:id`

Permanently deletes a checklist item.

- **Auth:** Any member of the active board (active card).
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`).

---

### Card Attachments (`apps/api/src/routes/attachments.ts`)

#### `POST /api/cards/:id/attachments`

Uploads a file to R2 (`ATTACHMENTS`) and records metadata in D1. Triggers asynchronous (or fallback synchronous) drain of `pending_file_deletes`.

- **Auth:** Any member of the active board (active card).
- **Request body:** `multipart/form-data` with **exactly one** `file` field (`File`).
- **Limits & normalization:**
  - Total HTTP body limit (`bodyLimit` middleware): `10,518,528` bytes (`MAX_ATTACHMENT_BYTES + 32768`, i.e. `10 MiB + 32 KiB`).
  - File size limit: `MAX_ATTACHMENT_BYTES = 10,485,760` bytes (`10 MiB`).
  - Filename sanitization (`safeName`): NFKC normalized, basename only, control/format chars (`\p{Cc}`, `\p{Cf}`) and `<>:"|?*` replaced with `_`, leading/trailing dots & whitespace stripped, capped at 160 code points, fallback `'attachment'`.
  - MIME verification: parameter suffix stripped, lowercased, max 128 chars, validated against MIME regex; declared safe image types (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`) are verified against 16-byte container magic bytes. Invalid or mismatched types are stored as `application/octet-stream`.
- **Response `201 Created`:** `Attachment` (only the board export includes `objectKey`):
  ```json
  {
    "id": "uuid",
    "cardId": "uuid",
    "userId": "uuid",
    "filename": "diagram.png",
    "contentType": "image/png",
    "size": 12345,
    "createdAt": "2026-01-01T00:00:00.000Z"
  }
  ```
- **Errors:**
  - `400 VALIDATION_ERROR` (`"Choose one file."`, no `fields`)
  - `401 UNAUTHORIZED`
  - `404 NOT_FOUND` (`"Not found."`)
  - `413 FILE_TOO_LARGE` (`"Files must be 10 MB or smaller."`)
  - `503 STORAGE_ERROR` (`"File storage is unavailable."`)

#### `GET /api/attachments/:id/download`

Streams the attachment bytes as a forced download.

- **Auth:** Any member of the active board (active card).
- **Response `200 OK`:** Binary stream with headers:
  - `Content-Type: application/octet-stream`
  - `Content-Disposition: attachment; filename="<ascii>"; filename*=UTF-8''<utf8>`
  - `Content-Length: <bytes>`
  - `Content-Security-Policy: default-src 'none'; sandbox`
  - `Cache-Control: private, no-store`
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."` — metadata or R2 object missing), `503 STORAGE_ERROR` (`"File storage is unavailable."`).

#### `GET /api/attachments/:id/preview`

Streams verified image attachments inline for previews and card covers.

- **Auth:** Any member of the active board (active card).
- **Conditions:** Attachment's `contentType` must be in `SAFE_IMAGE_TYPES` (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`). Legacy R2 objects lacking matching `customMetadata.verifiedType` are buffered, size-checked (`<= 10 MiB`), and magic-byte verified before serving.
- **Response `200 OK`:** Binary image with headers:
  - `Content-Type: <attachment.contentType>`
  - `Content-Length: <bytes>`
  - `Content-Security-Policy: default-src 'none'`
  - `Cache-Control: private, no-store`
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."` — non-image, failed signature/size check, or missing metadata/object), `503 STORAGE_ERROR` (`"File storage is unavailable."`).

#### `DELETE /api/attachments/:id`

Deletes attachment metadata, clears `cards.cover_attachment_id` (and updates `cards.updated_at`) if the attachment was the card's cover, and drains R2 cleanup (`pending_file_deletes`).

- **Auth:** Board owner or uploader with active card access.
- **Response:** **`204 No Content`**.
- **Errors:** `401 UNAUTHORIZED`, `403 FORBIDDEN` (other member), `404 NOT_FOUND` (`"Not found."`).

---

## 6. Comments

Implemented in `apps/api/src/routes/details.ts`.

### `POST /api/cards/:id/comments`

Adds a comment to an active card. Active card visibility is checked both before body parsing and atomically inside `INSERT ... SELECT ... WHERE EXISTS`.

- **Auth:** Any member of the active board (active card).
- **Request body (`CommentInputSchema`, `.strict()`):**
  - `body` (string, required) — trimmed, 1–5,000 chars.
- **Response `201 Created`:** `Comment`:
  ```json
  {
    "id": "uuid",
    "cardId": "uuid",
    "userId": "uuid",
    "email": "user@example.com",
    "body": "Looks good!",
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": null
  }
  ```
- **Errors:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND` (`"Not found."`), `415 VALIDATION_ERROR`.

### `PATCH /api/comments/:id`

Edits a comment's text and sets `updatedAt`.

- **Auth:** Must be the original comment author (`comment.userId === user.id`) **and** still have active access to the comment's card (board member, active board/list/card). Checked before body parsing.
- **Request body (`CommentInputSchema`, `.strict()`):**
  - `body` (string, required) — trimmed, 1–5,000 chars.
- **Response `200 OK`:** `Comment` (with non-null `updatedAt`).
- **Errors:**
  - `400 VALIDATION_ERROR`
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Only the author can edit this comment."`)
  - `404 NOT_FOUND` (`"Not found."`)
  - `415 VALIDATION_ERROR`

### `DELETE /api/comments/:id`

Permanently deletes a comment.

- **Auth:** Must be the original comment author (`comment.userId === user.id`) with active access to the comment's card.
- **Response:** **`204 No Content`**.
- **Errors:**
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Only the author can delete this comment."`)
  - `404 NOT_FOUND` (`"Not found."`)

---

## 7. Agents

Implemented in `apps/api/src/routes/agents.ts` and `packages/shared/src/agents.ts`. Proxies requests to the upstream Helicon hub (`https://helicon.jakubrasken.com`) using `Authorization: Bearer <HELICON_TOKEN>`, `redirect: 'error'`, and a 10-second `AbortSignal.timeout(10000)`.

### Agents Access Gate (Middleware on `/api/agents/*`)

Runs after `authMiddleware`:

1. If `HELICON_TOKEN` or `HELICON_OWNER_EMAIL` is missing or blank after trim → **`503`** `{ "error": { "code": "INTERNAL_ERROR", "message": "Helicon is not configured." } }` (fails closed without contacting Helicon).
2. If authenticated `email` !== `HELICON_OWNER_EMAIL.trim().toLowerCase()` → **`403`** `{ "error": { "code": "FORBIDDEN", "message": "Agents access is restricted." } }`.

### `GET /api/agents/overview`

Fetches `GET https://helicon.jakubrasken.com/overview`, validates the JSON payload through `OverviewSchema` (stripping all undeclared fields such as prompts, logs, result summaries, and upstream metadata), and returns the sanitized snapshot.

- **Auth:** Authenticated `HELICON_OWNER_EMAIL`.
- **Response `200 OK`:** `Overview` (`OverviewSchema`, **snake_case** keys):
  ```json
  {
    "generated_at": "2026-01-01T12:00:00Z",
    "runners": [
      {
        "name": "mac-mini",
        "last_heartbeat_at": "2026-01-01T11:59:00Z",
        "stale": false,
        "current_task_id": null,
        "quota_stale": false,
        "quota_checked_at": "2026-01-01T11:55:00Z",
        "quota": [
          {
            "provider": "claude",
            "group": "sonnet",
            "window": "5h",
            "remaining_percent": 75,
            "reset_at": "2026-01-01T17:00:00Z"
          }
        ]
      }
    ],
    "tasks": [
      {
        "id": "task_1-a",
        "repo": "jakup/tact",
        "title": "Write API docs",
        "agent": "codex",
        "profile": null,
        "risk": "low",
        "status": "queued",
        "claimed_at": null,
        "updated_at": "2026-01-01T11:58:00Z",
        "additions": 42,
        "deletions": 5,
        "pr_url": null
      }
    ]
  }
  ```
  - Timestamp fields validate via `z.string().datetime({ offset: true })`.
  - Defaults applied if omitted upstream: `current_task_id: null`, `quota_checked_at: null`, `quota: []`, `reset_at: null`, `claimed_at: null`, `pr_url: null`.
  - Optional/nullish fields: `quota_stale` (optional boolean), `profile` (`string | null | undefined`), `additions` & `deletions` (non-negative integers, `.nullish().catch(undefined)` — invalid upstream values are dropped rather than failing parsing).
  - `remaining_percent`: number in `[0, 100]`.
- **Errors:**
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Agents access is restricted."`)
  - `502 INTERNAL_ERROR` (`"Cannot load Helicon overview."` — upstream non-2xx, timeout/network error, invalid JSON, or `OverviewSchema` mismatch)
  - `503 INTERNAL_ERROR` (`"Helicon is not configured."`)

### `POST /api/agents/tasks/:id/approve`

Proxies `POST https://helicon.jakubrasken.com/tasks/:id/approve` to approve a queued Helicon task. Never retries automatically.

- **Auth:** Authenticated `HELICON_OWNER_EMAIL`.
- **Path parameter:** `id` must match `/^[A-Za-z0-9_-]{1,128}$/`.
- **Headers:** `Content-Type` (before `;`, case-insensitive) must equal `application/json`.
- **Request body:** Not read or parsed.
- **Response:** **`204 No Content`** (upstream response body is discarded).
- **Errors:**
  - `400 VALIDATION_ERROR` (`"Invalid task ID."`, no `fields`)
  - `401 UNAUTHORIZED`
  - `403 FORBIDDEN` (`"Agents access is restricted."` or `"Invalid approval request."` when `Content-Type` is not `application/json`)
  - `404 NOT_FOUND` (`"Task not found."` — mapped from upstream `404`)
  - `409 CONFLICT` (`"Task is no longer queued."` — mapped from upstream `409`)
  - `502 INTERNAL_ERROR` (`"Approval unconfirmed. Check the queue."` — any other upstream status or network/timeout error)
  - `503 INTERNAL_ERROR` (`"Helicon is not configured."`)

---

## 8. Validation Limits Summary

All limits from `packages/shared/src/index.ts`, `packages/shared/src/constants.ts`, `apps/api/src/session.ts`, `apps/api/src/routes/attachments.ts`, and `apps/api/src/routes/agents.ts`:

| Field / Parameter | Limit / Rule | Source |
| --- | --- | --- |
| `password` (`POST /api/auth/login`) | Non-empty string, max 512 chars; HTTP body cap `4,096` bytes (`limitLogin`) | `apps/api/src/session.ts` |
| `title` (boards, lists, cards, checklists, checklist items) | Trimmed, 1–200 chars | `TitleSchema` |
| `q` (`GET /api/search`) | Trimmed, 1–200 chars (`TitleSchema`) | `SearchQuerySchema` |
| `offset` (`GET /api/search`) | Coerced integer `>= 0`, default `0`; page size `50` | `SearchQuerySchema`, `search.ts` |
| `description` (boards, cards) | Max 20,000 chars (not trimmed) | `DescriptionSchema` |
| `name` (labels) | Trimmed, 1–64 chars | `LabelInputSchema` |
| `color`, `coverColor` | `/^#[0-9a-f]{6}$/i` | `HexColorSchema` |
| `body` (comments) | Trimmed, 1–5,000 chars | `CommentInputSchema` |
| `email` (member invite) | Trimmed, lowercased, max 254 chars, valid email | `AddMemberSchema` |
| `role` | `"owner" \| "member"` | `RoleSchema` |
| `startDate`, `dueDate` | `YYYY-MM-DD` (`z.iso.date()`) or `null` | `UpdateCardInputSchema` |
| `expectedUpdatedAt` | ISO-8601 UTC datetime (`z.iso.datetime()`) | `UpdateCardInputSchema` |
| `assigneeId` | UUID (`z.uuid()`) or `null` | `UpdateCardInputSchema` |
| `sort.by` | `"dueDate" \| "title" \| "newest" \| "oldest"` | `SortListInputSchema` |
| Attachment file size | Max `10,485,760` bytes (`10 MiB`); HTTP body cap `10,518,528` bytes (`10 MiB + 32 KiB`) | `MAX_ATTACHMENT_BYTES`, `attachments.ts` |
| Attachment filename | Sanitized, max 160 Unicode code points, fallback `'attachment'` | `safeName()` in `attachments.ts` |
| Attachment MIME type | Max 128 chars, regex-checked; safe images magic-byte verified (`png`, `jpeg`, `webp`, `gif`, `avif`) | `attachmentType()` in `attachments.ts` |
| Helicon task `:id` | `/^[A-Za-z0-9_-]{1,128}$/` | `agents.ts` |
| Helicon `remaining_percent` | Number `0`–`100` | `OverviewSchema` |

---

## 9. Inconsistencies & Discrepancy Notes

The following behaviors are intentional or incidental quirks present in the current codebase (documented as implemented rather than normalized):

1. **Non-standard `409` payload on `PATCH /api/cards/:id`:** Returns `{ error: { ... }, current: Card }` with a top-level `current` property outside `ApiErrorSchema`. Every other error response returns `{ error: { ... } }` only.
2. **Inconsistent `Content-Type` rejection status & code:** `readJson()` returns **`415` `VALIDATION_ERROR`** (`"Expected application/json."`), whereas `POST /api/auth/login` (`"Invalid request."`) and `POST /api/agents/tasks/:id/approve` (`"Invalid approval request."`) return **`403` `FORBIDDEN`**.
3. **`INTERNAL_ERROR` reused across `500`, `502`, and `503`, and inline `RATE_LIMITED`:** `/api/agents/*` uses `error.code = "INTERNAL_ERROR"` for both `503` (unconfigured) and `502` (upstream failure), and `POST /api/auth/login` uses `"INTERNAL_ERROR"` for `503` (unconfigured owner bindings), whereas `/api/attachments/*` uses `"STORAGE_ERROR"` for `503`. `POST /api/auth/login` also emits `code: "RATE_LIMITED"` (`429`) inline in `apps/api/src/session.ts` without declaring it in `ApiErrorCode` (`apps/api/src/errors.ts`).
4. **Inconsistent `400 VALIDATION_ERROR` `fields` presence & empty-object messages:** Zod schema errors include `error.fields`, while manual `400` checks omit `fields`. Empty-object patches emit custom `fields._` messages on boards/lists/cards, but Zod's generic `"Invalid input"` on `PATCH /api/labels/:id` and `PATCH /api/checklist/:id`.
5. **Misleading `GET /api/search` validation messages:** `SearchQuerySchema` reuses `TitleSchema` for `q`, so empty or >200-char search queries return `fields.q: ["Title is required."]` / `["Title must be 200 characters or fewer."]`.
6. **Inconsistent `404` error messages:** `boards.ts`, `lists.ts`, `cards.ts`, and `agents.ts` return resource-specific messages (`"Board not found."`, `"List not found."`, `"Target list not found."`, `"Card not found."`, `"Task not found."`), while `details.ts`, `attachments.ts`, `members.ts`, and concurrent-race fallbacks in `boards.ts` return `"Not found."`.
7. **Auth/existence vs body validation ordering:** `boards.ts`, `lists.ts`, and `cards.ts` parse and validate request bodies *before* checking resource visibility/ownership (`400`/`415` before `404`/`403`), whereas `details.ts` and `members.ts` check visibility/ownership *before* parsing the body (`404`/`403` before `400`/`415`).
8. **Strict vs non-strict JSON schemas:** Most newer schemas use `.strict()` (rejecting unknown keys), while `CreateBoardInputSchema`, `UpdateBoardInputSchema`, `CreateListInputSchema`, `UpdateListInputSchema`, `MoveListInputSchema`, and `MoveCardInputSchema` silently strip unknown keys.
9. **Varying `Board` and `Card` response shapes:**
   - `GET /api/boards` and `GET /api/boards/:id` always include `description` and `starred`; `POST /api/boards` and `PATCH /api/boards/:id` omit `description` when empty and always omit `starred`; `POST /api/boards/:id/restore` omits both `description` and `starred`.
   - `GET /api/boards/:id` includes `assigneeIds` and `badges` on cards; `GET /api/cards/:id` returns `CardDetail` (with `assigneeIds`, without `badges`); card mutation/restore/copy/move and archived-items responses return bare `toCard()` (neither `assigneeIds` nor `badges`).
10. **`archived: true` silently ignores sibling fields:** In `PATCH /api/boards/:id`, `PATCH /api/lists/:id`, and `PATCH /api/cards/:id`, sending `archived: true` alongside other editable fields (e.g. `title`) archives the item and returns `204` without applying the other fields.
11. **Singular vs plural checklist routes & mixed path param names:** Checklist groups live at `/api/cards/:id/checklists` and `/api/checklists/:id` (plural), while checklist items live at `/api/cards/:id/checklist` and `/api/checklist/:id` (singular).
12. **Card copy vs list copy `completed` discrepancy:** `POST /api/cards/:id/copy` resets `completed` to `false`, whereas `POST /api/lists/:id/copy` preserves each copied card's `completed` value.
13. **`DELETE /api/cards/:id` vs `GET /api/boards/:id/archived` and `README.md`:** `GET /api/boards/:id/archived` returns archived cards even when their parent list is archived (and `README.md` describes deleting archived cards from **Archived items**), but `DELETE /api/cards/:id` requires `lists.archived_at IS NULL` and returns `404` until the parent list is restored.
14. **Attachment `10 MB` message vs `10 MiB` enforcement:** `MAX_ATTACHMENT_BYTES` is `10 * 1024 * 1024` (`10 MiB`), while the `413` message reads `"Files must be 10 MB or smaller."`.
15. **Case conventions (`camelCase` vs `snake_case`):** All Tact-native endpoints use `camelCase` JSON keys; `/api/agents/overview` uses `snake_case` keys matching Helicon.
16. **`README.md` loopback host list:** `README.md` lists `localhost`, `127.0.0.1`, and `::1`; `apps/api/src/auth.ts` (`LOOPBACK_HOSTS`) also allows `0:0:0:0:0:0:0:1`.
17. **Dual-written assignee API:** `PATCH /api/cards/:id` with `assigneeId` overwrites all `card_members` rows, while `PUT`/`DELETE /api/cards/:cardId/members/:userId` manage multi-member assignments and sync `cards.assignee_id` to an arbitrary `LIMIT 1` remaining member.
18. **Cover mutual exclusion & date order not enforced by API:** `PATCH /api/cards/:id` allows setting both `coverColor` and `coverAttachmentId` simultaneously (enforced only in the SPA) and allows `startDate > dueDate`.
19. **Ambiguous `409` message on member role/removal races:** In `PATCH`/`DELETE /api/boards/:boardId/members/:userId`, if an owner concurrently loses owner privileges while modifying another owner, the handler inspects only `existing.role === 'owner'` and returns `"A board needs at least one owner."` rather than `"Board permissions changed."`.
20. **`GET /api/me` custom `500` message:** `GET /api/me` catches errors locally and returns `"Unable to load account."`, whereas all other routes fall through to `app.onError` returning `"Something went wrong."`.
