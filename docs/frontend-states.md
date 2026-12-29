# Tact Frontend UI States Reference

This document inventories what users actually see in the Tact web app (`apps/web/src/`) when data is loading, empty, stale, offline, or failing, plus how mutations report progress and recover from errors. Every behaviour below is verified directly against the current frontend source files.

For authorization rules and UI-vs-API permission gaps, see [docs/roles-and-permissions.md](roles-and-permissions.md). For search/filter matching semantics, see [README.md](../README.md#search-and-board-filters).

---

## 1. Global Data, Error & Recovery Plumbing

All frontend queries and mutations share a single TanStack Query client and `fetch` wrapper:

- **Query defaults (`apps/web/src/lib/api.ts`)**: `retry: false`, `refetchOnWindowFocus: false`, `networkMode: 'always'` (on both queries and mutations). Requests are never automatically retried and are never paused when `navigator.onLine === false`; offline requests fail immediately via `fetch` rejection.
- **Window-focus refresh**: Enabled **only** on `['boards']` and `['board', boardId]` (`apps/web/src/App.tsx`). All other queries (`me`, `members`, `card`, `archived`, `search`, `agents`) do not refetch on window focus.
- **Pagination loading (`apps/web/src/lib/api.ts`)**: `api()` eagerly loops through `X-Next-Offset` pages for `GET` requests before resolving, keeping callers in `isPending` until all pages finish; an error on a later page fails the entire query.
- **Error message allowlist (`apps/web/src/lib/api.ts`)**:
  - Network failure / offline (`fetch` throws): `TypeError('Unable to reach Tact.')`
  - `401`: `AccessError('Sign in again. Copy any unsaved text before reloading.')`
  - `403`: `AccessError(apiErrorMessage(data) || 'You do not have permission for this action.')`
  - Other non-OK or empty JSON responses: `Error(apiErrorMessage(data) ?? 'Unable to reach Tact.')`, where `apiErrorMessage` passes through 14 allowlisted server strings plus generic fallbacks for `VALIDATION_ERROR`, `CONFLICT`, and `NOT_FOUND`.
- **Unhandled crashes & promise rejections (`apps/web/src/Recovery.tsx`, `apps/web/src/main.tsx`)**:
  - React ErrorBoundary (`Recovery`) catches render crashes, displays a full-page `role="alert"` screen (`"Tact couldn’t display this page."`), dumps in-memory drafts registered via `useRecoveryDraft` (`Title`, `Description`, `Comment`, `Edited comment`) into read-only `<textarea>` fields, and offers a `Reload` button.
  - `RejectionNotice` listens for `window` `unhandledrejection` and portals a sticky `Toast` (`"Something went wrong. Check your changes and try again."`) into `dialog[open]` if one is open, else `document.body`.
- **Unknown routes (`apps/web/src/App.tsx`)**: `<Routes>` defines `/agents`, `/`, `/boards/:boardId`, and `/boards/:boardId/cards/:cardId` with no `*` catch-all route. Any unmatched path renders a blank screen (no sidebar, no error, no navigation).

---

## 2. Per-View / Surface State Matrix

### 2.1 Workspace Overview (`/`) & Board Views (`/boards/:boardId`)

**Files**: `apps/web/src/App.tsx`, `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/board/BoardViews.tsx`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/Editor.tsx`, `apps/web/src/board/BoardCanvas.module.css`, `apps/web/src/App.module.css`

| State | What the user sees | Code notes |
| --- | --- | --- |
| **Loading** | Sidebar and top header render immediately (no skeletons). Main content shows a single top-left-margined spinning `LoaderCircle` (`aria-label="Loading"`) while `boards.isPending \|\| (boardId && current.isPending)`. Switching to Board view for the first time also hits `<Suspense>` fallback with another `LoaderCircle` while `BoardCanvas` downloads. Because `current` uses `gcTime: 0`, revisiting any previously opened board shows the spinner again. | **Layout shifts**: (1) While `board` is pending on `/boards/:boardId`, the header crumb title is blank and the right header shows Overview's `Archived` + `New board` pills before swapping to `Filter`, member avatars, and `Share board`/`Members`, while star + actions icons appear beside the crumb. (2) Member avatar stack appears asynchronously when `members` resolves. (3) Sidebar `Boards` section and bottom account block pop in when `boards`/`me` resolve. (4) Card cover `<img>` elements (`BoardCanvas.tsx`, `loading="lazy"`) have `max-height: 152px` without a fixed height or aspect ratio, shifting lane height on decode. |
| **Empty** | **Overview** (0 boards): Greeting, `"0 boards"`, and the dashed `"Create board"` tile (plus header `"New board"` and sidebar `+`). No explanatory copy.<br>**Board canvas**: 0 lists shows only the dashed `"Add list"` button on an empty canvas. A list with 0 cards (either genuinely empty or filtered down to 0) shows its header (`0` count, `+`, menu) and an empty 24 px drop area—no empty-list text and no inline filter-reset cue beyond the hero count (`"0 of N cards"`).<br>**Table view** (`BoardTableView`): Single row reading `"No matching cards"`, even on a brand-new board with no active filters; no CTA.<br>**Calendar view** (`BoardCalendarView`): Full month grid with blank day cells; shows non-interactive `"{N} without due date"` in the toolbar only when unscheduled cards exist. No empty-state text or clear-filters CTA. | Empty and filtered-empty states are conflated in Table view and silent in Board and Calendar views. |
| **Error** | **Initial load failure or any `AccessError` (`401`/`403`)** on `me`, `boards`, or `current`: Main pane is replaced by inline `role="alert"` (`styles.failure`) showing `{failure.message}` + primary `Retry` button (`client.refetchQueries({ type: 'active' })`).<br>**Non-fatal refetch error** (when cached data already exists, or `members.error`): Keeps cached board rendered and shows a sticky bottom floating `Toast` (`"Couldn’t refresh. ..."` or `"Couldn’t load board members. ..."`), suppressed when an `error`, `failure`, `card`, or `share` dialog is open. No retry button.<br>**Missing card URL** (`/boards/:boardId/cards/:cardId` not found on loaded board): Sticky bottom `Toast` `"Card unavailable."`; dismissing navigates to `/boards/:boardId`.<br>**Mutations**: Floating `Toast` (5 s auto-dismiss, no retry) in `App.tsx`, or inline `.modal .toast` (sticky, no retry) in `Editor.tsx`. | On `401`, `Retry` refetches `/api/*` via `fetch` instead of reloading the page to trigger Cloudflare Access login. On invalid `/boards/:boardId` (`404`), `"Item not found."` offers `Retry` but no inline link back to Overview (sidebar remains usable). If `me` fails with a non-`AccessError` while `boards` succeeds, `failure` still blocks the whole workspace. |
| **Stale / Offline** | `boards` and `current` refetch silently on window focus (no in-flight refresh indicator). If offline or a focus refetch fails, cached data stays visible and interactive, with the dismissible `"Couldn’t refresh. Unable to reach Tact."` toast. No `navigator.onLine` listener or persistent offline banner. Navigating to another board while offline fails immediately (`gcTime: 0`, `networkMode: 'always'`) into the inline `failure` screen. | `App.tsx` keeps `dialogBoard = current.data` even after an `AccessError` so an open `CardDialog` stays mounted and local drafts survive. |

---

### 2.2 Card Detail (`/boards/:boardId/cards/:cardId`)

**Files**: `apps/web/src/card/CardDialog.tsx`, `apps/web/src/card/Sections.tsx`, `apps/web/src/card/Picker.tsx`, `apps/web/src/card/Dates.tsx`, `apps/web/src/card/Card.module.css`, `apps/web/src/App.tsx`

| State | What the user sees | Code notes |
| --- | --- | --- |
| **Loading** | **First-time bundle load**: `<Suspense fallback={null}>` in `App.tsx` shows **nothing** while `CardDialog`'s lazy chunk downloads.<br>**Card fetch**: Native `<dialog>` opens immediately showing only the list name pill + close `X` in the header and a centered `LoaderCircle` (`aria-label="Loading card"`), even though `summary` (title, description, dates, cover) is already in the board cache. `gcTime: 0` causes this spinner on every card open.<br>**Markdown renderer**: `react-markdown` is `React.lazy` with `<Suspense fallback={text}>`, briefly flashing raw Markdown before formatted HTML.<br>**Saving**: Small `LoaderCircle` (`aria-label="Saving"`) appears in the dialog header during any card mutation. | **Layout shift**: When a card with a cover transitions from loading to loaded, the 54 px color bar or 156 px image cover inserts above the header. Loaded sheet cover (`156px`) and attachment thumbnails (`34×26`, `54px`) have fixed heights so image decoding does not shift layout. |
| **Empty** | **Description**: Dashed/soft button CTA `"Add a more detailed description…"`.<br>**Properties** (Members, Labels, Dates): Section omitted until populated; quick-action pills above serve as CTAs.<br>**Attachments**: Whole `Files` section returns `null` when empty (paperclip button or drag-and-drop onto details; `onDragOver` has no visual drop highlight).<br>**Checklists**: Hidden until created. A new empty checklist shows `"0%"`, empty `<progress>`, and `"Add an item"`. When `"Hide checked"` hides all items, no hidden-items notice appears.<br>**Comments**: Shows only the `"Write a comment…"` textarea with blank space below when 0 comments exist.<br>**Pickers**: `Labels` shows only `"Create label"` when none exist; `Cover` hides the image-thumbnails grid when no image attachments exist. | `CardDialog` does not open at all if `me.data` has not resolved yet (`card && dialogBoard && me.data` in `App.tsx`). |
| **Error** | **Initial load failure** (`detail.error`): Renders a bare `Retry` button (`className="subtle"`) directly inside `.sheet` (no wrapper padding/layout) alongside a sticky floating `Toast` at the bottom whose dismiss `X` **closes the entire card dialog** (`close()`).<br>**Background workspace/detail error** after load (`warning`): Sticky `Toast` inside the sheet; manual dismiss, no retry.<br>**Mutation error** (`error`): Sticky `Toast` inside the sheet; cleared on manual dismiss or next `write()`. Precedence is `error \|\| warning \|\| notice` (only one toast shown at a time).<br>**Attachment `> 10 MB`**: Client-side validation sets error toast `"Files must be 10 MB or smaller."`.<br>**Silent / unhandled failures**: (1) `Copy link` (`Picker.tsx`) ignores `navigator.clipboard?.writeText` rejection/unavailability and always displays `"Card link copied."` (3 s status toast). (2) Preview `<img>` elements (`CardDialog.tsx`, `Sections.tsx`, `Picker.tsx`) have no `onError` handler. (3) Attachment download is a raw `<a href="/api/attachments/.../download" download>` link, so API errors are not caught by the SPA. | On `409` (`"Card changed. Review the latest version."`) or `404`, `CardDialog` displays the error toast but does **not** automatically refetch `detail`; the user must close and reopen the card to see the latest version. |
| **Stale / Offline** | `['card', summary.id]` inherits `refetchOnWindowFocus: false` and sets `gcTime: 0`. Once open, the card never refreshes on focus or interval until a mutation succeeds or the dialog is reopened. If the background board refetches on focus and fails, `workspaceError` surfaces as the `warning` toast while the card stays mounted and editable. | Unsaved drafts in `Title`, `Description`, `Comment`, and `Edited comment` register with `useRecoveryDraft` (`Recovery.tsx`) for crash recovery and survive `workspaceError` while the dialog stays open. |

---

### 2.3 Global Search & Board Filters

**Files**: `apps/web/src/components/Search.tsx`, `apps/web/src/board/FilterMenu.tsx`, `apps/web/src/board/filters.ts`, `apps/web/src/App.tsx`

| State | What the user sees | Code notes |
| --- | --- | --- |
| **Loading** | **Search modal (`Search.tsx`)**: 180 ms debounce before `useInfiniteQuery` (`gcTime: 0`) fires. During those 180 ms, `query !== value`, so previous results disappear into a blank area with **no spinner**. Once `query === value && search.isFetching`, renders `LoaderCircle` (`aria-label="Searching"`) below existing results (if paginating via `"Show more"`) or alone (for a new query).<br>**Board filters (`FilterMenu.tsx`)**: Instant client-side filtering over cached `board`. However, `members` loads via a separate query (`App.tsx`); if **Filter → Members** is opened while `members` is pending, there is **no spinner**—only `"Unassigned"` appears. | Closing/reopening `Search` resets text and refetches (`gcTime: 0`). |
| **Empty** | **Search modal**: Before typing, blank area below input (placeholder reads `"Card title"`, even though search matches title and description). On 0 results: `<p role="status" aria-live="polite">No cards found</p>`, no CTA.<br>**Filter menu**: `Labels` submenu shows `"No labels on board yet"` below `"No labels"` when no active card has labels (board labels unused on active cards are also absent because `FilterMenu` collects labels from `card.badges.labels`). `Members` submenu shows only `"Unassigned"` when `members` is empty/loading/errored—no empty/error text. `"Clear filters"` is only inside the dropdown menu, not on the board canvas/table/calendar. | See §2.1 for how Board, Table, and Calendar views each render 0 filtered results differently. |
| **Error** | **Search modal**: Inline `.modal .toast` (`search.error.message`) when `value === query`. **No retry button**. Dismissing the toast calls `setText('')`, **erasing the user's search query**. If `"Show more"` fails, earlier pages stay visible and `"Show more"` stays clickable (acting as an unlabeled retry).<br>**Filter menu**: No in-menu error display; `members.error` appears only in `App.tsx`'s bottom toast (if not suppressed by another dialog/error). | Filter menu can silently show an incomplete member list if `members` failed and the workspace toast was dismissed or suppressed. |
| **Stale / Offline** | **Search**: No focus refetch; offline fails after the 180 ms debounce with `"Unable to reach Tact."`.<br>**Filters**: Works offline on cached board data; resets automatically when `boardId` changes (`App.tsx`). | — |

---

### 2.4 Archive (`ArchiveDrawer` & `ArchivedBoardsModal`)

**Files**: `apps/web/src/components/ArchiveDrawer.tsx`, `apps/web/src/components/ArchiveDrawer.module.css`

| State | What the user sees | Code notes |
| --- | --- | --- |
| **Loading** | **`ArchiveDrawer`** (board archived items): Opens modal with `"Cards 0"` / `"Lists 0"` tabs (counts flash `0` before data arrives) and `LoaderCircle` (`aria-label="Loading archived items"`). `gcTime: 0`.<br>**`ArchivedBoardsModal`** (overview archived boards): Opens modal with heading and `LoaderCircle` (`aria-label="Loading archived boards"`). `gcTime: 0`. | Every open refetches from server. |
| **Empty** | Centered muted text: `"No archived cards"`, `"No archived lists"`, or `"No archived boards"`. No CTA. | — |
| **Error** | **Two shared bugs on query load failure (`archived.error`) in both modals**:<br>1. Because `archived.isPending` becomes `false` and `cards`/`lists`/`list` fall back to `[]`, the modal renders **both** the empty state (`"No archived cards"` / `"No archived boards"`) **and** the inline `.modal .toast` error.<br>2. Clicking dismiss (`X`) on the toast calls `action.reset()` / `restore.reset()`, which **does not clear `archived.error`**, leaving the toast undismissible until the modal is closed. **No retry button**.<br>**Mutation errors** (restore / permanent delete): Inline `.modal .toast`, dismissible via `action.reset()` / `restore.reset()`, no retry button. Deleting an archived card inside an archived list returns `404` → `"Item not found."` (see [docs/roles-and-permissions.md §3.1](roles-and-permissions.md#31-ui-offers-something-the-api-forbids-or-rejects)). | `ArchiveDrawer` blocks closing the modal while `action.isPending`; `ArchivedBoardsModal` passes `close={close}` directly to `<Modal>`, allowing close while `restore.isPending`. |
| **Stale / Offline** | `gcTime: 0`, no focus refetch. Open modal keeps loaded items visible if network drops; mutations fail with `"Unable to reach Tact."`. | — |

---

### 2.5 Agents Overview (`/agents`)

**Files**: `apps/web/src/Agents.tsx`, `apps/web/src/agentsOverview.ts`, `apps/web/src/Agents.module.css`, `apps/web/src/App.tsx`, `apps/api/src/routes/agents.ts`

| State | What the user sees | Code notes |
| --- | --- | --- |
| **Loading** | **Lazy route chunk**: `<Suspense fallback="Loading agents…">` (`App.tsx`) renders unstyled raw text in the top-left corner.<br>**Initial fetch**: Renders `← Overview`, `Agents` heading, disabled `Refresh` button, and plain `<p role="status">Loading Helicon…</p>` (no spinner icon, no skeleton).<br>**Polling / manual refresh**: `Refresh` button disables while `query.isFetching`; existing task board and crew remain steady with no layout shift. | Standalone page without `Sidebar` or `Preferences`. |
| **Empty** | **Task board**: All 4 columns (`Todo`, `Working`, `Ready-Approve`, `Shipped`) always render with count `0` and centered `"No tasks"`.<br>**Crew**: 0 runners shows `<p>No runners registered</p>`. Idle runner shows `"Idle"`. Runner with 0 quota buckets shows `"No quota buckets reported"` (when `quota_checked_at` is valid) or `"Quota unavailable"` (when `quota_checked_at` is missing/invalid). Quota bucket with `reset_at: null` omits the reset row; past-due resets show `"awaiting update"`. | — |
| **Error** | **Fetch error**: Inline red `<p role="alert">{query.error.message}</p>` below header. Header `Refresh` button acts as retry (stays enabled even after `403`/`503`).<br>**Masked backend errors**: `apps/api/src/routes/agents.ts` returns `"Helicon is not configured."` (`503`) and `"Cannot load Helicon overview."` (`502`), neither of which is in `publicMessages` (`apps/web/src/lib/api.ts`), so both display as `"Unable to reach Tact."`.<br>**Polling on error**: `401`/`403` (`AccessError`) stops the 30 s poll; `502`/`503`/network errors keep polling every 30 s.<br>**Approval error (`approve.error`)**: Inline red `<p role="alert">` under `"Task board"`; **no dismiss button** (clears only on `Refresh` or next `Approve`). | `Approve` uses native browser `window.confirm(...)`—the only browser-native dialog in Tact. |
| **Stale / Offline** | Polls every **30 s** with a 1 s local tick (`setInterval`) updating elapsed times and countdowns.<br>Sets `offline = query.isError \|\| time - query.dataUpdatedAt > 90000` (90 s). When `offline` with prior `data`: shows `<p role="status">Showing last snapshot · {age} old</p>`, mutes runner info and quota bars (`data-old="true"`), and **disables all `Approve` buttons**.<br>Per-runner staleness (`agentsOverview.ts`): heartbeat flagged `"Stale heartbeat"` if `r.stale`, missing, or `> 10 min`; quota flagged `"Stale quota"` if `offline`, `r.quota_stale`, missing, or `> 10 min`. | `offline` measures `time - query.dataUpdatedAt` (browser fetch time), not `generated_at`; if the hub returns an old `generated_at`, the 90 s `offline` guard waits 90 s after fetch (runner heartbeats/quotas use `now` anchored to `generated_at` and still flag >10 min staleness). |

---

### 2.6 Settings / Preferences, Sharing & Auth

**Files**: `apps/web/src/components/Preferences.tsx`, `apps/web/src/components/Share.tsx`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/App.tsx`, `apps/web/src/lib/api.ts`, `apps/web/index.html`, `apps/api/src/auth.ts`

| Surface | Loading | Empty | Error | Stale / Offline |
| --- | --- | --- | --- | --- |
| **Preferences (`Preferences.tsx`, `index.html`)** | Inline script in `index.html` applies `tact.glass` and `tact.focus` from `localStorage` before first paint (no visual flash). Not rendered on `/agents`. | N/A (two switches: `Clear glass`, `Focus mode`). | `localStorage` read/write exceptions are silently ignored (`catch {}`); switches still toggle the live DOM attribute for the current session with no warning that changes won't persist. | Purely local; works offline. Does not listen to `storage` events across tabs. |
| **Sharing / Members (`Share.tsx`)** | Opens modal immediately with `LoaderCircle` (`aria-label="Loading members"`). **Layout/heading shift**: `owner` is derived from `members.data`, so while `members.isPending` (on first open before `App.tsx`'s `members` query finishes), an owner briefly sees `"Board members"` without the invite form, then jumps to `"Share board"` + invite input once loaded. | Never empty on a valid board, but on `members.error` renders a blank member area under `"Board members"` above the error toast. | `members.error` renders inline `.modal .toast` whose dismiss `X` **closes the modal** (no retry button) and masks `change.error`. `change.error` renders dismissible `.modal .toast`, closes any open confirmation, and triggers `members.refetch()`. | Opening `Share` refetches (`gcTime: 0`, default `staleTime: 0`), while `App.tsx` shares the key with `staleTime: 30_000`. If an offline mutation fails, `onError`'s `members.refetch()` also fails, turning the toast into `members.error` whose dismiss button closes the modal. |
| **Auth / Account (`App.tsx`, `Sidebar.tsx`, `lib/api.ts`)** | `['me']` (`staleTime: Infinity`) loads in parallel with `['boards']`. While pending: Overview greeting lacks the user's name then updates when `me` resolves; sidebar email footer pops in; `Share` and `CardDialog` stay unmounted until `me.data` exists. | No in-app login/logout UI (Cloudflare Access externally, or `DEV_USER_EMAIL` locally). | `401` (`AccessError`: `"Sign in again. Copy any unsaved text before reloading."`) and `403` (`AccessError`) trigger the Workspace `failure` screen (`Retry` button, no `Reload` button) or `/agents` inline alert. Open `CardDialog` / `Editor` modals stay mounted so drafts can be copied. | `['me']` never refetches after initial load (`staleTime: Infinity`, `refetchOnWindowFocus: false`). Session expiry is only detected when another query (`boards`, `current`, `agents`) or a mutation returns `401`. |

---

## 3. Mutation Feedback Matrix

Only **one** mutation in Tact uses optimistic updates (board drag/drop & keyboard move). Every other server mutation waits for the server response before updating the UI.

| Action & File(s) | Strategy | In-flight UI feedback | On failure: rollback / error / divergence |
| --- | --- | --- | --- |
| **Drag/drop & `Alt`+Arrow reorder (cards & lists)** (`BoardCanvas.tsx`, `move.ts`) | **Optimistic** (`onMutate` writes projected `BoardDetail` into cache; `onSettled` invalidates `['board', id]`) | Drops concurrent moves (`cache.isMutating`); disables drag handles (`locked={move.isPending}`). Keyboard move announces `"Moved ..."` immediately before server confirmation. | **Rollback + error toast**: `onError` restores `snapshot.board` (if cache still matches `snapshot.optimistic`) and shows 5 s `App.tsx` toast. `onSettled` skips invalidation on `TypeError`/`AccessError`, invalidates on other errors (`409` resyncs). *Gap*: keyboard move already announced success; if a concurrent cache write changed the reference before `onError` on a network failure, rollback is skipped without resync. |
| **Quick-complete card checkbox** (`App.tsx`, `BoardCanvas.tsx`, `BoardViews.tsx`) | **Wait-for-server** (`PATCH /cards/:id`, invalidates `['board', id]`) | **None** — checkbox stays enabled, no spinner, no immediate toggle; rapid double-clicks can send duplicate requests with the same `!item.completed`. | No optimistic state to roll back; 5 s `App.tsx` toast. No divergence. |
| **Star / unstar board** (`App.tsx`) | **Wait-for-server** (`PATCH /boards/:id/star`, invalidates `['boards']` & `['board', id]`) | **None** — star button stays enabled, no spinner. | No rollback needed; 5 s `App.tsx` toast. No divergence. |
| **Card create / List create (inline `Composer`)** (`BoardCanvas.tsx`, `lib/api.ts`) | **Wait-for-server** (`POST`, invalidates `['board', id]`, then closes composer) | Disables `Add card`/`Add list` button; no spinner. | Composer stays open with user's typed title; 5 s `App.tsx` toast. No divergence. |
| **Board create / edit / archive; List rename / archive** (`Editor.tsx`, `lib/api.ts`) | **Wait-for-server** (`POST`/`PATCH`, invalidates `['boards']` and/or `['board', id]`) | Disables submit button and blocks closing modal; no spinner. | Modal stays open with user's draft; sticky inline `.modal .toast`. No divergence. |
| **List bulk ops (`copy`, `sort`, `move-cards`, `archive-cards`)** (`BoardCanvas.tsx`) | **Wait-for-server** (`POST`, invalidates `['board', id]`) | Menu closes immediately; **no spinner and no disabled guard** (`ListMenu` remains interactive during `listOp.isPending`). `"Archive all cards"` has no confirmation. | No rollback needed; 5 s `App.tsx` toast. No divergence. |
| **Comment create** (`Sections.tsx`, `commentDraft.ts`, `CardDialog.tsx`) | **Wait-for-server** (`POST /cards/:id/comments`, invalidates board + card) | Header `Saving` spinner + `Save` button disabled + synchronous `saving` ref guard; dialog close blocked. | Textarea retains draft; sticky `CardDialog` toast. No divergence. |
| **Comment edit** (`Sections.tsx`, `CardDialog.tsx`) | **Wait-for-server** (`PATCH /comments/:id`, invalidates board + card) | Header `Saving` spinner + `Save` button disabled; dialog close blocked. | Stays in edit mode with user's draft; sticky `CardDialog` toast. No divergence. |
| **Comment delete** (`Sections.tsx`, `CardDialog.tsx`) | **Wait-for-server** (`DELETE /comments/:id`, invalidates board + card) | Confirmation modal closes on confirm; header `Saving` spinner; comment remains visible until refetch finishes. (`Edit`/`Delete` triggers on comments aren't disabled during `pending`, though modal confirm is.) | Comment stays visible; sticky `CardDialog` toast. No divergence. |
| **Card detail edits (title, description, complete, move list, dates, cover, checklist items/groups, members, attachments, copy/archive/delete card)** (`CardDialog.tsx`, `Sections.tsx`, `Picker.tsx`, `Dates.tsx`) | **Wait-for-server**, serialized per card (`scope: { id: summary.id }`); invalidates board + card (archive/delete closes dialog) | Header `Saving` spinner; most inputs/buttons disabled; dialog close blocked. Copy card shows 3 s status toast `"Card copied."`. | Sticky `CardDialog` toast; drafts preserved on open forms. **Exceptions**: (1) `ChecklistBlock` title `onBlur` discards draft instead of saving (`Sections.tsx`). (2) `409` conflict does not auto-refetch stale card data. |
| **Create + attach new label from `CardDialog`** (`CardDialog.tsx:303-310`, `Picker.tsx`) | **Wait-for-server (2 sequential non-atomic requests)**: `POST /boards/:boardId/labels` → `PUT /cards/:cardId/labels/:id` | Header `Saving` spinner; `Create` button disabled. | **Silent partial divergence**: If `POST` succeeds and `PUT` fails, `onSuccess` does not run, so `['card', id]` is not invalidated; the new label exists on the server but is missing from `card.availableLabels` until the card refreshes, while the create form stays open (resubmitting creates a duplicate label). |
| **Copy card link** (`Picker.tsx:522-526`) | **Client-side** (`navigator.clipboard?.writeText`) | Menu closes immediately; 3 s status toast `"Card link copied."`. | **Silent failure + false confirmation**: Promise rejection or missing `navigator.clipboard` is ignored; toast still claims the link was copied. |
| **Archive restore & permanent card delete** (`ArchiveDrawer.tsx`) | **Wait-for-server** (`POST`/`DELETE`, invalidates archive + board/boards) | Buttons disabled; no spinner. `ArchiveDrawer` blocks modal close; `ArchivedBoardsModal` does not. | Item remains in list; sticky `.modal .toast`. No divergence. |
| **Share: invite, role change, remove, leave** (`Share.tsx`) | **Wait-for-server** (leave also calls `setQueryData` + `removeQueries` on `onSuccess` before invalidating) | Inputs/selects/buttons disabled; modal close blocked; no spinner. | Closes confirmation step, shows sticky `.modal .toast`, and **auto-refetches `members`**. If refetch also fails (e.g., offline), `members.error` replaces `change.error` (dismiss closes modal). |
| **Approve Helicon task** (`Agents.tsx`) | **Wait-for-server** (`POST /agents/tasks/:id/approve`, `onSettled` refetches overview unless `AccessError`) | Browser `window.confirm`, then disables all `Approve` buttons; no spinner. | Inline red alert under `"Task board"`; `onSettled` refetch reconciles ambiguous `502`/`409` state automatically. |
| **Preferences (`Clear glass`, `Focus mode`)** (`Preferences.tsx`) | **Local immediate** (DOM `dataset` + `localStorage`) | Instant switch toggle. | **Silent divergence on reload**: `localStorage` errors are swallowed; DOM reflects new state until reload, then reverts. |

---

## 4. Cross-View Inconsistencies

Concrete cases where the same user situation is handled three or more different ways across the app:

1. **Loading indicators (4 patterns)**
   - Spinning `LoaderCircle` (`App.tsx`, `CardDialog.tsx`, `Search.tsx`, `Share.tsx`, `ArchiveDrawer.tsx`, `BoardCanvas` lazy fallback).
   - Plain text without a spinner (`"Loading Helicon…"` in `Agents.tsx`; unstyled `"Loading agents…"` in `App.tsx`).
   - Completely blank / silent wait (`<Suspense fallback={null}>` for `CardDialog` in `App.tsx`; 180 ms debounce gap in `Search.tsx`; `members` submenu in `FilterMenu.tsx`).
   - Misleading flash of fallback chrome while loading (Overview header pills on `/boards/:boardId` in `App.tsx`; `"Board members"` heading before `"Share board"` + invite form in `Share.tsx`; `"Cards 0"` / `"Lists 0"` in `ArchiveDrawer.tsx`).

2. **Query load errors, retry, and dismiss behaviour (4 patterns)**
   - Inline alert + `Retry` button (`App.tsx` Workspace `failure`).
   - Unstyled bare `Retry` button + bottom toast whose dismiss `X` closes the dialog (`CardDialog.tsx`).
   - Inline red text alert with the header `Refresh` button acting as retry (`Agents.tsx`).
   - Inline `.modal .toast` with **no retry button** and three different dismiss side effects: `Share.tsx` closes the modal; `Search.tsx` wipes the typed query (`setText('')`); `ArchiveDrawer.tsx` & `ArchivedBoardsModal` call `action.reset()` / `restore.reset()` which **cannot dismiss `archived.error`** while simultaneously rendering the `"No archived ..."` empty state.

3. **Zero visible cards inside a board (3 patterns across tabs of the same view)**
   - **Board view (`BoardCanvas.tsx`)**: Empty lanes remain visible with no empty message and no clear-filters affordance.
   - **Table view (`BoardViews.tsx`)**: Renders `"No matching cards"` even when zero filters are active on an empty board.
   - **Calendar view (`BoardViews.tsx`)**: Renders an empty month grid with no empty message (only `"{N} without due date"` if unscheduled cards exist).

4. **Destructive / irreversible action confirmations (4 patterns)**
   - Nested `<Modal>` confirmation (`CardDialog.tsx`, `Editor.tsx`).
   - In-place view swap inside the same modal (`Share.tsx`, `ArchiveDrawer.tsx`).
   - Native browser `window.confirm()` (`Agents.tsx` task approval).
   - No confirmation at all (`BoardCanvas.tsx` `"Archive all cards"`).

5. **Mutation pending feedback & double-submit guards (4 patterns)**
   - Optimistic update + drag lock (`BoardCanvas.tsx` / `move.ts`).
   - Header spinner + whole-dialog lock including close (`CardDialog.tsx`).
   - Disabled button, no spinner, inconsistent close lock (`Editor.tsx`, `Share.tsx`, `ArchiveDrawer.tsx` lock close; `ArchivedBoardsModal` does not; `Composer` and `Agents.tsx` disable submit).
   - Neither spinner nor disabled state (`quickComplete` and `starMutation` in `App.tsx`; `listOp` bulk operations in `BoardCanvas.tsx`).

6. **Error notification presentation & lifetime (4 patterns)**
   - Floating bottom pill toast, **5 s auto-dismiss** (`App.tsx` mutation errors).
   - Floating bottom pill toast, **sticky manual-dismiss** (`App.tsx` `refreshError` and `"Card unavailable."`, `CardDialog.tsx` `error`/`warning`, `Recovery.tsx` `RejectionNotice`) vs **3 s auto-dismiss** (`CardDialog.tsx` `notice`).
   - Static inline danger banner inside `.modal`, sticky (`Editor.tsx`, `Share.tsx`, `Search.tsx`, `ArchiveDrawer.tsx`, `ArchivedBoardsModal`).
   - Static inline red `<p role="alert">`, no dismiss control (`Agents.tsx`).

7. **Stale / offline awareness (3 patterns)**
   - Active 30 s polling, 90 s offline banner, dimmed stale data, and disabled mutating CTA (`Agents.tsx`).
   - Window-focus silent refetch with sticky `"Couldn’t refresh."` toast on failure (`App.tsx` `boards` and `current`).
   - No polling, no window-focus refetch, and no staleness indicator (`CardDialog.tsx`, `Share.tsx`, `ArchiveDrawer.tsx`, `FilterMenu.tsx`, `['me']`).

8. **Inline title blur behaviour inside `CardDialog` (2 opposite patterns)**
   - Card `Title` (`CardDialog.tsx`) saves on blur.
   - Checklist group title (`Sections.tsx`) silently discards unsaved edits on blur.

---

## 5. Ranked Cheapest-First Fixes

Fixes are ranked from smallest/cheapest change upward, separated into copy/message-mapping gaps (no wording proposed here—wording decisions belong to Jakub) and behaviour changes.

### 5.1 Copy-Only & Existing-Message-Surfacing Gaps (Cheapest First)

1. **Allowlist existing Helicon error strings (`apps/web/src/lib/api.ts`)**: `apps/api/src/routes/agents.ts` already returns specific messages for `503` (`"Helicon is not configured."`) and `502` (`"Cannot load Helicon overview."`), but neither is in `publicMessages`, so both collapse to `"Unable to reach Tact."`. Deciding whether to expose those existing strings (or keep them generic) is a 2-line allowlist decision.
2. **Search input placeholder mismatch (`apps/web/src/components/Search.tsx`)**: Placeholder currently implies title-only matching (`"Card title"`), whereas search matches both card titles and descriptions.
3. **Table empty-state wording conflates empty board with empty filter results (`apps/web/src/board/BoardViews.tsx`)**: `BoardTableView` always renders `"No matching cards"` even when `activeFilterCount(filter) === 0` and the board simply has no cards.
4. **Workspace `401` CTA label mismatch (`apps/web/src/App.tsx`, `apps/web/src/lib/api.ts`)**: The `401` message tells users to reload (`"...before reloading."`), while the button directly beside it is labeled `Retry` (see also §5.2 item 8 for the behavioural half).
5. **Missing empty-state copy where surfaces are currently silent (`apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/board/BoardViews.tsx`, `apps/web/src/card/Sections.tsx`, `apps/web/src/components/Search.tsx`)**: No empty-state copy exists for an empty board/lane (or filtered-to-zero lane/calendar), zero comments in `CardDialog`, pre-query `Search`, or all-checked-hidden checklists. Whether to keep these minimal or add copy is a product/wording call for Jakub.

### 5.2 Behaviour Changes (Cheapest First)

Items marked **[Bug]** are clear defects with low ambiguity; items marked **[Jakub's call]** involve UX or product trade-offs.

1. **[Bug] Fix `ArchiveDrawer` & `ArchivedBoardsModal` query-error rendering and dismiss (`apps/web/src/components/ArchiveDrawer.tsx`)**: Don't render `"No archived cards/lists/boards"` when `archived.error` is set; offer a retry action or allow dismissing `archived.error` instead of calling `action.reset()` / `restore.reset()`; guard `ArchivedBoardsModal`'s `close` prop against `restore.isPending` to match `ArchiveDrawer`.
2. **[Bug] Guard `Copy link` clipboard write (`apps/web/src/card/Picker.tsx`)**: Check `navigator.clipboard?.writeText` and await/catch rejection before calling `notify(...)` so failed copies don't show a false-positive success toast.
3. **[Bug] Prevent `Share` modal owner heading/form flash (`apps/web/src/components/Share.tsx`)**: Use `board.role === 'owner'` as the initial fallback while `members.isPending` so owners don't see `"Board members"` jump to `"Share board"` + invite input.
4. **[Bug] Disable double-submit / add pending state to unguarded mutations (`apps/web/src/App.tsx`, `apps/web/src/board/BoardCanvas.tsx`)**: Prevent duplicate concurrent clicks on `quickComplete`, `starMutation`, and `listOp` bulk operations.
5. **[Bug] Fix `CardDialog` lazy fallback & initial-error layout (`apps/web/src/App.tsx`, `apps/web/src/card/CardDialog.tsx`)**: Replace `<Suspense fallback={null}>` with a loading indicator (or non-blank feedback), wrap the initial-error `Retry` button in proper padding/layout, and separate toast dismiss from closing the dialog if retry is offered.
6. **[Bug] Fix `ChecklistBlock` title blur discard (`apps/web/src/card/Sections.tsx`)**: Align `onBlur` with Card `Title` (save on blur) or add explicit `Save`/`Cancel` controls so clicking outside doesn't silently lose a renamed checklist title.
7. **[Bug] Invalidate card query when 2-step label create succeeds but attach fails (`apps/web/src/card/CardDialog.tsx`)**: If `POST /boards/:boardId/labels` succeeds and `PUT /cards/:cardId/labels/:id` fails, invalidate `['card', id]` (or split the steps) so the created label appears in `availableLabels` and resubmitting doesn't duplicate it.
8. **[Jakub's call] `401` recovery action (`apps/web/src/App.tsx`)**: Decide whether `failure instanceof AccessError` (specifically `401`) should trigger `window.location.reload()` (to initiate Cloudflare Access login) rather than `client.refetchQueries({ type: 'active' })`.
9. **[Jakub's call] Search error dismiss & debounce loading (`apps/web/src/components/Search.tsx`)**: Decide whether dismissing a search error should clear the query (`setText('')`, current) or retry/dismiss while preserving typed text; and whether to keep previous results visible during the 180 ms debounce instead of flashing blank.
10. **[Jakub's call] Confirmation for `"Archive all cards"` (`apps/web/src/board/BoardCanvas.tsx`) and replacing `window.confirm()` on `/agents` (`apps/web/src/Agents.tsx`)**: Decide whether bulk-archiving all cards in a list should ask for confirmation, and whether `/agents` approval should move to Tact's `<Modal>` confirmation (matching every other confirmation in the app) or stay native `confirm()`.
11. **[Jakub's call] Header chrome & cover-image layout stability (`apps/web/src/App.tsx`, `apps/web/src/board/BoardCanvas.module.css`)**: Decide whether `/boards/:boardId` should suppress Overview header buttons (`Archived`/`New board`) while `board` is pending, and whether card cover images should reserve a fixed height/aspect ratio to avoid lane shift on decode.
12. **[Jakub's call] Optimistic updates & `CardDialog` instant shell (`apps/web/src/App.tsx`, `apps/web/src/card/CardDialog.tsx`)**: Decide whether high-frequency toggles (`quickComplete`, `starMutation`, checklist item check) should become optimistic like drag/drop, and whether `CardDialog` should render known `summary` fields (title, description, cover, dates) immediately while `GET /api/cards/:id` loads comments/checklists/attachments.
13. **[Jakub's call] Unify error/stale/offline patterns across views (`apps/web/src/App.tsx`, `apps/web/src/card/CardDialog.tsx`, `apps/web/src/Agents.tsx`)**: Decide on a single standard for: (a) toast auto-dismiss vs sticky + retry, (b) `409` auto-refetch in `CardDialog` (matching `Share.tsx` and `move.ts`), (c) a catch-all `*` route for unknown URLs, (d) whether `FilterMenu` should show a loading/error state for `members` and surface a `"Clear filters"` action on empty filtered views, and (e) whether Workspace should adopt an explicit offline indicator or keep its current passive toast-on-failure approach.
