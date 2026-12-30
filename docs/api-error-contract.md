# Tact API Error Contract

This document records the HTTP error contract of the Tact API (`apps/api/src/`) and how the web SPA (`apps/web/src/`) handles and surfaces those errors as actually implemented today. Every claim is grounded directly in the source code and cross-checked against `packages/shared/src/` and `tests/`; behaviors that depend on runtime execution (such as exact third-party Zod/Hono/browser output) are explicitly marked **unverified**.

For endpoint request/response payloads, see [docs/api-reference.md](api-reference.md). For the role-by-action permissions matrix, see [docs/roles-and-permissions.md](roles-and-permissions.md).

---

## 1. Error Envelope, Codes & Global Handlers

### Standard Error Shape

Most API errors are produced by `apiError()` (`apps/api/src/errors.ts`), which conforms to `ApiErrorSchema` (`packages/shared/src/index.ts`):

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

- **`error.code`** — One of 8 union members defined in `ApiErrorCode` (`apps/api/src/errors.ts`):
  `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`, `FILE_TOO_LARGE`, `STORAGE_ERROR`, `INTERNAL_ERROR`.
- **`error.message`** — Always a non-empty string.
- **`error.fields`** — Optional `Record<string, string[]>`, populated **only** by `validationError()` (`apps/api/src/lib/http.ts`) when a Zod `safeParse()` fails. Root-level `.refine()` and `.strict()` issues are keyed under `"_"`. `validationError()` replaces Zod `unrecognized_keys` issues with `"Unexpected field."` so caller-supplied key names are not echoed.

### Deviations from the Standard Envelope

1. **Conflict snapshot on `PATCH /api/cards/:id`** (`apps/api/src/routes/cards.ts`): When `expectedUpdatedAt` does not match `cards.updated_at`, returns `409` with a top-level sibling `current` object outside `ApiErrorSchema`:
   ```json
   {
     "error": { "code": "CONFLICT", "message": "Card changed. Review the latest version." },
     "current": { "...Card..." }
   }
   ```
2. **Non-API `404` fallback** (`apps/api/src/index.ts`): `app.notFound()` returns JSON `{ "error": { "code": "NOT_FOUND", "message": "Not found." } }` when `pathname === '/api' || pathname.startsWith('/api/')`, and plain text `Not Found` (`404`) for any other path reaching the Worker directly.
3. **Concurrent delete race on `PATCH` in `details.ts`** (`apps/api/src/routes/details.ts`): `PATCH /api/labels/:id`, `PATCH /api/checklists/:id`, and `PATCH /api/checklist/:id` pass `updated` directly to `c.json(updated)` without checking `if (!updated)`. If the row is deleted between the pre-check `SELECT` and the `UPDATE`, `updated` is `undefined`, which produces a `200` with an empty/non-JSON body rather than a `404` error envelope *(exact Hono serialization of `c.json(undefined)` at runtime: **unverified**)*.

### Global Middleware, Headers & Unhandled Errors

Defined in `apps/api/src/index.ts` and `apps/api/src/auth.ts`:

- **Security & cache headers:** `app.use('*', ...)` sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and `Content-Security-Policy: frame-ancestors 'none'` (unless already set by an attachment response). `app.use('/api/*', cacheControl)` sets `Cache-Control: private, no-store` on API responses; `app.onError` explicitly re-applies `Cache-Control: private, no-store`. *(Whether Hono v4's `/api/*` middleware runs on bare `/api` without a trailing slash was not executed and is **unverified**.)*
- **Authentication middleware (`authMiddleware` in `apps/api/src/auth.ts`):** Mounted on `/api/*`. Catches all errors from `resolveIdentityEmail()` / `verifyAccessJwt()` (missing env bindings, missing headers, JWKS fetch/verification failures, missing `exp`, email header/claim mismatch, invalid email format) and returns **`401 UNAUTHORIZED`** (`"Authentication required."`). Internal error strings thrown inside `auth.ts` are never sent to clients.
- **Global catch-all (`app.onError` in `apps/api/src/index.ts`):** Ignores the thrown error (`_err`) and returns **`500 INTERNAL_ERROR`** (`"Something went wrong."`). Stack traces, D1/SQLite errors, and `RangeError`s (e.g., from `computePlacement()` in `apps/api/src/lib/order.ts`) are never leaked.

### Message Safety: User-Safe Strings vs. Raw Zod Messages

| Source | User-Safe or Raw? | Details & File Citations |
| --- | --- | --- |
| Hand-written route errors (`apiError(...)`) | **User-safe** | Every top-level `error.message` across `apps/api/src/index.ts`, `auth.ts`, `lib/http.ts`, `lib/page.ts`, and `routes/*.ts` is a hardcoded human-readable string; upstream Helicon bodies and thrown exceptions are discarded. |
| `error.fields` for `TitleSchema`, `DescriptionSchema`, board/list/card `.refine()`, and `.strict()` unknown keys | **User-safe** (one misleading) | Custom messages in `packages/shared/src/index.ts` (`"Title is required."`, `"Title must be 200 characters or fewer."`, `"Description must be 20000 characters or fewer."`, `"Provide a title, description, or set archived to true."`, `"Provide a title or set archived to true."`, `"No changes supplied."`) and `"Unexpected field."` in `apps/api/src/lib/http.ts`. **Misleading:** `SearchQuerySchema.q` reuses `TitleSchema`, so search errors say `"Title is required."`. |
| `error.fields` for all other Zod constraints | **Raw Zod defaults** | No custom messages are set on `HexColorSchema`, `RoleSchema`, `StarBoardSchema`, `ChangeRoleSchema`, `AddMemberSchema`, `SearchQuerySchema.offset`, `LabelInputSchema`, `ChecklistInputSchema`, `ChecklistUpdateSchema` (and its `.refine()`), `CommentInputSchema`, `MoveListInputSchema`, `SortListInputSchema`, `MoveListCardsInputSchema`, `UpdateCardInputSchema` (`expectedUpdatedAt`, `assigneeId`, `startDate`, `dueDate`, `coverColor`, `coverAttachmentId`, `archived`), `MoveCardInputSchema`, `CopyCardInputSchema`, or `LabelInputSchema.partial().refine(...)` in `apps/api/src/routes/details.ts`. These emit default Zod v4 strings *(exact runtime wording from `zod ^4.6.7`: **unverified**)*. |

> **Frontend defense-in-depth:** `apps/web/src/lib/api.ts` completely ignores `error.fields` and passes `error.message` through a strict `publicMessages` allowlist (`tests/web-api.test.ts`), so raw Zod field diagnostics never reach the browser UI — though direct API callers do receive them in `error.fields`.

---

## 2. Error Responses by Route Group

Every `/api/*` route can also return **`401 UNAUTHORIZED`** (`"Authentication required."`, `apps/api/src/auth.ts`) and **`500 INTERNAL_ERROR`** (`"Something went wrong."`, `app.onError` in `apps/api/src/index.ts`). JSON write routes using `readJson()` (`apps/api/src/lib/http.ts`) return **`415 VALIDATION_ERROR`** (`"Expected application/json."`, no `fields`) on wrong/missing `Content-Type` and **`400 VALIDATION_ERROR`** (`"Invalid JSON body."`, no `fields`) on malformed JSON.

### 2.1 Auth, Account & Fallback (`apps/api/src/index.ts`, `apps/api/src/auth.ts`)

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| All `/api/*` (`authMiddleware`) | `401` | `UNAUTHORIZED` | Standard (no `fields`) | `"Authentication required."` — user-safe |
| `GET /api/me` | `500` | `INTERNAL_ERROR` | Standard (no `fields`) | `"Unable to load account."` (local `try/catch`) — user-safe |
| Unmatched `/api` or `/api/*` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| Unmatched non-API path | `404` | *(none)* | Plain text (`Not Found`) | `"Not Found"` — non-JSON |
| Unhandled error (any route) | `500` | `INTERNAL_ERROR` | Standard (no `fields`) | `"Something went wrong."` — user-safe |

### 2.2 Boards (`apps/api/src/routes/boards.ts`)

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| `GET /api/boards` | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | `"Invalid offset."` (`readPage`, `apps/api/src/lib/page.ts`) — user-safe |
| `POST /api/boards` | `415`, `400` | `VALIDATION_ERROR` | `readJson` (no `fields`); Zod (with `fields`) | `"Expected application/json."`, `"Invalid JSON body."`, `"Invalid input."` — top-level user-safe; `fields` custom for string bounds, raw Zod for wrong types |
| `GET /api/boards/:id` | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | `"Invalid offset."` (checked before board lookup) — user-safe |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Board not found."` — user-safe |
| `PATCH /api/boards/:id` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | Checked before board lookup; `fields._` custom on empty body, raw Zod on wrong types |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Board not found."` (initial lookup) or `"Not found."` (`missing(c)` on concurrent `writableBoard` race) — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Only the owner can modify this board."` — user-safe |
| `PATCH /api/boards/:id/star` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | Checked before board lookup; `fields.starred` raw Zod, `fields._` `"Unexpected field."` |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Board not found."` — user-safe *(note: concurrent removal after `visibleBoard` silently returns `200`)* |
| `POST /api/boards/:id/restore` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Board not found."` (initial) or `"Not found."` (concurrent `writableBoard` race) — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Only the owner can restore this board."` — user-safe |
| `GET /api/boards/:id/archived` | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | `"Invalid offset."` (checked before board lookup) — user-safe |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Board not found."` — user-safe |

### 2.3 Board Members (`apps/api/src/routes/members.ts`)

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| `GET /api/boards/:boardId/members` | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | `"Invalid offset."` (checked before board lookup) — user-safe |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| `POST /api/boards/:boardId/members` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` (checked before body parse) — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Only owners can manage board members."` (checked before body parse) — user-safe |
| | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.email` and `fields.role` emit raw Zod messages; `fields._` `"Unexpected field."` |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"Membership already exists or permissions changed."` — user-safe |
| `PATCH /api/boards/:boardId/members/:userId` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` (board inaccessible or target not a member; checked before body parse) — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Only owners can manage board members."` (checked before target lookup and body parse) — user-safe |
| | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.role` raw Zod; `fields._` `"Unexpected field."` |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"A board needs at least one owner."` (if `existing.role === 'owner'`) or `"Board permissions changed."` (if `'member'`) — user-safe |
| `DELETE /api/boards/:boardId/members/:userId` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` (board inaccessible or target not a member) — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Only owners can manage board members."` (non-self delete by non-owner; checked before target lookup) — user-safe |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"A board needs at least one owner."` or `"Board permissions changed."` — user-safe |

### 2.4 Lists (`apps/api/src/routes/lists.ts`)

All body-accepting list routes parse/validate JSON **before** checking `visibleBoard`/`visibleList`.

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| `POST /api/boards/:boardId/lists` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.title` custom for string bounds, raw Zod for wrong types |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Board not found."` (initial) or `"Not found."` (concurrent `EXISTS visibleBoardQuery` miss) — user-safe |
| `PATCH /api/lists/:id` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | Custom `fields._` on empty body; raw Zod on non-`true` `archived` / wrong types |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"List not found."` — user-safe |
| `PATCH /api/lists/:id/move` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.previousListId` / `fields.nextListId` raw Zod |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"List not found."` — user-safe |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"This board changed. Try moving again."` — user-safe |
| | `500` | `INTERNAL_ERROR` | Standard (no `fields`) | `"Something went wrong."` (if `computePlacement()` throws `RangeError`, scrubbed by `app.onError`) — user-safe |
| `POST /api/lists/:id/restore` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"List not found."` — user-safe |
| `POST /api/lists/:id/copy` | `415`, `400` | `VALIDATION_ERROR` | `readJson(c, true)` / Zod (with `fields`) | Empty body accepted without `Content-Type`; non-empty requires `application/json` |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"List not found."` — user-safe |
| `POST /api/lists/:id/sort` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.by` raw Zod enum error; `fields._` `"Unexpected field."` |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"List not found."` — user-safe |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"List changed. Try sorting again."` — user-safe |
| `POST /api/lists/:id/move-cards` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.targetListId` raw Zod; `fields._` `"Unexpected field."` |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"List not found."` or `"Target list not found."` — user-safe |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"Cards cannot be moved across boards."` — user-safe |
| `POST /api/lists/:id/archive-cards` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"List not found."` — user-safe |

### 2.5 Cards & Card Members (`apps/api/src/routes/cards.ts`)

All body-accepting card routes parse/validate JSON **before** checking `visibleList`/`visibleCard`.

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| `POST /api/lists/:listId/cards` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields` custom for `title`/`description` bounds, raw Zod for wrong types, `"Unexpected field."` for unknown keys |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"List not found."` (initial) or `"Not found."` (concurrent `EXISTS visibleListQuery` miss) — user-safe |
| `GET /api/cards/:id` | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | `"Invalid offset."` (checked before card lookup) — user-safe |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Card not found."` — user-safe |
| `PATCH /api/cards/:id` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields` mixes custom `title`/`description`/`"No changes supplied."` with raw Zod date/datetime/uuid/regex/literal messages |
| | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | Domain checks: `"Choose an attachment on this card."`, `"Cover attachments must be images."`, `"Choose a member of this board."` — user-safe |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Card not found."` — user-safe |
| | `409` | `CONFLICT` | **Non-standard** (`{ error, current }`) | `"Card changed. Review the latest version."` + `current: Card` — user-safe |
| `PUT /api/cards/:cardId/members/:userId` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Card not found."` — user-safe |
| | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | `"Choose a member of this board."` (also returned if card/list/board is archived concurrently during the batch) — user-safe |
| `DELETE /api/cards/:cardId/members/:userId` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Card not found."` — user-safe |
| `POST /api/cards/:id/restore` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Card not found."` — user-safe |
| `POST /api/cards/:id/copy` | `415`, `400` | `VALIDATION_ERROR` | `readJson(c, true)` / Zod (with `fields`) | Empty body accepted without `Content-Type`; `fields.listId` raw Zod |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Card not found."` or `"Target list not found."` — user-safe |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"Cards cannot be copied across boards."` — user-safe |
| `PATCH /api/cards/:id/move` | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.listId`/`previousCardId`/`nextCardId` raw Zod |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Card not found."` or `"Target list not found."` — user-safe |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"Cards cannot be moved across boards."` or `"This board changed. Try moving again."` — user-safe |
| | `500` | `INTERNAL_ERROR` | Standard (no `fields`) | `"Something went wrong."` (including `RangeError` from `computePlacement()`, scrubbed by `app.onError`) — user-safe |

### 2.6 Labels, Checklists & Comments (`apps/api/src/routes/details.ts`)

All routes in `details.ts` check visibility (and comment authorship) **before** parsing JSON via `input()`, and use `missing(c)` (`404 NOT_FOUND`, `"Not found."`).

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| `POST /api/boards/:boardId/labels`, `PATCH /api/labels/:id` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.name`, `fields.color`, and empty-patch `fields._` emit raw Zod messages; unknown keys `"Unexpected field."` |
| `DELETE /api/labels/:id`, `PUT`/`DELETE /api/cards/:cardId/labels/:labelId` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` (including when `labelId` belongs to another board) — user-safe |
| `POST /api/cards/:id/checklists`, `PATCH /api/checklists/:id` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.title` custom string-bound messages, raw Zod for wrong types |
| `DELETE /api/checklists/:id`, `DELETE /api/checklist/:id` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| `POST /api/cards/:id/checklist`, `PATCH /api/checklist/:id` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` (including when `checklistId` does not belong to `cardId`) — user-safe |
| | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.title` custom string-bound messages; `fields.completed`, `fields.checklistId`, and empty-patch `fields._` raw Zod |
| `POST /api/cards/:id/comments` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.body` raw Zod min/max/type messages |
| `PATCH /api/comments/:id` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Only the author can edit this comment."` (checked before body parse) — user-safe |
| | `415`, `400` | `VALIDATION_ERROR` | `readJson` / Zod (with `fields`) | `fields.body` raw Zod min/max/type messages |
| `DELETE /api/comments/:id` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Only the author can delete this comment."` — user-safe |

### 2.7 Attachments & Permanent Card Deletion (`apps/api/src/routes/attachments.ts`)

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| `POST /api/cards/:id/attachments` | `413` | `FILE_TOO_LARGE` | Standard (no `fields`) | `"Files must be 10 MB or smaller."` (`bodyLimit` runs **before** `visibleCard`, and `file.size > MAX_ATTACHMENT_BYTES` runs after `formData()`) — user-safe *(enforces `10 MiB` = 10,485,760 bytes; HTTP cap `10 MiB + 32 KiB`)* |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe |
| | `503` | `STORAGE_ERROR` | Standard (no `fields`) | `"File storage is unavailable."` (missing `ATTACHMENTS` binding or R2 `put` throws) — user-safe |
| | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | `"Choose one file."` (missing/unparseable multipart, wrong `Content-Type`, non-`File`, or multiple `file` fields) — user-safe |
| | `500` | `INTERNAL_ERROR` | Standard (no `fields`) | `"Something went wrong."` (if D1 insert fails after R2 `put`, handler attempts R2 rollback / `pending_file_deletes` queue and rethrows to `app.onError`) — user-safe |
| `GET /api/attachments/:id/download` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` (missing metadata, inaccessible card, or missing R2 object) — user-safe |
| | `503` | `STORAGE_ERROR` | Standard (no `fields`) | `"File storage is unavailable."` (missing binding or R2 `get` throws) — user-safe |
| `GET /api/attachments/:id/preview` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` (missing metadata, inaccessible card, non-image MIME, missing R2 object, legacy object >10 MiB, or failed magic-byte check) — user-safe |
| | `503` | `STORAGE_ERROR` | Standard (no `fields`) | `"File storage is unavailable."` (missing binding, R2 `get` throws, or legacy stream buffer read throws) — user-safe |
| `DELETE /api/attachments/:id` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` — user-safe *(R2 `cleanup()` errors are caught and logged via `console.warn`, returning `204`)* |
| `DELETE /api/cards/:id` | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Not found."` (also returned for an archived card whose parent list is archived) — user-safe *(R2 `cleanup()` errors return `204`)* |

### 2.8 Search (`apps/api/src/routes/search.ts`)

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| `GET /api/search` | `400` | `VALIDATION_ERROR` | Standard (with `fields`) | `"Invalid input."`; `fields.q` reuses `TitleSchema` (**misleading** `"Title is required."` / `"Title must be 200 characters or fewer."`); `fields.offset` emits raw Zod messages |

### 2.9 Agents / Helicon Proxy (`apps/api/src/routes/agents.ts`)

Middleware on `/api/agents/*` runs after `authMiddleware` and **before** route matching (so unmatched paths under `/api/agents/*` also get `503` or `403` for unconfigured deploys / non-owners).

| Endpoint | Status | `error.code` | Body Shape | Message(s) & Safety |
| --- | --- | --- | --- | --- |
| All `/api/agents/*` (middleware) | `503` | `INTERNAL_ERROR` | Standard (no `fields`) | `"Helicon is not configured."` (blank/missing `HELICON_TOKEN` or `HELICON_OWNER_EMAIL`; checked before owner email) — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Agents access is restricted."` (authenticated email ≠ `HELICON_OWNER_EMAIL`) — user-safe |
| `GET /api/agents/overview` | `502` | `INTERNAL_ERROR` | Standard (no `fields`) | `"Cannot load Helicon overview."` (upstream non-2xx, >10 s timeout, network/redirect error, >2 MiB body, invalid JSON, or `OverviewSchema` mismatch; upstream details stripped) — user-safe |
| `POST /api/agents/tasks/:id/approve` | `400` | `VALIDATION_ERROR` | Standard (no `fields`) | `"Invalid task ID."` (fails `/^[A-Za-z0-9_-]{1,128}$/`; checked before `Content-Type`) — user-safe |
| | `403` | `FORBIDDEN` | Standard (no `fields`) | `"Invalid approval request."` (`Content-Type` ≠ `application/json`; body is not read) — user-safe |
| | `404` | `NOT_FOUND` | Standard (no `fields`) | `"Task not found."` (mapped from upstream `404`) — user-safe |
| | `409` | `CONFLICT` | Standard (no `fields`) | `"Task is no longer queued."` (mapped from upstream `409`) — user-safe |
| | `502` | `INTERNAL_ERROR` | Standard (no `fields`) | `"Approval unconfirmed. Check the queue."` (any other upstream status or network/timeout error; never retried) — user-safe |

---

## 3. Inconsistencies Between Routes

Every discrepancy below represents the same failure class handled with a different HTTP status, `error.code`, body shape, message, or validation order across the codebase:

| Failure Class | Variant A | Variant B (and C) | Files |
| --- | --- | --- | --- |
| **Wrong / missing `Content-Type`** | `415 VALIDATION_ERROR` (`"Expected application/json."`) via `readJson()` on standard JSON writes (`lists/:id/copy` & `cards/:id/copy` exempt empty bodies). | `403 FORBIDDEN` (`"Invalid approval request."`) on `POST /api/agents/tasks/:id/approve` (even though body is ignored); `400 VALIDATION_ERROR` (`"Choose one file."`) on `POST /api/cards/:id/attachments` when `formData()` fails. | `apps/api/src/lib/http.ts`, `apps/api/src/routes/agents.ts`, `apps/api/src/routes/attachments.ts` |
| **`409 CONFLICT` body shape** | `{ error: { code, message } }` on lists, card move/copy, members, and agents. | `{ error: { code, message }, current: Card }` (extra top-level `current` outside `ApiErrorSchema`) on `PATCH /api/cards/:id`. | `apps/api/src/routes/cards.ts`, `packages/shared/src/index.ts` |
| **Invalid `offset` query param** | `400 VALIDATION_ERROR`, `"Invalid offset."`, **no `fields`**, rejects `> Number.MAX_SAFE_INTEGER - pageSize` (`readPage()` on boards, board detail, archived, card detail, members). | `400 VALIDATION_ERROR`, `"Invalid input."`, **with `fields.offset`** (raw Zod message), no upper-bound check (`SearchQuerySchema` on `GET /api/search`). | `apps/api/src/lib/page.ts`, `apps/api/src/routes/search.ts`, `packages/shared/src/index.ts` |
| **`503` error code & `INTERNAL_ERROR` overloading** | `503 STORAGE_ERROR` (`"File storage is unavailable."`) on attachment routes. | `503 INTERNAL_ERROR` (`"Helicon is not configured."`) and `502 INTERNAL_ERROR` on `/api/agents/*`; `500 INTERNAL_ERROR` on `/api/me` (`"Unable to load account."`) vs `app.onError` (`"Something went wrong."`). | `apps/api/src/errors.ts`, `apps/api/src/routes/attachments.ts`, `apps/api/src/routes/agents.ts`, `apps/api/src/index.ts` |
| **`404` message style (including within one route)** | Entity-specific: `"Board not found."`, `"List not found."`, `"Target list not found."`, `"Card not found."`, `"Task not found."` (`boards.ts`, `lists.ts`, `cards.ts`, `agents.ts`). | Generic `"Not found."` (`details.ts`, `attachments.ts`, `members.ts`, `app.notFound`, **and** post-write race fallbacks inside `PATCH /boards/:id`, `POST /boards/:id/restore`, `POST /boards/:boardId/lists`, `POST /lists/:listId/cards`). | `apps/api/src/routes/*.ts`, `apps/api/src/lib/http.ts` |
| **Body/query validation vs. auth/visibility order** | Body/query validated **before** visibility check (`415`/`400` before `404`/`403`) in `boards.ts`, `lists.ts`, `cards.ts`, and `readPage()` GETs; `bodyLimit` (`413`) runs before `visibleCard` on attachment upload. | Visibility & role checked **before** body parse (`404`/`403` before `415`/`400`) in `details.ts` and `members.ts`; `agents.ts` checks config (`503`) → owner (`403`) → ID (`400`) → `Content-Type` (`403`). | `apps/api/src/routes/*.ts` |
| **Cross-board / wrong-parent reference** | `409 CONFLICT` on cross-board card move/copy and list `move-cards` (when target list is visible). | `404 NOT_FOUND` on cross-board card label attach/detach and cross-card `checklistId`; `400 VALIDATION_ERROR` on non-member assignee and cross-card `coverAttachmentId`. | `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts`, `apps/api/src/routes/details.ts` |
| **Empty-object `PATCH {}` & unknown keys** | Custom `fields._` messages on boards/lists/cards (`Update*InputSchema`); unknown keys rejected with `400` (`"Unexpected field."`) on `.strict()` schemas. | Raw Zod `"Invalid input"` in `fields._` on `PATCH /api/labels/:id` and `PATCH /api/checklist/:id`; unknown keys silently stripped on 6 non-strict schemas (`CreateBoard`, `UpdateBoard`, `CreateList`, `UpdateList`, `MoveList`, `MoveCard`). | `packages/shared/src/index.ts`, `apps/api/src/routes/details.ts` |
| **Concurrent delete/removal during `PATCH`/`PUT`** | `PATCH /api/boards/:id`, `PATCH /api/lists/:id`, `PATCH /api/cards/:id`, `PATCH /api/comments/:id` return `404` when `UPDATE` affects 0 rows. | `PATCH /api/boards/:id/star` silently returns `200`; `PATCH /api/labels/:id`, `/checklists/:id`, `/checklist/:id` return `c.json(undefined)` (`200`); `PUT /api/cards/:cardId/members/:userId` returns `400` (`"Choose a member of this board."`); `PATCH`/`DELETE /boards/:boardId/members/:userId` can return `"A board needs at least one owner."` when the actor lost ownership while modifying another owner. | `apps/api/src/routes/boards.ts`, `apps/api/src/routes/details.ts`, `apps/api/src/routes/cards.ts`, `apps/api/src/routes/members.ts` |
| **API messages vs. SPA `publicMessages` allowlist** | 14 API messages are allowlisted in `apps/web/src/lib/api.ts` and displayed verbatim to users. | 10+ user-safe API messages are **omitted** from `publicMessages` and rewritten to misleading fallbacks: `"A board needs at least one owner."` & `"Membership already exists or permissions changed."` → `"Something changed. Review the latest version."`; `"Helicon is not configured."` & `"Cannot load Helicon overview."` → `"Unable to reach Tact."`; `"Only the author can edit/delete this comment."` → `"You do not have permission for this action."`; all specific `404`s → `"Item not found."`. | `apps/web/src/lib/api.ts`, `apps/api/src/routes/{members,agents,details,attachments}.ts` |

---

## 4. How the Frontend Surfaces Each Error Type

### 4.1 Client Translation Layer (`apps/web/src/lib/api.ts`)

`client` (`QueryClient`) disables automatic query retries (`retry: false`) and uses `networkMode: 'always'`. Every JSON/multipart call goes through `api()` / `requestPage()`:

| Condition | Thrown Type | Resulting `error.message` |
| --- | --- | --- |
| `fetch()` network rejection | `TypeError` | `"Unable to reach Tact."` |
| HTTP `401` (any body) | `AccessError` | `"Sign in again. Copy any unsaved text before reloading."` |
| HTTP `403` | `AccessError` | Allowlisted `error.message` if in `publicMessages`, else `"You do not have permission for this action."` |
| HTTP `400` / `415` (`VALIDATION_ERROR`) | `Error` | Allowlisted `error.message` if in `publicMessages`, else `"Invalid input. Check your entries."` (`error.fields` is dropped) |
| HTTP `404` (`NOT_FOUND`) | `Error` | `"Item not found."` |
| HTTP `409` (`CONFLICT`) | `Error` | Allowlisted `error.message` if in `publicMessages`, else `"Something changed. Review the latest version."` (`current` is dropped) |
| HTTP `413` (`FILE_TOO_LARGE`) | `Error` | `"Files must be 10 MB or smaller."` (in `publicMessages`) |
| HTTP `503` (`STORAGE_ERROR`) | `Error` | `"File storage is unavailable."` (in `publicMessages`) |
| HTTP `502` / `503` (`INTERNAL_ERROR`), `500`, non-JSON/HTML, or `200` with empty/`null`/malformed JSON | `Error` | `"Approval unconfirmed. Check the queue."` (the only allowlisted `5xx` `INTERNAL_ERROR`), else `"Unable to reach Tact."` |
| Bad `X-Next-Offset` or mismatched page shape | `Error` | `"Invalid page."` |

### 4.2 Surface-by-Surface Presentation Map

| Area & Trigger | Presentation Mode | Details & File Citations |
| --- | --- | --- |
| **React render crash** | Full-page inline alert + recovery drafts | `Recovery` error boundary (`apps/web/src/Recovery.tsx`, `apps/web/src/main.tsx`) renders `<main role="alert">` `"Tact couldn’t display this page."`, read-only copyable textareas from `useRecoveryDraft()` (card title, description, comment, edited comment), and **Reload**. Never shows exception text. |
| **Unhandled promise rejection** | Portal **toast** (`role="alert"`) | `RejectionNotice` (`apps/web/src/Recovery.tsx`) listens to `window` `unhandledrejection` and portals `"Something went wrong. Check your changes and try again."` into `dialog[open] ?? document.body`. |
| **Initial load failure or `401`/`403` on `me`, `boards`, or `current` board** | Full-main **inline alert** + Retry button | `apps/web/src/App.tsx` renders `<div className={styles.failure} role="alert">` with `failure.message` and a **Retry** button (`client.refetchQueries({ type: 'active' })`). If `CardDialog` is already mounted on cached `current.data`, it stays open so drafts survive and receives `workspaceError` as a dialog toast (`tests/recovery.test.ts`). |
| **Refetch failure (with cached data) on `me`/`boards`/`current`, or any failure on `members`** | Manual-dismiss **toast** | `apps/web/src/App.tsx` displays `"Couldn’t refresh. " + msg` or `"Couldn’t load board members. " + msg` when `!error && !failure && !card && dialog !== 'share'`. |
| **Card URL not found in loaded board** | Manual-dismiss **toast** | `apps/web/src/App.tsx` displays `"Card unavailable."`; dismissing navigates back to `/boards/:boardId`. |
| **Workspace mutations (`starMutation`, `quickComplete`), drag/keyboard moves (`boardMove`), list bulk ops (`listOp`), inline `Composer`** | **Auto-dismiss toast (5 s)** | `apps/web/src/App.tsx`, `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/board/move.ts`. `boardMove` rolls back optimistic cache state on failure and skips invalidation on `TypeError` or `AccessError`. `Composer` keeps typed text open on error. |
| **Board / List `Editor` modal** | Manual-dismiss **toast** (inside modal) | `apps/web/src/components/Editor.tsx` shows `change.error.message`; dismiss calls `change.reset`. |
| **Global `Search` modal** | Manual-dismiss **toast** (inside modal) | `apps/web/src/components/Search.tsx` shows `search.error.message` while `value === query`; dismiss clears the search input (`setText('')`). |
| **`Share` modal (`GET`/`POST`/`PATCH`/`DELETE` members)** | Manual-dismiss **toast** (inside modal) | `apps/web/src/components/Share.tsx`. `members.error` toast closes the whole modal on dismiss; `change.error` toast calls `change.reset` and `onError` closes confirmation and refetches `members`. |
| **`ArchiveDrawer` & `ArchivedBoardsModal`** | **Toast** (inside modal) — *bugged dismiss on `GET` error* | `apps/web/src/components/ArchiveDrawer.tsx` renders `(archived.error ?? action.error)` / `(archived.error ?? restore.error)` as a toast (see §4.3). |
| **`CardDialog` (detail load + all card/label/member/checklist/comment/attachment writes)** | Manual-dismiss **toast** (inside `<dialog>`) + inline Retry on initial load failure | `apps/web/src/card/CardDialog.tsx`, `Sections.tsx`, `Picker.tsx`, `Dates.tsx`. Failed writes return `false` from `write()` so drafts remain open (title, description, checklist item, comment via `saveCommentDraft`, label form, dates, copy card). Client pre-checks `file.size > MAX_ATTACHMENT_BYTES` and shows `"Files must be 10 MB or smaller."`. |
| **`/agents` overview (`GET`) & task approval (`POST`)** | **Inline `<p role="alert">`** (never toasts) | `apps/web/src/Agents.tsx`. `query.error` renders under the page header; `approve.error` renders above the task board (cleared on **Refresh**). Polling (30 s) and post-approve refetch stop on `AccessError` (401/403), **not** on `502`/`503`. When cached data exists, `query.error` also sets `offline = true`, showing `"Showing last snapshot..."` and disabling **Approve**. |

### 4.3 Flagged Silent Swallows, Suppression & Partial-Failure Gaps

1. **Silent swallow — Image preview failures (`GET /api/attachments/:id/preview`):**
   `BoardCanvas.tsx`, `CardDialog.tsx`, `Sections.tsx`, and `Picker.tsx` render `<img src="/api/attachments/${id}/preview" alt="" />` directly with no `onError` handler. A `401`, `404`, `500`, or `503` silently shows a broken/blank image with no user message or re-auth prompt.
2. **Unhandled failure — Attachment downloads (`GET /api/attachments/:id/download`):**
   `apps/web/src/card/Sections.tsx` uses a plain `<a href="/api/attachments/${file.id}/download" download={file.filename}>` bypassing `api()`. On `401`, `404`, or `503`, no toast or `AccessError` is shown; the browser handles the failed download directly *(exact browser UX — failed download vs. saving the raw JSON error payload — is **unverified**)*.
3. **Silent swallow + false success toast — Clipboard copy (`Copy link`):**
   `apps/web/src/card/Picker.tsx` calls `void navigator.clipboard?.writeText(window.location.href)` without awaiting or catching, immediately showing `"Card link copied."` even if the clipboard write is denied or unsupported (a rejected promise can then also trigger `Recovery.tsx`'s generic `unhandledrejection` toast). *(Non-API browser call, flagged for completeness.)*
4. **Silent drop of structured API error data (`error.fields` and `409.current`):**
   `apps/web/src/lib/api.ts` discards `error.fields` (no form ever renders field-level inline errors) and discards `409`'s `current` card payload (and `CardDialog.tsx` never sends `expectedUpdatedAt`, so optimistic conflict detection is completely inactive in the SPA).
5. **Undismissible toast & error masking in `ArchiveDrawer` / `ArchivedBoardsModal`:**
   In `apps/web/src/components/ArchiveDrawer.tsx`, the toast `close` callback runs `action.reset()` (or `restore.reset()`), which does **not** clear `archived.error`. If the initial `GET` fails, the toast cannot be dismissed; if `archived.error` is present, it also masks `action.error` / `restore.error`.
6. **Concurrent query-error masking & `members` `AccessError` downgrade in `App.tsx`:**
   `refreshError = me.error ?? boards.error ?? current.error ?? members.error` (`apps/web/src/App.tsx`) surfaces only the first error in that chain (hiding simultaneous errors) and suppresses the toast whenever a mutation `error` toast is active. In addition, `failure` checks only `[me, boards, current]`, so a `401`/`403` on `GET /api/boards/:boardId/members` alone does not trigger the full-page auth failure banner.
7. **Partial failure on label create-and-attach (`CardDialog.tsx`):**
   `apps/web/src/card/CardDialog.tsx` executes `POST /boards/:boardId/labels` followed by `PUT /cards/:cardId/labels/:labelId` inside one `mutationFn`. If the second call fails, `onSuccess` never runs — the board label exists on the server, cache invalidation is skipped, and re-submitting creates a duplicate label.
8. **Silent `200` / empty-body races on the server:**
   `PATCH /api/boards/:id/star` (`apps/api/src/routes/boards.ts`) ignores 0-row updates (returning `200` after concurrent removal), and `PATCH /api/labels/:id`, `/checklists/:id`, `/checklist/:id` (`apps/api/src/routes/details.ts`) omit an `if (!updated)` check (returning `c.json(undefined)` on concurrent delete).
9. **Intentional non-failing swallows (by design):**
   - `cleanup()` in `apps/api/src/routes/attachments.ts` catches R2 deletion errors, logs `console.warn('Attachment cleanup pending retry.')`, and leaves keys in `pending_file_deletes` so user requests still succeed with `201`/`204`.
   - `Preferences.tsx` (`apps/web/src/components/Preferences.tsx`) catches `localStorage` errors silently so private browsing modes don't crash UI toggles.

---

## 5. Auth & Permission Errors vs. Not-Found Behaviour

### Does a Non-Member Learn a Board Exists?

**No — not via HTTP status code, headers, or error body.**

1. **Unauthenticated callers (`401`):** `authMiddleware` (`apps/api/src/auth.ts`, mounted on `/api/*` in `apps/api/src/index.ts`) rejects every unauthenticated API request with **`401 UNAUTHORIZED`** (`"Authentication required."`) before any route handler or D1 query runs. *(Static SPA routes are gated externally by Cloudflare Access in production; `wrangler.jsonc`.)*
2. **Authenticated non-members (`404`, never `403`):**
   - `visibleBoard()`, `visibleList()`, and `visibleCard()` (`apps/api/src/db/access.ts`) inner-join `board_members` on `user.id` and require `boards.archived_at IS NULL` (plus active list/card). A foreign board ID, a nonexistent board ID, and an archived board ID all resolve to `undefined` and return **`404 NOT_FOUND`**.
   - Restore routes (`POST /boards/:id/restore`, `POST /lists/:id/restore`, `POST /cards/:id/restore`) and permanent card delete (`DELETE /cards/:id`) also inner-join `board_members` on `user.id`, returning **`404 NOT_FOUND`** to non-members.
   - `GET /api/search` (`apps/api/src/routes/search.ts`) inner-joins `board_members` on `user.id`, excluding foreign boards entirely.
   - Cross-board moves/copies (`cards.ts`, `lists.ts`) check `visibleList(db, targetListId, user.id)` first: a foreign target list returns **`404 NOT_FOUND`** (`"Target list not found."`), identical to a fake ID. **`409 CONFLICT`** (`"Cards cannot be moved/copied across boards."`) is only returned when the caller is already a member of both boards.
   - Assigning a user to a card (`PATCH /api/cards/:id`, `PUT /api/cards/:cardId/members/:userId` in `apps/api/src/routes/cards.ts`) checks `board_members` only, returning the same **`400 VALIDATION_ERROR`** (`"Choose a member of this board."`) whether the target user ID exists in `users` or not.
   - Pre-lookup validation (`415`/`400` in `boards.ts`/`lists.ts`/`cards.ts`, `400` `readPage()` in GETs, `413` `bodyLimit` in `attachments.ts`) depends strictly on request input, not DB rows, so it cannot distinguish existing vs. nonexistent IDs.
   - **Theoretical timing caveat (unverified):** In `apps/api/src/routes/details.ts` (`PATCH`/`DELETE` on `/labels/:id`, `/checklists/:id`, `/checklist/:id`, `/comments/:id`) and `apps/api/src/routes/attachments.ts` (`authorizedAttachment`), the handler runs a `SELECT` by resource ID first and only issues a second visibility query if the row exists (`if (!row || !(await visible...))`). Whether that extra D1 round-trip creates a measurable timing side channel is **unverified**.

### When `403 FORBIDDEN` vs. `404 NOT_FOUND` Is Returned

| Scenario | Status | Why |
| --- | --- | --- |
| Non-member targets any board or descendant resource | `404 NOT_FOUND` | Fail-closed visibility prevents ID probing (`apps/api/src/db/access.ts`). |
| Member or owner targets an archived board/list/card via an active-only route (or `DELETE /api/cards/:id` when parent list is archived) | `404 NOT_FOUND` | Active-ancestor filters treat archived items as absent (`apps/api/src/db/access.ts`, `apps/api/src/routes/attachments.ts`). |
| Board `member` calls owner-only board/member action (`PATCH /boards/:id`, `POST /boards/:id/restore`, `POST`/`PATCH`/`DELETE /boards/:boardId/members*` for another user) | `403 FORBIDDEN` | Caller already has board membership; role check fails (`apps/api/src/routes/boards.ts`, `apps/api/src/routes/members.ts`). On `PATCH`/`DELETE` member, role is checked before verifying target `:userId` membership. |
| Active board `member` or `owner` tries to edit/delete another user's comment | `403 FORBIDDEN` | Caller already has active card visibility; authorship check fails (`apps/api/src/routes/details.ts`). A removed member loses visibility and gets `404` even on their own comment. |
| Authenticated user ≠ `HELICON_OWNER_EMAIL` calls `/api/agents/*` when Helicon is configured | `403 FORBIDDEN` | Global binding check (`apps/api/src/routes/agents.ts`). **Note:** because blank `HELICON_TOKEN`/`HELICON_OWNER_EMAIL` returns `503` *before* comparing emails, any authenticated user can tell whether Helicon is configured on the deployment. |
| `HELICON_OWNER_EMAIL` calls `POST /api/agents/tasks/:id/approve` without `Content-Type: application/json` | `403 FORBIDDEN` | Manual CSRF/content-type guard (`apps/api/src/routes/agents.ts`), not an identity/role failure. |

---

## 6. Ranked Smallest Consistency Fixes (Not Implemented)

Ordered from smallest, highest-value consistency win to broader structural cleanup:

1. **[S] Sync `publicMessages` in `apps/web/src/lib/api.ts` with user-safe API messages.**
   Add the omitted user-safe strings from `members.ts`, `details.ts`, `agents.ts`, `attachments.ts`, `cards.ts`, and `lists.ts` (`"Only the author can edit this comment."`, `"Only the author can delete this comment."`, `"A board needs at least one owner."`, `"Membership already exists or permissions changed."`, `"Board permissions changed."`, `"Cards cannot be moved across boards."`, `"Cards cannot be copied across boards."`, `"Helicon is not configured."`, `"Cannot load Helicon overview."`, `"Choose one file."`) so the UI stops rewriting intentional messages into misleading fallbacks like `"Unable to reach Tact."` or `"Something changed. Review the latest version."`.
2. **[S] Fix undismissible `archived.error` toast in `apps/web/src/components/ArchiveDrawer.tsx`.**
   In both `ArchiveDrawer` and `ArchivedBoardsModal`, closing the toast when `archived.error` is active currently calls `action.reset()` / `restore.reset()` and leaves the toast stuck; close the modal or track a dismissed error ref (matching `Share.tsx` / `App.tsx`).
3. **[S] Add missing `if (!updated)` / `.returning()` checks on concurrent `PATCH` races.**
   Return `missing(c)` (`404`) when `UPDATE ... RETURNING` yields no row in `PATCH /api/labels/:id`, `PATCH /api/checklists/:id`, `PATCH /api/checklist/:id` (`apps/api/src/routes/details.ts`), and `PATCH /api/boards/:id/star` (`apps/api/src/routes/boards.ts`), eliminating silent `200` / `c.json(undefined)` responses.
4. **[S] Fix misleading `GET /api/search` `q` error message and align `offset` validation.**
   Give `SearchQuerySchema.q` (`packages/shared/src/index.ts`) its own search-specific messages instead of reusing `TitleSchema` (`"Title is required."`), and standardize `offset` validation between `readPage()` (`apps/api/src/lib/page.ts`) and `GET /api/search` (`apps/api/src/routes/search.ts`).
5. **[S] Add custom empty-patch `.refine()` messages and align `Content-Type` rejection on `/api/agents/tasks/:id/approve`.**
   Add explicit messages to `LabelInputSchema.partial().refine(...)` (`apps/api/src/routes/details.ts`) and `ChecklistUpdateSchema.refine(...)` (`packages/shared/src/index.ts`), and switch `POST /api/agents/tasks/:id/approve` (`apps/api/src/routes/agents.ts`) from `403 FORBIDDEN` to `415 VALIDATION_ERROR` (updating `tests/agents.test.ts`).
6. **[S] Split `503`/`502` error codes from `INTERNAL_ERROR` and stop `Agents.tsx` polling on `503`.**
   Introduce distinct `ApiErrorCode` values (or reuse a dedicated unavailable/upstream code) in `apps/api/src/errors.ts` and `apps/api/src/routes/agents.ts` instead of overloading `INTERNAL_ERROR` across `500`/`502`/`503`, and stop the 30-second `refetchInterval` in `apps/web/src/Agents.tsx` when Helicon returns `503` unconfigured.
7. **[S] Handle attachment preview/download and clipboard failures cleanly in the SPA.**
   Add `onError` fallback states to preview `<img>` elements (`BoardCanvas.tsx`, `CardDialog.tsx`, `Sections.tsx`, `Picker.tsx`), guard or handle download errors on `GET /api/attachments/:id/download` (`Sections.tsx`), and await/catch `navigator.clipboard.writeText()` before showing `"Card link copied."` (`Picker.tsx`).
8. **[S] Standardize `404` message convention and validation-vs-visibility ordering across route files.**
   Pick one convention (`"Not found."` everywhere or consistent entity-specific strings including post-write race fallbacks in `boards.ts`, `lists.ts`, `cards.ts`) and apply one consistent ordering between visibility checks and body parsing across `boards.ts`/`lists.ts`/`cards.ts` vs. `details.ts`/`members.ts`.
9. **[M] Reconcile `PATCH /api/cards/:id` `409` `{ error, current }` with `ApiErrorSchema` and fix race misattributions.**
   Either add optional `current` to `ApiErrorSchema` (`packages/shared/src/index.ts`) and wire `expectedUpdatedAt` + conflict resolution into `CardDialog.tsx`, or remove the schema deviation. In the same pass, distinguish last-owner vs. permission-change races in `apps/api/src/routes/members.ts` and concurrent-archive `404` vs. non-member `400` in `PUT /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts`).
10. **[M] Standardize Zod schema strictness/messages and optionally surface `error.fields` inline.**
    Add `.strict()` to the 6 non-strict input schemas in `packages/shared/src/index.ts`, attach user-safe messages to all remaining Zod constraints (removing raw Zod defaults from `error.fields`), and optionally expose sanitized `fields` from `apps/web/src/lib/api.ts` so modal forms (`Editor.tsx`, `Share.tsx`, `CardDialog.tsx`) can show field-level inline errors.
11. **[L] Unify workspace multi-query error presentation and atomic label create-and-attach.**
    Replace the single `refreshError` `??` chain and `failure` exclusion of `members` in `apps/web/src/App.tsx` with a small prioritized error queue so simultaneous query failures and `members` `AccessError`s are never masked, and invalidate queries on partial failure (or add a single-request create-and-attach path) in `apps/web/src/card/CardDialog.tsx`.
