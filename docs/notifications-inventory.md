# Tact Notifications & Activity Inventory

This document inventories every notification-relevant event in Tact, verifies what notification machinery exists today, audits where activity data and per-user preferences are stored, and ranks the gaps by user value versus engineering effort with a minimal first-slice recommendation.

Every claim below is verified directly against the Worker routes (`apps/api/src/index.ts`, `apps/api/src/routes/*.ts`), D1 schema and migrations (`apps/api/src/db/schema.ts`, `apps/api/migrations/0001_users.sql`–`0007_read_order.sql`), shared schemas (`packages/shared/src/*.ts`), Wrangler/package configs (`wrangler.jsonc`, `wrangler.local.jsonc.example`, `package.json`, `apps/api/package.json`, `apps/web/package.json`), and the React SPA (`apps/web/src/`).

**Related references:**
- D1 schema, triggers, and invariants: [docs/data-model.md](data-model.md)
- HTTP API surface and validation limits: [docs/api-reference.md](api-reference.md)
- Board roles and authorization matrix: [docs/roles-and-permissions.md](roles-and-permissions.md)
- Freshness, polling, and concurrent-edit behaviour: [docs/board-freshness-conflicts.md](board-freshness-conflicts.md)
- Frontend UI states and toast/error patterns: [docs/frontend-states.md](frontend-states.md)

---

## Executive Verdict

- **Zero notification delivery machinery exists today.** Tact has no in-app notification inbox, no activity feed, no email sending, no Web Push / Service Worker, no webhooks, no Cron Triggers (`scheduled()` handler), and no WebSockets/SSE.
- **Current D1 tables cannot drive general notifications retroactively.** All 13 tables store live entity state (plus `pending_file_deletes`, an R2 cleanup outbox). Only `comments` and `attachments` record an actor plus creation timestamp, and `cards.due_date` + `completed` can power polling-based due-date checks. Actor attribution, transition diffs (`old → new`), assignment timestamps, and `@mention` entities are not persisted anywhere.
- **Per-user preference storage is minimal and split.** D1 stores only one per-user preference (`board_members.starred`); `users` holds `(id, email, created_at)` with no timezone, handle, or notification flags. Browser `localStorage` holds only two visual toggles (`tact.glass`, `tact.focus`).
- **Recommended first slice:** An in-app notification inbox backed by a single D1 `notifications` table written atomically inside existing `db.batch()` mutations for **board invites**, **card assignments**, and **new comments** (zero external providers, secrets, DNS, or cron setup required), optionally paired with a cross-board **Due soon / Overdue** query.

---

## 1. Existing Notification & Alerting Machinery (Verified Audit)

Every channel below was checked directly in source and config rather than assumed.

