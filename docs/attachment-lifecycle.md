# Tact Attachment Lifecycle & Storage Hygiene

This document traces the full lifecycle of card attachments across Cloudflare D1 (`DB`) and Cloudflare R2 (`ATTACHMENTS`) as actually implemented in the Tact Worker, SQLite migrations, and web SPA. It closes the open question from [docs/data-export-backup.md](data-export-backup.md): what happens to stored R2 objects when cards, boards, lists, comments, or attachments are removed, where orphaned objects or dangling rows can arise, what accounting exists today, and what fixes are mechanical versus policy decisions for Jakub.

For table schemas and foreign keys, see [docs/data-model.md](data-model.md). For HTTP contracts, see [docs/api-reference.md](api-reference.md). For role-by-action authorization, see [docs/roles-and-permissions.md](roles-and-permissions.md). For backup/restore mechanics, see [docs/data-export-backup.md](data-export-backup.md) and [docs/deployment.md](deployment.md). Request payload-cap and rate-limit hardening are tracked separately in the API-abuse-guards audit and are not duplicated here.

---

## 1. Full Attachment Lifecycle as Implemented

### 1.1 End-to-End Flow

```mermaid
flowchart LR
    U["Browser upload (FormData)"] -->|"POST /api/cards/:id/attachments"| A["authMiddleware + visibleCard()"]
    A -->|"1. Stream bytes first"| R2["R2 ATTACHMENTS: cards/{cardId}/{id}"]
    R2 -->|"2. Insert metadata"| D1["D1 attachments"]
    D1 -->|"On insert error: rollback delete -> fallback pending_file_deletes"| PFD["D1 pending_file_deletes"]
    D1 -->|"3. waitUntil(cleanup)"| PFD
    D1 -->|"DELETE /attachments/:id or DELETE /cards/:id"| TR["Trigger: queue_attachment_cleanup"]
    TR -->|"Same SQLite txn"| PFD
    PFD -->|"cleanup() batches of 80"| R2
```

### 1.2 Upload Path (`POST /api/cards/:id/attachments`)

Implemented in `apps/api/src/routes/attachments.ts`:

1. **Authentication & visibility check:** Global `/api/*` middleware runs `authMiddleware` (`apps/api/src/auth.ts`, mounted in `apps/api/src/index.ts`). The handler resolves the user (`account()` in `apps/api/src/lib/http.ts` → `getOrCreateUser()` in `apps/api/src/db/users.ts`) and checks `visibleCard(db, cardId, user.id)` (`apps/api/src/db/access.ts`), which requires active membership in `board_members` plus `boards.archived_at IS NULL`, `lists.archived_at IS NULL`, and `cards.archived_at IS NULL`. Both board `owner` and `member` roles may upload; outsiders and archived targets receive `404`.
2. **Binding & multipart checks:** Fails with `503 STORAGE_ERROR` if `c.env.ATTACHMENTS` is unbound. Parses `c.req.formData()` and requires a single `file` field (`400 VALIDATION_ERROR` otherwise), enforcing the existing `MAX_ATTACHMENT_BYTES` ceiling (`10 * 1024 * 1024` bytes in `packages/shared/src/constants.ts`; `bodyLimit` adds 32 KiB multipart overhead). Zero-byte files (`file.size === 0`) are allowed.
3. **Key & metadata derivation:**
   - Generates a fresh UUID v4 `id = crypto.randomUUID()`.
   - Derives the R2 key `objectKey = "cards/" + cardId + "/" + id`. Because `cardId` never changes when a card moves between lists (and cross-board card moves are rejected with `409` in `apps/api/src/routes/cards.ts`), the key remains valid across moves without rewriting R2.
   - Sanitizes `filename` via `safeName()` (`apps/api/src/routes/attachments.ts`: NFKC normalization, basename extraction across `/` and `\`, replacing control/format and `<>:"|?*` characters with `_`, trimming outer dots/whitespace, capping at 160 Unicode code points, fallback `'attachment'`).
   - Normalizes and screens `contentType` via `attachmentType()` (`apps/api/src/routes/attachments.ts`): strips MIME parameters, lowercases, enforces length ≤ 128 and MIME token syntax, and verifies the first 16 bytes against container magic signatures (`matchesImage()`) for `SAFE_IMAGE_TYPES` (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`). Invalid MIME strings or spoofed image headers are stored as `'application/octet-stream'`.
   - Captures `size: file.size`, `userId: user.id`, and `createdAt: new Date().toISOString()`. No content checksum (e.g., SHA-256) is computed or stored.
4. **R2-first two-phase write:**
   - Writes the stream to R2 first via `c.env.ATTACHMENTS.put(objectKey, file.stream(), { customMetadata: { verifiedType: row.contentType }, httpMetadata: { contentType: 'application/octet-stream' } })`. An R2 failure returns `503 STORAGE_ERROR` before touching D1.
   - Inserts `row` into D1 `attachments`. Note: `db.insert(attachments).values(row)` does **not** re-check `visibleCardQuery`; only the `card_id` FK rejects a concurrent hard-delete of the card (a concurrent card/list/board archive or member removal during upload still commits).
   - If the D1 insert throws, the catch block attempts `c.env.ATTACHMENTS.delete(objectKey)` and, if that also throws, attempts `db.insert(pendingFileDeletes).values({ objectKey }).onConflictDoNothing()` before rethrowing (`500 INTERNAL_ERROR` via `app.onError` in `apps/api/src/index.ts`).
5. **Opportunistic outbox drain & response:** Schedules `cleanup(db, c.env.ATTACHMENTS)` inside `c.executionCtx.waitUntil(...)` (falling back to `await cleanup(...)` when `executionCtx` is unavailable, such as in Vitest). Returns `201 Created` with `publicAttachment(row)` (`apps/api/src/db/details.ts`), which strips `objectKey`. Uploading an attachment does not update `cards.updated_at`.

### 1.3 Where Metadata Lives: D1 vs. R2

| Attribute / Field | Stored in D1? | Stored in R2 (`ATTACHMENTS`)? | Returned by API / Shown in Web UI |
| --- | --- | --- | --- |
| Attachment ID (`id`) | `attachments.id` (`TEXT PK`, UUID v4) | Embedded in key suffix (`cards/<cardId>/<id>`) | Returned in `Attachment.id`; used in `/api/attachments/:id/*` URLs |
| Parent card (`cardId`) | `attachments.card_id` (`FK -> cards(id) ON DELETE CASCADE`) | Embedded in key prefix (`cards/<cardId>/<id>`) | Returned in `Attachment.cardId` |
| Object key (`objectKey`) | `attachments.object_key` (`TEXT NOT NULL UNIQUE`) | Is the R2 object key | **Never returned** (`publicAttachment()` in `apps/api/src/db/details.ts` strips it) |
| Filename (`filename`) | `attachments.filename` (sanitized; original raw name discarded) | **No** | Returned in `Attachment.filename`, used in `Content-Disposition`, rendered in `apps/web/src/card/Sections.tsx` |
| Content / MIME type (`contentType`) | `attachments.content_type` (normalized & image-verified) | `customMetadata.verifiedType` = verified MIME; `httpMetadata.contentType` = always `'application/octet-stream'` | Returned in `Attachment.contentType`; gates `/preview` and cover eligibility (`SAFE_IMAGE_TYPES`) |
| Byte size (`size`) | `attachments.size` (`INTEGER`, from uploaded `File.size`) | Native R2 `object.size` (used for `Content-Length` on serve) | Returned in `Attachment.size`; formatted as KB/MB in `apps/web/src/card/Sections.tsx` |
| Uploader (`userId`) | `attachments.user_id` (`FK -> users(id)`, `ON DELETE NO ACTION`) | **No** | Returned in `Attachment.userId`; **not rendered in the web UI** (`cardDetail()` does not join `users` for attachments, and `Sections.tsx` does not display uploader) |
| Upload timestamp (`createdAt`) | `attachments.created_at` (ISO-8601 UTC; indexed in `attachments_card_idx`) | Native R2 `object.uploaded` (separate R2 clock, unused by Tact) | Returned in `Attachment.createdAt`; used for `ORDER BY created_at DESC, id DESC` in `cardDetail()`; not rendered in `Sections.tsx` |
| Card cover pointer | `cards.cover_attachment_id` (`FK -> attachments(id) ON DELETE SET NULL` in `0005_trello_parity.sql`; FK omitted in `apps/api/src/db/schema.ts`) | **No** | Returned on `Card` / `CardDetail`; rendered via `/preview` in `BoardCanvas.tsx`, `CardDialog.tsx`, `Picker.tsx` |
| Pending delete queue | `pending_file_deletes.object_key` (`TEXT PK`, no timestamp/retry count) | **No** | Never returned by API |
| Content hash / dedup key, `updated_at`, `deleted_at` | **Not stored** | R2 native `etag` only (never read or persisted by Tact) | N/A |

*(Schema sources: `apps/api/migrations/0003_card_details.sql`, `apps/api/migrations/0005_trello_parity.sql`, `apps/api/src/db/schema.ts`, `apps/api/src/routes/attachments.ts`, `apps/api/src/db/details.ts`.)*

### 1.4 Serving, Authorization & URL Expiry

All reads are proxied through the Worker (`apps/api/src/routes/attachments.ts`); the R2 bucket stays private (`README.md`, `wrangler.jsonc`, `wrangler.local.jsonc.example`):

- **Endpoints:**
  - `GET /api/attachments/:id/download` — streams `object.body` with `Content-Type: application/octet-stream`, RFC 5987 `Content-Disposition: attachment; filename="..."; filename*=UTF-8''...`, `Content-Length: String(object.size)`, `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store`.
  - `GET /api/attachments/:id/preview` — restricted to `SAFE_IMAGE_TYPES` (non-images and SVGs return `404`). Serves `Content-Type: found.file.contentType`, `Content-Security-Policy: default-src 'none'`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store`. Newly uploaded objects with matching `object.customMetadata?.verifiedType === found.file.contentType` stream directly; legacy objects without matching `customMetadata.verifiedType` are size-checked (`<= MAX_ATTACHMENT_BYTES`), buffered into Worker memory (`arrayBuffer()`), and re-verified with `matchesImage()` (`404` on mismatch).
  - Global middleware in `apps/api/src/index.ts` also adds `Referrer-Policy: strict-origin-when-cross-origin` and `X-Frame-Options: DENY` while preserving the attachment route's stricter CSP.
- **Who can fetch an attachment URL:**
  - Every request passes `authMiddleware` (`401` if unauthenticated) followed by `authorizedAttachment(c, id)` (`apps/api/src/routes/attachments.ts`), which fetches the `attachments` row and checks `visibleCard(db, file.cardId, user.id)` (`apps/api/src/db/access.ts`).
  - **Allowed:** Any current `owner` or `member` of the attachment's board **while the board, parent list, and card are all active (`archived_at IS NULL`)**.
  - **Denied:** Unauthenticated callers (`401`), signed-in non-members (`404`), removed board members (`404` immediately), and **even board owners/members while the card, list, or board is archived (`404`)**.
- **URL expiry (none — live auth instead of signed URLs):**
  - Attachment paths (`/api/attachments/<uuid>/download`, `/api/attachments/<uuid>/preview`) are **permanent, non-expiring, deterministic paths** with no presigned R2 URLs and no bearer/query tokens.
  - Because every fetch is authorized live against Cloudflare Access + D1 `board_members` + archive flags (and served with `Cache-Control: private, no-store`), revoking membership or archiving/deleting the card immediately blocks future fetches with no signed-URL expiry tail.
- **Web UI consumers:** `apps/web/src/card/Sections.tsx` (download anchor + inline image thumbnail), `apps/web/src/card/CardDialog.tsx` (card cover image), `apps/web/src/card/Picker.tsx` (cover picker thumbnails), and `apps/web/src/board/BoardCanvas.tsx` (lazy-loaded board card cover).

---

## 2. Deletion, Archive & Replace Paths

### 2.1 Behavior Matrix by Operation

| Operation | HTTP Route / Entrypoint | D1 `attachments` Outcome | R2 Object Outcome | Code Evidence |
| --- | --- | --- | --- | --- |
| **Attachment remove** | `DELETE /api/attachments/:id` (any active board member; no uploader/owner check) | Atomic `db.batch`: clears `cards.cover_attachment_id` (updating `cards.updated_at` if matched) and deletes `attachments` row; trigger `queue_attachment_cleanup` inserts `OLD.object_key` into `pending_file_deletes`. | **Hard-deleted immediately** via `await cleanup(found.db, c.env.ATTACHMENTS)` before returning `204`. Queued in `pending_file_deletes` if R2 fails or is unbound. | `apps/api/src/routes/attachments.ts`, `apps/api/migrations/0003_card_details.sql` |
| **Attachment replace** | *None (no `PUT`/`PATCH` attachment route exists)* | Rows are immutable. "Replacing" a file requires uploading a new attachment (`POST`) and separately deleting the old one (`DELETE`). | **Old object stays live & referenced** unless explicitly deleted. Re-uploading the same filename allocates a new UUID and a second R2 key (`cards/<cardId>/<newId>`). | `apps/api/src/routes/attachments.ts`, `apps/web/src/card/Sections.tsx`, `apps/web/src/card/Picker.tsx` |
| **Card cover change / clear** | `PATCH /api/cards/:id` (`coverAttachmentId: null` or another image ID) | Updates `cards.cover_attachment_id` only; `attachments` row is untouched. | **Untouched (still referenced)** as a regular card attachment. | `apps/api/src/routes/cards.ts`, `apps/web/src/card/Picker.tsx`, `apps/web/src/card/Sections.tsx` |
| **Card archive** | `PATCH /api/cards/:id` (`{ archived: true }`) or `POST /api/lists/:id/archive-cards` | Sets `cards.archived_at` only; `attachments` rows stay intact. | **Soft-hidden (preserved indefinitely).** `/download` and `/preview` return `404` while archived and resume `200` on `POST /api/cards/:id/restore`. | `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts`, `apps/api/src/db/access.ts`, `tests/card-features.test.ts` |
| **Card hard delete** *(active card, or archived card in active list)* | `DELETE /api/cards/:id` (any active board member) | Deletes `cards` row (guarded atomically by `accessibleList`). `ON DELETE CASCADE` deletes all child `attachments` rows; trigger `queue_attachment_cleanup` inserts every `OLD.object_key` into `pending_file_deletes` in the same transaction. | **Hard-deleted immediately** via `await cleanup(db, c.env.ATTACHMENTS)` before returning `204`. Queued in `pending_file_deletes` if R2 fails or is unbound. | `apps/api/src/routes/attachments.ts`, `apps/api/migrations/0003_card_details.sql` |
| **Card hard delete** *(archived card in archived list)* | `DELETE /api/cards/:id` | **Blocked (`404 Not found.`)** because `accessibleList` requires `isNull(lists.archivedAt)` — even though `GET /api/boards/:id/archived` returns the card and `ArchiveDrawer.tsx` renders a Delete button. | **Untouched** until the parent list is restored (or the card is restored, which restores the list). | `apps/api/src/routes/attachments.ts`, `apps/api/src/routes/boards.ts`, `apps/web/src/components/ArchiveDrawer.tsx`, `tests/card-features.test.ts` |
| **List archive** | `PATCH /api/lists/:id` (`{ archived: true }`) | Sets `lists.archived_at` only; child cards & `attachments` remain intact. **No `DELETE /api/lists/:id` route exists.** | **Soft-hidden (preserved indefinitely).** Returns `404` until restored. | `apps/api/src/routes/lists.ts`, `apps/api/src/db/access.ts` |
| **Board archive** | `PATCH /api/boards/:id` (`{ archived: true }`, owner-only) | Sets `boards.archived_at` only; lists, cards, and `attachments` remain intact. **No `DELETE /api/boards/:id` route exists.** | **Soft-hidden (preserved indefinitely).** Returns `404` until owner restores the board. | `apps/api/src/routes/boards.ts`, `apps/api/src/db/access.ts` |
| **Board or list hard delete** *(manual SQL only)* | Direct SQL `DELETE FROM boards` or `DELETE FROM lists` (no HTTP route) | With `PRAGMA foreign_keys = ON`, `ON DELETE CASCADE` deletes `lists` → `cards` → `attachments`, firing `queue_attachment_cleanup` for every cascaded attachment row. (With `foreign_keys = OFF`, child rows are left dangling and the trigger never fires.) | **Deferred delete (tracked in outbox, not deleted immediately):** blobs sit in R2 until the next HTTP attachment upload or card/attachment delete on *any* board triggers `cleanup()`. (If `foreign_keys = OFF`, **orphaned**.) | `apps/api/migrations/0002_board_collab.sql`, `0003_card_details.sql`, `0004_sharing.sql`, `apps/api/src/routes/attachments.ts` |
| **Comment delete** | `DELETE /api/comments/:id` (author-only) | Deletes only the `comments` row. **Comments cannot have attachments** (`attachments` has only `card_id`, no `comment_id`; comments render plain text `<p>{comment.body}</p>`). | **Unaffected / N/A.** Deleting a comment never touches `attachments` or R2. | `apps/api/src/db/schema.ts`, `apps/api/src/routes/details.ts`, `apps/web/src/card/Sections.tsx` |
| **Card copy / List copy** | `POST /api/cards/:id/copy`, `POST /api/lists/:id/copy` | Attachments and `coverAttachmentId` are **not copied** (`coverAttachmentId: null`). | **Untouched.** Source card remains the sole owner of its R2 keys (no multi-card ref-counting). | `apps/api/src/routes/cards.ts`, `apps/api/src/routes/lists.ts` |
| **Board member removed / leaves** | `DELETE /api/boards/:boardId/members/:userId` | `attachments` rows and `user_id` authorship are **preserved** (only card assignments are cleared). | **Untouched.** Remaining board members retain full access; removed user gets `404`. | `apps/api/src/routes/members.ts`, `apps/api/migrations/0003_card_details.sql` |

### 2.2 Partial-Failure & Concurrency Scenarios

Verified directly against `apps/api/src/routes/attachments.ts` and `apps/api/migrations/0003_card_details.sql`:

| Failure / Race Scenario | Exact Runtime Outcome | State Left Behind | Self-Healing? |
| --- | --- | --- | --- |
| **D1 delete commits, then `R2.delete(keys)` fails (or `ATTACHMENTS` is unbound)** | `queue_attachment_cleanup` already inserted `object_key` into `pending_file_deletes` in the delete transaction. `cleanup()` catches the R2 error, logs `console.warn('Attachment cleanup pending retry.')`, skips deleting from `pending_file_deletes`, and the route still returns `204`. | **Tracked temporary R2 orphan:** D1 `attachments` row is gone; R2 object remains; key is queued in `pending_file_deletes`. | **Only on future traffic:** retried by `cleanup()` on the next `POST /cards/:id/attachments`, `DELETE /attachments/:id`, or `DELETE /cards/:id` on *any* board. No background cron drains it during quiet periods. |
| **`R2.delete(keys)` succeeds inside `cleanup()`, then `DELETE FROM pending_file_deletes` fails** | Caught by `cleanup()`'s outer `try/catch`; logs warning and returns. | **Stale outbox entry only:** R2 object is gone, key remains in `pending_file_deletes`. | **Yes.** `R2.delete()` is idempotent, so the next `cleanup()` run deletes the outbox row cleanly. |
| **Upload: `R2.put()` succeeds, then `db.insert(attachments)` fails (concurrent card hard-delete, FK violation)** | Catch block calls `await c.env.ATTACHMENTS.delete(objectKey)`. If that fails too, inserts `objectKey` into `pending_file_deletes`. Rethrows → `500 INTERNAL_ERROR`. | Clean if rollback R2 delete succeeded; tracked in `pending_file_deletes` if R2 delete failed while D1 stayed up. | **Yes** (unless D1 itself is down — see next row). Note: caller receives `500` instead of `404` on concurrent card deletion. |
| **Upload: `R2.put()` succeeds, then D1 is unavailable AND rollback `R2.delete()` fails** | Fallback `db.insert(pendingFileDeletes)` also throws against the unavailable D1 → `500 INTERNAL_ERROR`. | **Untracked permanent R2 orphan:** blob exists in R2 with zero rows in `attachments` or `pending_file_deletes`. | **No.** Invisible to `cleanup()`. |
| **Upload: Worker crashes / times out after `R2.put()` completes and before `db.insert(attachments)` runs** (or `R2.put()` times out client-side after R2 persists) | Request aborts without reaching D1 insert or catch block. | **Untracked permanent R2 orphan:** blob exists in R2 with no D1 row and no outbox entry. | **No.** Invisible to `cleanup()`. |
| **D1 `attachments` row exists, R2 object is missing ("dangling metadata")** *(e.g., manual R2 delete, or D1 restored to a snapshot prior to a delete whose R2 purge already ran)* | `GET /api/boards/:id` still counts it in `badges.attachments`; `GET /api/cards/:id` still returns it; `GET /attachments/:id/download` and `/preview` see `object === null` and return `404 NOT_FOUND`. | **Broken UI attachment/cover** until removed. `DELETE /api/attachments/:id` still succeeds (`204`) because `R2.delete()` ignores missing keys. | **Manual only** (user deletes the broken attachment, or restores the missing blob from an external R2 backup). |
| **D1 restored from a snapshot containing old `pending_file_deletes` rows** | Next upload/delete runs `cleanup()` and issues `R2.delete()` for every restored outbox key (see also [docs/data-export-backup.md](data-export-backup.md#43-subtle-recoverability-traps)). | Purges those R2 keys even if an operator intended to recover them from R2 alongside D1. | **No** (irreversible once `cleanup()` runs). |
| **Upload / delete TOCTOU races on archive or member removal** | `POST /cards/:id/attachments` checks `visibleCard()` before parsing multipart/uploading to R2, then runs unguarded `db.insert(attachments)`. `DELETE /attachments/:id` checks `authorizedAttachment()` in a prior `SELECT` before `db.batch`. | A user concurrently removed from the board (or acting on a concurrently archived card/list/board) can still complete an in-flight upload or attachment delete. *(By contrast, `DELETE /cards/:id` re-checks `accessibleList` atomically inside the `DELETE` statement.)* | N/A |
| **Large `pending_file_deletes` backlog** | `cleanup()` runs an unbounded `for (;;)` loop in batches of 80 keys (`apps/api/src/routes/attachments.ts`), awaited synchronously on `DELETE /attachments/:id` and `DELETE /cards/:id`. | After a large bulk delete (e.g., SQL board delete or card with hundreds/thousands of files), the next delete request could hit Worker execution/subrequest limits mid-drain. Already-deleted 80-key batches are removed from D1 per iteration, so progress is preserved across retries. | Partial (requires repeated triggers). |

---

## 3. Orphan & Accounting Surface

### 3.1 Inventory of Existing Listing, Counting & Cleanup Code

Verified across `apps/api/src/`, `wrangler.jsonc`, `wrangler.local.jsonc.example`, and `package.json`:

- **R2 listing / inspection:** **None.** Nothing in the codebase calls `ATTACHMENTS.list()` or `ATTACHMENTS.head()`. The only R2 operations invoked anywhere are `put`, `get`, and `delete` (`apps/api/src/routes/attachments.ts`).
- **D1 storage accounting:** **Minimal / card-badge only.**
  - `boardCards()` (`apps/api/src/db/details.ts`) runs `(select count(*) from attachments a where a.card_id = cards.id)` for active card badges.
  - Nothing computes `sum(attachments.size)` or `count(*)` globally, per board, per user, or split by active vs. archived state.
  - Nothing queries or reports `pending_file_deletes` queue depth.
- **Scheduled jobs / cron triggers:** **None.** Neither `wrangler.jsonc` nor `wrangler.local.jsonc.example` defines `triggers.crons`, and `apps/api/src/index.ts` exports `export default app;` (HTTP `fetch` only, no `scheduled()` handler).
- **Admin routes / CLI scripts:** **None.** There is no `/api/admin/*` route, no attachment cleanup or stats endpoint, no `scripts/` directory, and no attachment maintenance script in `package.json`.
- **Only existing cleanup path:** Opportunistic `cleanup()` in `apps/api/src/routes/attachments.ts`, which drains `pending_file_deletes` only when triggered by an HTTP attachment upload or card/attachment delete. It can never detect untracked R2 orphans.

### 3.2 Storage Growth Risks

1. **Duplicate uploads & zero deduplication:** Every upload gets a new UUID key (`cards/<cardId>/<uuid>`). Uploading the same file repeatedly—even on the same card with the same filename—stores full duplicate copies in R2 and separate `attachments` rows.
2. **Indefinite retention on archived entities:** Boards and lists cannot be hard-deleted through the API, and archived cards inside archived lists return `404` on `DELETE /api/cards/:id`. All attachments under archived boards, lists, and cards stay in R2 indefinitely with no visibility into how much bucket capacity is tied up in archived content.
3. **Silent accumulation of untracked R2 orphans:** Any Worker abort/timeout after `R2.put()`, any backend-persisted `R2.put()` timeout, or any D1 outage during upload + rollback leaves an R2 object that `pending_file_deletes` never records and nothing ever sweeps.
4. **Unmonitored outbox stalls:** Failed R2 deletes log only `console.warn('Attachment cleanup pending retry.')` with no error detail, key count, timestamp, or alerting, and stay in R2 until an unrelated user performs another attachment upload or delete.
5. **No aggregate storage visibility or quotas:** Beyond the per-file size limit (covered separately by the API-abuse-guards audit), there is no count/byte visibility per card, per board, or bucket-wide.

### 3.3 Pre-Delete Safety Checklist for a Future Orphan Sweep

Because Tact writes to R2 **before** inserting into D1 and shares one bucket across active and archived boards, a naive "list R2 and delete anything missing from D1" script can destroy live uploads. Any safe orphan sweep **must** verify all of the following before deleting a single object:

1. **Enforce a minimum object-age grace period (mandatory for in-flight uploads):** Check `R2Object.uploaded` and **skip any object newer than a conservative grace window** (e.g., ≥ 1 hour, or ≥ 24 hours to absorb clock skew and retries). Otherwise, an upload that finished `R2.put()` but has not yet committed `db.insert(attachments)` looks orphaned and gets deleted mid-flight.
2. **Scope strictly to Tact's key namespace:** List with `prefix: 'cards/'` and match `^cards/[^/]+/[^/]+$` so unrelated keys or out-of-band files in the same bucket are never touched.
3. **Drain `pending_file_deletes` first:** Process the legitimate outbox before scanning for untracked orphans so normally-queued deletes are not misclassified.
4. **Compare against ALL rows in D1 `attachments` (never filter archived items):** Query `attachments.object_key` directly with **no** `archived_at IS NULL` or `visibleCard()` filter. Attachments belonging to archived boards, archived lists, and archived cards are live, restorable data—not orphans.
5. **Re-check D1 immediately before deleting each candidate batch:** R2 `list()` pagination and D1 reads are not an atomic snapshot. Re-verify `SELECT object_key FROM attachments WHERE object_key IN (...)` right before calling `R2.delete()` on any candidate keys (in chunks ≤ 80 to stay under D1's 100-parameter limit).
6. **Run dry-run / report-only first, with a hard circuit breaker:** Emit counts, total bytes, age distribution, and sample keys for both **R2-without-D1** (orphans) and **D1-without-R2** (dangling metadata) before enabling deletes. Abort automatically if candidate orphan count exceeds a safe per-run cap or percentage of total bucket objects (guards against running against the wrong D1 database, an empty local DB, or a partial read).
7. **Never auto-delete D1 rows on R2-miss:** Report D1-without-R2 dangling rows for operator review rather than deleting them automatically (a misbound bucket or transient R2 fault must never wipe D1 metadata).
8. **Coordinate with backups and restores:** Never run a destructive sweep during or immediately after a D1 restore/Time Travel operation, and keep external R2 backups ahead of destructive sweeps if deleted/orphaned blobs may need recovery.

---

## 4. Ranked Fixes (Cheapest-First)

No code, migration, or config changes are made in this document. Work below is split into **green mechanical work** (safe, unambiguous improvements) versus **product/policy decisions for Jakub**.

### 4.1 Green Mechanical Fixes (Cheapest-First)

| Rank | Fix | Scope / Files | Why It Matters |
| --- | --- | --- | --- |
| **1** | **Add Vitest coverage for R2 rollback, outbox retry, and `customMetadata` direct streaming** | `tests/card-features.test.ts` (test-only) | `TestR2Bucket` already defines `failPut`/`failDelete` flags that are never exercised (`docs/testing.md` §6 Rank 2) and omits `customMetadata`. Covers `failPut` → `503`, D1-insert-failure rollback delete, fallback `pending_file_deletes` enqueue, `failDelete` outbox retry on next write, and direct-stream preview. |
| **2** | **Add structured logging and a per-call batch cap to `cleanup()`** | `apps/api/src/routes/attachments.ts` | Replaces opaque `console.warn('Attachment cleanup pending retry.')` with structured failure context (batch size, error name/message) and caps loop iterations per HTTP request so a large backlog cannot stall or time out a `DELETE` response. |
| **3** | **Close upload/delete TOCTOU windows and sync `schema.ts` FK** | `apps/api/src/routes/attachments.ts`, `apps/api/src/db/schema.ts` | Re-check `visibleCardQuery` inside `POST /cards/:id/attachments` (`INSERT ... SELECT ... WHERE EXISTS`, returning `404` instead of `500` after rolling back R2 on concurrent card delete/archive) and inside `DELETE /attachments/:id`. Add the missing `.references(() => attachments.id, { onDelete: 'set null' })` to `cards.coverAttachmentId` in `schema.ts` to match `0005_trello_parity.sql` (no migration needed). |
| **4** | **Add a scheduled `pending_file_deletes` drain (`scheduled()` handler + cron trigger)** | `apps/api/src/index.ts`, `wrangler.local.jsonc.example` (and Jakub's `wrangler.local.jsonc`) | Ensures failed R2 deletes and any manual SQL-cascaded deletes drain automatically on a schedule (e.g., hourly/daily) instead of waiting indefinitely for the next user upload or delete. |
| **5** | **Add read-only storage & orphan accounting (dry-run reconciliation)** | Small operator script or owner-gated read-only check (after Jakub picks surface in §4.2 #5) | Reports D1 `attachments` count & `sum(size)` (active vs. archived), `pending_file_deletes` depth, R2 object count & total bytes, R2-without-D1 orphans past the grace window, and D1-without-R2 dangling rows—with zero destructive risk. |
| **6** | **Optional: add `queued_at` column to `pending_file_deletes`** | New additive migration `0008_*.sql` (alter table + recreate `queue_attachment_cleanup` trigger), `apps/api/src/db/schema.ts`, `apps/api/src/routes/attachments.ts` | Lets accounting distinguish transient recent retries from permanently stuck keys (small additive migration; only worth doing alongside Ranks 4–5). |

### 4.2 Product & Policy Decisions for Jakub

| # | Decision Area | Current Implemented Behavior | Options to Decide |
| --- | --- | --- | --- |
| **1** | **Archived-item retention & permanent delete** | Boards and lists are archive-only (attachments kept forever). Archived cards inside archived lists return `404` on `DELETE /api/cards/:id` even though `ArchiveDrawer.tsx` shows a Delete button. | (a) Allow `DELETE /api/cards/:id` on archived cards inside archived lists, or hide/disable Delete in `ArchiveDrawer.tsx` until the list is restored.<br>(b) Keep boards/lists archive-forever, add owner-only hard delete, or define an auto-purge retention TTL for archived items. |
| **2** | **Hard delete vs. soft-delete grace window for R2 blobs** | `DELETE /api/attachments/:id` and `DELETE /api/cards/:id` purge R2 blobs immediately (`await cleanup()`), so D1 Time Travel cannot recover deleted files. | (a) Keep immediate R2 purge and rely on external R2 mirror backups ([docs/data-export-backup.md](data-export-backup.md) §5 Rank 2).<br>(b) Add a soft-delete grace window (e.g., `delete_after` timestamp on `pending_file_deletes` drained by cron, or R2 versioning/lifecycle rules) so deleted files survive N days before permanent purge. |
| **3** | **Attachment & card deletion permissions** | Any board `member` can permanently delete any card or any attachment on an active card, including other users' uploads (`apps/api/src/routes/attachments.ts`; `attachments.user_id` is stored but not checked or shown in UI). | Keep collaborative delete-by-any-member, restrict attachment deletion to uploader or board `owner`, or require archiving a card before permanent delete. |
| **4** | **Deduplication, card-copy behavior & storage quotas** | No deduplication (1:1 UUID key per upload); card/list copy skips attachments; no per-card/per-board/global storage cap. | Decide whether to keep simple 1:1 storage (strongly simplifies deletion and orphan sweeps) vs. content-addressed dedup, whether card/list copy should stay attachment-free, and whether aggregate byte/count quotas are wanted beyond periodic accounting. |
| **5** | **Orphan-sweep execution surface & mode** | No sweep exists. | Choose where read-only accounting (and, once verified, any guarded orphan deletion following §3.3) should live: local CLI/operator script, Worker cron job, or `HELICON_OWNER_EMAIL`-gated admin endpoint. |