| Capability | Status | Verified Code & Config Evidence |
| --- | --- | --- |
| **In-app notification inbox / bell / unread count** | **Absent** | No notification route in `apps/api/src/index.ts`, no table in `apps/api/src/db/schema.ts`, and no inbox/bell UI in `apps/web/src/components/Sidebar.tsx` or `apps/web/src/App.tsx`. (`DESIGN.md` §6 explicitly bans fake live dots and invented notification counts.) |
| **In-app activity feed / audit log** | **Absent** | No `activity`, `events`, `notifications`, or `audit_log` table in `apps/api/migrations/0001_users.sql`–`0007_read_order.sql` or `apps/api/src/db/schema.ts`. `GET /api/cards/:id` (`apps/api/src/db/details.ts`) and `Comments` (`apps/web/src/card/Sections.tsx`) show only user-authored `comments`, never system activity entries. |
| **In-app transient UI feedback & local due cues** | **Exists (local session only)** | `Toast` (`apps/web/src/components/Controls.tsx`) renders errors, refresh warnings, and local action notices (`"Card copied."`, `"Card link copied."` via `CardDialog.tsx` `notify()`). `BoardCanvas.tsx` has an `aria-live="polite"` region for keyboard moves. Overdue badges (`Badges.tsx`, `CardDialog.tsx`, `BoardViews.tsx`) and `overdue` / `dueSoon` filters (`apps/web/src/board/filters.ts`) evaluate `card.dueDate` locally via `localDay()` and a midnight `setTimeout` (`subscribeLocalDay()` in `apps/web/src/card/model.ts`). `/agents` (`apps/web/src/Agents.tsx`) polls `/api/agents/overview` every 30 s while open to show `queued` ("Ready-Approve") tasks and stale runner/quota indicators. None of these persist or deliver cross-user alerts. |
| **Email notifications (invites, updates, digests)** | **Absent** | `README.md` (`### Sharing`) explicitly states *"Tact sends no email."* `POST /api/boards/:boardId/members` (`apps/api/src/routes/members.ts`) inserts `users` + `board_members` rows silently; invitees must also be allowlisted in Cloudflare Access separately. `apps/api/package.json` depends only on `drizzle-orm`, `hono`, `jose`, and `@tact/shared` (no mail SDK). `apps/api/src/env.ts`, `wrangler.jsonc`, and `wrangler.local.jsonc.example` define no `send_email` binding, mail API secrets, or queue bindings. Email appears only as a 2-sentence note under `README.md` `## Future implementation notes`. |
| **Browser Web Push / Service Worker / PWA** | **Absent** | No Service Worker file or registration (`apps/web/public/` contains only `_headers`, `backdrop.jpg`, `tact.svg`; `apps/web/vite.config.ts` uses only `@vitejs/plugin-react`). No web app manifest in `apps/web/index.html`. Zero references to `Notification`, `PushManager`, `serviceWorker`, or VAPID keys across `apps/web/src/` and `apps/api/src/`. |
| **Webhooks / outbound HTTP callbacks** | **Absent** | No webhook tables, routes, signing secrets, or dispatcher in `apps/api/src/`. The only outbound `fetch()` in the Worker is `hub()` in `apps/api/src/routes/agents.ts` (stateless proxy to `https://helicon.jakubrasken.com`), plus JWKS fetching inside `jose`'s `createRemoteJWKSet()` (`apps/api/src/auth.ts`). |
| **Scheduled jobs / Cron Triggers / Queues** | **Absent** | `apps/api/src/index.ts` exports `export default app` (HTTP `fetch` handler only; no `scheduled()` export). Neither `wrangler.jsonc` nor `wrangler.local.jsonc.example` configures `triggers.crons`, Cloudflare Queues, or Durable Objects. The only background task mechanism in the Worker is `c.executionCtx.waitUntil(cleanup(...))` in `apps/api/src/routes/attachments.ts` draining `pending_file_deletes`. |
| **Realtime push (WebSockets / SSE / Cross-tab)** | **Absent** | No Durable Objects, WebSocket upgrades, `EventSource`, `BroadcastChannel`, or `window` `storage` listeners (verified in `apps/api/src/index.ts`, `wrangler.jsonc`, and [docs/board-freshness-conflicts.md §1.1](board-freshness-conflicts.md#11-confirmed-absence-of-realtime-push--cross-tab-sync)). Cross-user changes appear only on window-focus refetch (`['boards']`, `['board', boardId]` in `App.tsx`) or re-opening a card (`['card', id]` in `CardDialog.tsx`). |

---

## 2. Inventory of Notification-Relevant Events

The table below catalogs events users would plausibly expect notifications for, mapped to every exact code path that triggers them today and what data is lost on commit.

| Event | Trigger Endpoint(s) & File(s) | Plausible Recipients | What Persists Today | What Is Missing to Notify |
| --- | --- | --- | --- | --- |
| **Card assigned / unassigned** | `PUT`/`DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts`); legacy `PATCH /api/cards/:id` `{ assigneeId }` (`cards.ts`, replaces all `card_members`); implicit copy in `POST /api/cards/:id/copy` (`cards.ts`) & `POST /api/lists/:id/copy` (`lists.ts`); implicit unassign via triggers `clear_assignments` (`0003`) & `clear_card_members` (`0005`) on member removal | Target user(s), excluding actor self-assignment | Current `card_members(card_id, user_id)` and legacy `cards.assignee_id`; `cards.updated_at` set to `now` (plain ISO on `PUT`/`DELETE`, monotonic on `PATCH`) | Who assigned/unassigned them; timestamp of assignment; whether `PUT` actually inserted a row vs. hit `ON CONFLICT DO NOTHING`; previous assignee list on legacy `PATCH` replacement or `DELETE`. |
| **`@mention` in comment or description** | `POST /api/cards/:id/comments`, `PATCH /api/comments/:id` (`apps/api/src/routes/details.ts`); `POST /api/lists/:listId/cards`, `PATCH /api/cards/:id` (`description`, `cards.ts`) | Mentioned current board members (excluding author) | Raw text only (`comments.body` or `cards.description`) | **Mentions do not exist.** Comments render as plain text `<p>{comment.body}</p>` (`apps/web/src/card/Sections.tsx`); descriptions render via `react-markdown` with no mention plugin (`Sections.tsx`). `users` has no username/display name—only `email` (`0001_users.sql`). Needs handle/email mention syntax, autocomplete UI, membership-verified parser, and edit-diffing on `PATCH` to avoid re-notifying. |
| **Comment added (or edited)** | `POST /api/cards/:id/comments`, `PATCH /api/comments/:id` (`apps/api/src/routes/details.ts`) | Card assignees (`card_members`), prior commenters still in `board_members`, and/or board/card watchers—excluding `comment.userId` | `comments(id, card_id, user_id, body, created_at, updated_at)` | Per-recipient unread/delivery state and card/board watch/mute settings. Note: `comments` mutations do **not** bump `cards.updated_at`; `DELETE /api/comments/:id` hard-deletes the row. |
| **Due date approaching / overdue / changed** | **Time-based:** `cards.due_date` (`YYYY-MM-DD`) & `cards.completed` (`0003_card_details.sql`).<br>**Change-based:** `PATCH /api/cards/:id` `{ startDate, dueDate }` (`cards.ts`, `Dates.tsx`) | Card assignees (`card_members`), or board owner/members on unassigned cards | `cards.start_date`, `cards.due_date`, `cards.completed`, `cards.archived_at` | **No Cron Trigger / `scheduled()` handler** (`wrangler.jsonc`, `apps/api/src/index.ts`); **no index on `cards.due_date`** (`schema.ts`); date-only string with no time-of-day, no per-card reminder offset, and **no per-user timezone** (`users` has no timezone; browser uses `localDay()` while `/agents` hardcodes `Europe/Prague` in `agentsOverview.ts`); no reminder dedupe table; date edits overwrite previous value without recording actor. |
| **Board invite / role change / removal** | `POST /api/boards/:boardId/members`, `PATCH /api/boards/:boardId/members/:userId`, `DELETE /api/boards/:boardId/members/:userId` (`apps/api/src/routes/members.ts`) | Invitee or target member; optionally board owners when a member leaves | `board_members(board_id, user_id, role, starred, created_at)` (`created_at` is written on insert and never read) | Inviter `user_id`; role-change timestamp/actor/previous role; removal/leave event (row is hard-deleted). **Cloudflare Access trap:** `POST .../members` auto-provisions `users` (`getOrCreateUser`), but does **not** allowlist the email in Cloudflare Access (`auth.ts`, `README.md`), so an external invite link fails at Access unless separately allowlisted. |
| **Card moved (across lists / bulk / restored)** | `PATCH /api/cards/:id/move` (`apps/api/src/routes/cards.ts`); `POST /api/lists/:id/move-cards`, `POST /api/lists/:id/sort` (`apps/api/src/routes/lists.ts`); `POST /api/cards/:id/restore` (`cards.ts`, can also restore archived parent list) | Card assignees (primarily on **cross-list** transitions like `Doing → Done`, not within-list rank reorders or sorts) | Current `cards.list_id`, `cards.position`, `cards.updated_at` | Previous `list_id` (and whether `list_id` changed vs. rank-only reorder), actor `user_id`, and move timestamp (overwritten by any later edit). |
| **Item completed (card or checklist item)** | Card: `PATCH /api/cards/:id` `{ completed }` (`cards.ts`; UI triggers: `quickComplete` in `App.tsx`, `BoardTableView` in `BoardViews.tsx`, `Title` in `CardDialog.tsx`).<br>Checklist item: `PATCH /api/checklist/:id` `{ completed }` (`details.ts`; UI: `Item` in `Sections.tsx`) | Card assignees / co-collaborators (excluding actor) | Current boolean `cards.completed` (+ `cards.updated_at`) and `checklist_items.completed` (no timestamp at all on `checklist_items`) | Actor `user_id`, completion timestamp, and transition check (`false → true` vs. idempotent `{ completed: true }` or re-open `true → false`). |
| **Card created / archived / deleted** *(secondary)* | `POST /api/lists/:listId/cards` (`cards.ts`), `PATCH /api/cards/:id` `{ archived: true }` (`cards.ts`), `POST /api/lists/:id/archive-cards` (`lists.ts`), `DELETE /api/cards/:id` (`attachments.ts`) | Board watchers or card assignees (for archive/delete) | `cards.created_at` (never returned by API; only read by list sort), `cards.archived_at`; `DELETE` cascades all child rows | No `created_by` / `archived_by` / `deleted_by` actor columns; `DELETE /api/cards/:id` erases card + `card_members` immediately before any async reader could look them up. |
| **Attachment uploaded / deleted** *(secondary)* | `POST /api/cards/:id/attachments`, `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts`) | Card assignees (excluding uploader/deleter) | `attachments(user_id, filename, created_at)` on upload; hard-deleted on `DELETE` | Upload does not bump `cards.updated_at`; deletion records no actor/filename in D1 (only `object_key` enters `pending_file_deletes`). |
| **Board archived / restored / edited** *(secondary)* | `PATCH /api/boards/:id`, `POST /api/boards/:id/restore` (`apps/api/src/routes/boards.ts`) | All `board_members` except acting owner | `boards.updated_at` (written, never read), `boards.archived_at` | Actor `user_id` and previous title/state. Also note: while a board is archived, `visibleBoard()` (`apps/api/src/db/access.ts`) returns `404` for all non-restore board endpoints. |
| **Helicon agent task `queued` / runner stale** *(external)* | Stateless proxy `GET /api/agents/overview` (`apps/api/src/routes/agents.ts`, `packages/shared/src/agents.ts`) | `HELICON_OWNER_EMAIL` only | **Not persisted in D1.** Lives only in external Helicon hub (`https://helicon.jakubrasken.com`) and TanStack Query memory while `/agents` is open | Tact has no webhook receiver from Helicon and no cron poller; queued "Ready-Approve" tasks are only seen when `/agents` is open (30 s poll in `apps/web/src/Agents.tsx`). |

---

## 3. Where Activity Data Is Recorded Today & Sufficiency Assessment

### 3.1 Audit of Timestamps & Attribution Across All 13 D1 Tables

Verified against `apps/api/src/db/schema.ts` and `apps/api/migrations/0001_users.sql`–`0007_read_order.sql`:

| Table | Actor / User Columns | Timestamp Columns | Mutation Style | Usable to Drive Notifications? |
| --- | --- | --- | --- | --- |
| `users` | `id` (self) | `created_at` | Insert once (`getOrCreateUser`) | Recipient lookup (`email`) only; no timezone or preferences. |
| `boards` | None | `created_at`, `updated_at` *(never read)*, `archived_at` | Overwrite in place | **No** — no actor, no diff, no history. |
| `board_members` | `user_id` (member, not inviter) | `created_at` *(never read)* | Insert / update `role` & `starred` / hard delete | **Partial (weak)** — `created_at` marks join time, but lacks inviter `user_id`, role-change time, and deletion records. |
| `lists` | None | `created_at` *(never read)*, `updated_at` *(never read)*, `archived_at` | Overwrite in place | **No** — no actor or history. |
| `cards` | `assignee_id` *(legacy current assignee, not creator/editor)* | `created_at` *(sort only)*, `updated_at`, `archived_at`, `start_date`, `due_date` | Overwrite in place / hard delete (`DELETE /cards/:id`) | **Partial (due dates only)** — `due_date` + `completed` + `archived_at IS NULL` can drive scheduled due-date queries once indexed, but `updated_at` is overwritten in place, lacks an actor, and is untouched by child-table mutations (labels, checklists, comments, attachment upload, member-removal triggers). |
| `card_members` | `user_id` (current assignee, not assigner) | **None** | Insert / hard delete | **No** — no timestamp and no assigner ID. |
| `labels` | None | **None** | Overwrite / hard delete | **No.** |
| `card_labels` | None | **None** | Insert / hard delete | **No.** |
| `checklists` | None | **None** | Overwrite / hard delete | **No.** |
| `checklist_items` | None | **None** | Overwrite / hard delete | **No** — checking an item leaves zero timestamp or actor in D1. |
| `comments` | **`user_id`** (author) | **`created_at`**, `updated_at` | Append on create; overwrite `body` on edit; hard delete | **Partial (best signal in D1)** — can list recent comments by author and timestamp, but lacks per-recipient read state, edit history, and soft-delete retention. |
| `attachments` | **`user_id`** (uploader) | **`created_at`** | Append on upload; hard delete | **Partial** — records uploader + time while the file exists; vanishes on `DELETE`. |
| `pending_file_deletes` | None | **None** | Outbox insert / batch delete | **No** — operational R2 cleanup queue only. |

### 3.2 Sufficiency Verdict

**Existing D1 data is not sufficient to drive a general notification system.**

1. **Missing actors:** 10 of 13 tables store no acting-user ID. Without `actor_id`, Tact cannot suppress self-notifications (e.g., assigning yourself or moving your own card) or render who took an action.
2. **In-place overwrites & hard deletes:** Moving a card, completing a card/checklist item, changing a due date, or changing a member's role overwrites the prior value in place. Deleting a card (`DELETE /api/cards/:id`), comment, attachment, or board member removes the rows immediately (with `ON DELETE CASCADE`), so an async/polling reader cannot reconstruct what disappeared or who was assigned before deletion.
3. **Zero read/delivery tracking:** No table records per-user `read_at`, `seen_at`, or reminder `sent_at` watermarks—so even the two partially suitable sources (`comments` and `cards.due_date`) cannot track unread state or prevent duplicate reminders without new D1 storage.
4. **Only exception:** A live, read-only **"Due soon / Overdue" view** across a user's boards is computable from current tables (`board_members` → `boards` → `lists` → `cards` + `card_members`) without an event log, though it would benefit from an index on `cards(due_date)` (current `cards_list_id_idx` leads with `list_id`).

---

## 4. Per-User Preference Storage Inventory

Audited across `apps/api/src/db/schema.ts`, `apps/api/routes/*.ts`, `apps/web/src/components/Preferences.tsx`, `apps/web/index.html`, and `apps/web/src/App.tsx`:

| Storage Location | Key / Column | Scope | What It Stores | Useful for Notifications? |
| --- | --- | --- | --- | --- |
| **D1 `board_members.starred`** (`0005_trello_parity.sql`, `PATCH /api/boards/:id/star` in `apps/api/src/routes/boards.ts`) | `starred` (`INTEGER NOT NULL DEFAULT 0`) | Per `(board_id, user_id)` | Boolean star flag controlling sidebar/overview sort order (`starred DESC, boards.created_at ASC`). | **Only server-persisted per-user preference in Tact.** Shows the exact per-board-per-user pattern where a future `muted` or `watch_level` column could live, but does not govern notifications today. |
| **Browser `localStorage`** (`apps/web/src/components/Preferences.tsx`, pre-paint bootstrap in `apps/web/index.html`) | `tact.glass` (`'clear' \| 'frosted'`), `tact.focus` (`'true' \| 'false'`) | Per browser origin/device (not tied to `users.id`) | Purely visual glass opacity and focus-dimming toggles. Swallows storage exceptions; no cross-tab `storage` listener; not rendered on `/agents`. | **No** — server-side delivery and cross-device inbox settings cannot read browser `localStorage`. |
| **Ephemeral React state** (`App.tsx`, `CardDialog.tsx`, `Sections.tsx`) | `view`, `filter`, `showComments`, `hideChecked` | Current component mount only | Transient UI toggles reset on navigation or reload. | **No.** |

**Confirmed absent (no code or schema exists):**
- No `user_preferences` or `notification_preferences` table in D1.
- No per-user timezone, quiet hours, or digest schedule (`users` has only `id`, `email`, `created_at` in `apps/api/migrations/0001_users.sql`).
- No per-board or per-card watch/mute flags.
- No per-event or per-channel (in-app / email / push) opt-in/opt-out settings.
- No email unsubscribe tokens or suppression records.

---

## 5. Gaps Ranked by User Value vs. Effort

Effort scale: **`S`** = small (≤1–2 days, 1 migration or none, isolated surface); **`M`** = medium (several days, new schema + API + UI or external integration); **`L`** = large (multi-part infrastructure, lifecycle/delivery edge cases, ongoing operational surface).

| Rank | Gap | User Value | Effort | Rationale & Concrete Codebase Prerequisites |
| --- | --- | --- | --- | --- |
| **1** | **Event capture + in-app notification inbox** (unread count, mark read, deep links to card/board) | **High** | **M** | Unlocks cross-user and Jakub-plus-agent awareness entirely inside Tact's existing Worker + D1 + Cloudflare Access boundary—no external providers, secrets, DNS, or push certificates. Requires 1 D1 migration (`notifications`), atomic inserts in existing route `db.batch()` writes, 2–3 `/api/notifications*` endpoints, and a compact UI popover/drawer. |
| **2** | **Cross-board due-date / overdue surfacing & optional scheduled reminders** | **High** | **S** *(in-app view)* / **M** *(scheduled cron reminders)* | High value even on **solo personal boards** (where peer-triggered notifications don't fire). **Tier A (`S`):** Cross-board `GET /api/cards/due` (or inbox tab) querying active non-completed cards with `due_date` + an index on `cards(due_date)`—no cron or timezone migration needed if filtered by client `today`. **Tier B (`M`):** Proactive timed reminders require adding a `scheduled()` handler to `apps/api/src/index.ts`, `triggers.crons` in `wrangler.local.jsonc`, per-user timezone, and a reminder dedupe table. |
| **3** | **Server-side per-user notification preferences & board mute** | **Medium-High** | **S** | Prevents noise before enabling high-frequency events (card moves/completions) or outbound channels. Add `user_preferences` (timezone, channel/event toggles) and optional `board_members.muted` column alongside `starred` (`0005_trello_parity.sql`), exposed via `GET`/`PATCH /api/me/preferences` and a section in `Preferences.tsx` (or account modal). |
| **4** | **Transactional email delivery** (invites, assignments, comments, daily due digest) | **Medium-High** | **M–L** | Reaches users when Tact is closed, but introduces significant operational surface: email provider binding/secret (e.g., Cloudflare Email Service or third-party API), SPF/DKIM/DMARC setup, durable outbox/retry (like `pending_file_deletes` or Cloudflare Queues), rate limits, unsubscribe tokens, content-redaction policy (`README.md`: *"Avoid leaking board content in messages"*), and **Cloudflare Access alignment** (invited emails still fail Access login unless allowlisted). |
| **5** | **`@mention` parsing, autocomplete & mention notifications** | **Medium** | **M** | Valuable on active shared boards, minimal value on solo boards. Requires either adding user handles/display names or email-based `@` autocomplete in `Sections.tsx` (`Comments` / `Description`), rendering highlighted mentions safely, parsing and checking `board_members` membership server-side on `POST`/`PATCH`, and diffing edited text so edits don't re-notify already-mentioned users. |
| **6** | **Per-card activity history log** (visible inside `CardDialog`) | **Medium-Low** | **S–M** | Helpful audit trail for moves, completions, assignments, and agent edits, sharing write hooks with Rank 1—but distinct from recipient-targeted notifications (passive card timeline rather than unread inbox). |
| **7** | **Outbound webhooks** (e.g., to ntfy, Slack, Discord, or Helicon) | **Low-Medium** | **M** | Flexible personal/team escape hatch for off-app alerts without email infrastructure, but requires webhook CRUD + secrets, HMAC signing, SSRF URL validation, async `waitUntil`/Queue retries, and failure tracking. |
| **8** | **Browser Web Push (Service Worker + VAPID) & Realtime WebSockets (Durable Objects)** | **Low-Medium** | **L** | Highest complexity and maintenance burden: requires PWA manifest + Service Worker (`apps/web/`), VAPID keys, `push_subscriptions` lifecycle/410 pruning, iOS Safari PWA install caveat, and/or Durable Objects + authenticated WebSocket fan-out (`README.md` future note). Only worth considering after Ranks 1–4 exist and prove insufficient. |

---

## 6. Minimal First Slice Recommendation

Build **Rank 1 (In-App Notification Inbox for 3 high-signal events)** before adding email, cron triggers, mentions, or push.

### Scope of Slice 1

1. **One D1 migration (`0008_notifications.sql`):**
   - Create `notifications(id, user_id, actor_id, board_id, card_id, type, payload, created_at, read_at)` with foreign keys to `users(id)` (`ON DELETE CASCADE`), `boards(id)` (`ON DELETE CASCADE`), and `cards(id)` (`ON DELETE CASCADE`, nullable for board-level events like invites).
   - Add covering/lookup index `notifications_user_idx ON notifications(user_id, read_at, created_at DESC, id DESC)`.
   - Zero changes to existing 13 tables, zero new Worker secrets or Wrangler bindings.
2. **Emit inside existing atomic writes for exactly 3 events (suppressing `recipient === actor`):**
   - **`board_invited`** — `POST /api/boards/:boardId/members` (`apps/api/src/routes/members.ts`) for `invitee.id` when the `INSERT ... RETURNING` actually inserts a row.
   - **`card_assigned`** — `PUT /api/cards/:cardId/members/:userId` (only when newly inserted, not on idempotent conflict) and `PATCH /api/cards/:id` `{ assigneeId }` (when non-null and not already assigned) in `apps/api/src/routes/cards.ts`.
   - **`card_commented`** — `POST /api/cards/:id/comments` (`apps/api/src/routes/details.ts`) for current `card_members` and prior `comments.user_id` authors who are still in `board_members`, excluding `user.id`.
3. **Minimal API routes (mounted under `/api` in `apps/api/src/index.ts`, reusing `authMiddleware` and `readPage()`):**
   - `GET /api/notifications` — returns caller's recent notifications (paginated, joining `board_members` + `boards.archived_at IS NULL` so revoked or archived boards never leak titles/excerpts) plus unread count.
   - `PATCH /api/notifications/:id` (`{ read: true }`) and `POST /api/notifications/read-all`.
4. **Minimal Web UI (`apps/web/src/`):**
   - Add an Inbox/Bell button with the real unread count (zero fake dots, adhering to `DESIGN.md` §6) in `Sidebar.tsx` / workspace header, opening a `SmokedMenu` popover or modal.
   - Clicking an item marks it read and navigates to `/boards/:boardId/cards/:cardId` (or `/boards/:boardId` for invites).
   - Query `['notifications']` with `refetchOnWindowFocus: true` (matching `['boards']` and `['board', boardId]` in `App.tsx`) so switching back to Tact surfaces new alerts without polling or WebSockets.
   - *(Optional low-cost companion inside the same popover: a second **"Due soon"** tab backed by a live `GET /api/cards/due` query + `cards(due_date)` index so solo boards also benefit immediately without needing a Cron Trigger.)*

### Product Decisions Needed Before Implementing Slice 1

1. **Solo + Agents vs. Multi-User priority:** If Tact is mostly single-user with occasional sharing, prioritize the cross-board **Due soon / Overdue** surface alongside (or ahead of) peer events.
2. **Agent identity vs. self-suppression:** If agents write to Tact via `/api/*` using Jakub's own authenticated email (`DEV_USER_EMAIL` or Access identity), suppressing `actor_id === user_id` would also silence agent-authored comments and assignments. Decide whether agents will use a distinct email/principal or whether agent-originated writes should opt in to notifications.
3. **Retention policy:** Decide whether notifications should auto-prune (e.g., delete read items older than 30–90 days or cap rows per user during write/read) to keep D1 compact.
4. **Off-app delivery direction (for Slice 2+):** If off-app alerts are wanted later, choose between transactional email (requires provider + DNS + Access invite alignment + `README.md` content-redaction rule) versus a lightweight personal webhook/push bridge (e.g., ntfy/Slack/Discord), and confirm whether `/agents` `queued` Helicon tasks should stay owned by Helicon or also trigger Tact alerts.
