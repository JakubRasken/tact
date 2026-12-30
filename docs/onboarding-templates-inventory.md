# Tact Onboarding, Templates & Empty-State Inventory

Code-verified inventory of what a brand-new user (or an existing user on a fresh board) experiences in Tact—from first sign-in through creating and enriching a first card—plus an audit of template/duplication capabilities, duplication data fidelity, and every empty state in the web app. Every claim is grounded directly in source files under `apps/web/src/`, `apps/api/src/`, `apps/api/migrations/`, and `packages/shared/`.

**Related inventories (linked, not repeated here):**
- Search and board filtering semantics, gaps, and scaling: [docs/search-and-filtering.md](search-and-filtering.md)
- Keyboard shortcuts across Workspace, Board, menus, and dialogs: [docs/keyboard-shortcuts.md](keyboard-shortcuts.md)
- Mobile layout, touch drag, target sizes, and hover-only affordances: [docs/mobile-touch-inventory.md](mobile-touch-inventory.md)
- Loading, error, stale/offline, and mutation-feedback UI states: [docs/frontend-states.md](frontend-states.md)
- Roles, permissions, and UI-vs-API discrepancies: [docs/roles-and-permissions.md](roles-and-permissions.md)
- HTTP API routes and database schema/invariants: [docs/api-reference.md](api-reference.md), [docs/data-model.md](data-model.md)

---

## 1. First-Run Trace: From Login to First Card

Tact has **no in-app onboarding tour, welcome screen, sample board, help menu, or tooltip guide** anywhere in `apps/web/src/`. A new user relies entirely on button labels, input placeholders, and prior Kanban/Trello familiarity.

### 1.1 Screen-by-Screen Trace

| Step & Route | What renders on screen | Guidance / copy / hints present | Where a new user can get stuck or miss features |
| --- | --- | --- | --- |
| **0. Sign-in & account provisioning**<br>`GET /api/me`, `GET /api/boards`<br>(`apps/api/src/auth.ts`, `apps/api/src/db/users.ts`, `apps/api/src/routes/members.ts`) | No in-app login or sign-up UI. Production auth is external via Cloudflare Access (`Cf-Access-Jwt-Assertion` + `Cf-Access-Authenticated-User-Email`); local dev uses `DEV_USER_EMAIL` on loopback (`APP_ENV=development`). On first request, `getOrCreateUser()` creates a `users` row only—**0 boards, 0 lists, 0 cards, 0 labels**. | None in-app. *(Invited-user variant: if an owner already invited the email via `POST /api/boards/:boardId/members`, the user row and `board_members` row already exist and the shared board appears on Overview badged `Member`—Tact sends no invite email.)* | An invited user who was never told the URL gets no email; a brand-new solo user lands directly on an empty workspace with no orientation. |
| **1. Overview (0 boards)**<br>`/`<br>(`apps/web/src/App.tsx`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/Preferences.tsx`) | **Header:** `Overview`, `Archived` pill, `+ New board` pill.<br>**Sidebar:** `Search` (`⌘K`), `Tact` + `+`, `Overview`, `Agents`, `Preferences` (`Clear glass`, `Focus mode` switches), account email footer. The `Boards` section label is hidden when `boards.length === 0`.<br>**Main pane:** Greeting (`Good morning/afternoon/evening, <FirstName>` derived from email prefix), `0 boards`, and one dashed tile `+ Create board`. | Clear primary CTA (`Create board` tile + `New board` header pill + `+` in sidebar/rail). Rail icons have `title` tooltips (`Overview`, `Agents`, `Create board`, `Search (⌘K)`). | **1.** No brief explanation of what Tact's hierarchy is (boards → lists → cards).<br>**2.** `Agents` is shown unconditionally in both the rail and sidebar for every user, even when they are not `HELICON_OWNER_EMAIL` or Helicon is unconfigured—clicking it hits an error screen (`"Agents access is restricted."` or `"Unable to reach Tact."`; see [docs/roles-and-permissions.md §3.1](roles-and-permissions.md#31-ui-offers-something-the-api-forbids-or-rejects)).<br>**3.** `Clear glass` and `Focus mode` switches have no tooltip or description explaining what they change. |
| **2. Create board modal**<br>`Editor`<br>(`apps/web/src/components/Editor.tsx`, `apps/web/src/components/Controls.tsx`, `apps/api/src/routes/boards.ts`) | Native `<dialog>` titled `Create board` with:<br>• Title `<input>` (`placeholder="Board name"`, auto-focused, max 200 chars)<br>• Description `<textarea>` (`placeholder="Description (optional)"`, max 20,000 chars)<br>• `Cancel` and `Create` buttons. | Placeholders only (no visible `<label>`s). Submitting calls `POST /api/boards`, creates the board + `owner` membership row with **0 lists and 0 labels**, and immediately navigates to `/boards/:id`. | No starter columns (e.g. To Do / Doing / Done) or template option. No indication that board description renders as plain text (`white-space: pre-wrap` in `App.module.css`), unlike Markdown card descriptions. |
| **3. Fresh empty board (0 lists, 0 cards)**<br>`/boards/:boardId`<br>(`apps/web/src/App.tsx`, `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/board/BoardViews.tsx`) | **Header:** Board title crumb, `Star`, `⋮` actions (`Rename`, `Archived items`, `Export JSON`, `Archive`), `Filter`, 1-avatar member stack, `Share board`.<br>**Hero:** `<h1>{title}</h1>`, `0 lists · 0 cards`, optional description, `Board \| Table \| Calendar` tabs.<br>**Board canvas:** Blank area with one `158px`-wide dashed `+ Add list` button. | Only the `+ Add list` button on `Board` view. | **1.** Switching to `Table` shows `No matching cards` (misleading when no filters exist) with no way to add a list or card.<br>**2.** Switching to `Calendar` shows an empty month grid with no message and no way to add a list or card.<br>**3.** Board labels cannot be created or managed before creating a card (`Filter → Labels` says `No labels on board yet` with no create control; label CRUD lives only inside `CardDialog`).<br>**4.** Editing `board.description` is hidden under `⋮ → Rename` (`Controls.tsx` labels the edit action `"Rename"`, even though the modal heading is `"Edit board"`). |
| **4. Creating & viewing the first list (0 cards)**<br>`Composer` & `Lane`<br>(`apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/board/BoardCanvas.module.css`) | Clicking `+ Add list` opens an inline input (`placeholder="List name"`, `Add list`, `X`). Submitting appends the list, **closes the composer**, and returns focus to `+ Add list`.<br>The new list renders a header (grip + title + `0` + bare `+` icon + `⋮` menu with `Rename`, `Copy list`, `Archive list`) and an empty `24px`-high `.stack` below. | Input placeholder `"List name"`; `aria-label="Add card to <list>"` on the header `+` button (**no visible `"Add card"` text and no `title` tooltip**). Bulk actions (`Sort by`, `Move all cards`, `Archive all cards`) are hidden until cards exist. | **1.** No bottom `"+ Add a card"` CTA inside the empty list column—a new user must spot the small `+` icon in the top-right of the list header (or know the undocumented `N` shortcut on the focused list handle).<br>**2.** Creating a list closes the composer instead of keeping it open to add a second/third column quickly.<br>**3.** List drag grip (`GripVertical`) has no visual hint for `Alt + Arrow` keyboard reordering (only `aria-keyshortcuts` / screen-reader instructions). |
| **5. Creating the first card**<br>`Composer` & `Task`<br>(`apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/board/BoardCanvas.module.css`) | Clicking `+` opens an inline input inside the list (`placeholder="Card title"`, `Add card`, `X`). Submitting appends the card and closes the composer. The card displays its title only. | Hovering/focusing the card fades in a small pencil icon (`editHint`) and a subtle circle checkmark (`quickCheck`). | **1.** No explicit cue that clicking a card opens a rich detail dialog (description, labels, checklists, dates, attachments, comments).<br>**2.** On touch devices, `.quickCheck` never appears on incomplete cards (see [docs/mobile-touch-inventory.md §2.4](mobile-touch-inventory.md#24-hover-only-affordances-that-disappear-on-touch)).<br>**3.** If a board filter is active while adding a card, a card that doesn't match the filter disappears immediately on create with no notice ([docs/search-and-filtering.md §6 #13](search-and-filtering.md#6-obvious-user-blind-spots)). |
| **6. Opening the first card (`CardDialog`)**<br>`/boards/:boardId/cards/:cardId`<br>(`apps/web/src/card/CardDialog.tsx`, `Picker.tsx`, `Sections.tsx`, `Dates.tsx`) | **Top bar:** Move-to-list `<select>` pill (`title="Move to list"`), Comments icon (`title="Comments"`), `…` Card actions (`Copy card`, `Copy link`, `Archive`, `Delete`), Close `X`.<br>**Details pane:** Complete circle + clickable `<h2>` title; quick-add row (`+ Add`, `Labels`, `Dates`, `Checklist`, `Members`, `Cover`, icon-only paperclip); `Description` section; `Comments` pane (open by default on desktop). | Explicit `"Add a more detailed description…"` button CTA and `"Write a comment…"` placeholder; paperclip has `title="Attach file"`. | **1.** Title looks like static heading text until clicked (no edit icon/hint).<br>**2.** Markdown support in descriptions is unannounced until editing reveals the `Preview` button.<br>**3.** Attachment upload is the only **icon-only** quick-add button, `Files` is hidden until populated, and drag-and-drop onto `.details` has zero visual hint or drop highlight.<br>**4.** See feature discoverability table below for Labels, Checklists, Dates, Covers, and Archive. |

### 1.2 Feature Discoverability Without Prior Trello Knowledge

| Feature | Where it lives (code path) | Discoverability cues present | Gaps / friction for a new user |
| --- | --- | --- | --- |
| **Labels** | `CardDialog` → `Labels` (or `+ Add` → `Labels`) → `Create label` (`apps/web/src/card/Picker.tsx`) | Named pill `Labels` inside open card; `Create label` button shows 20 named color swatches. | Zero starter labels on a new board; impossible to create/edit/delete labels unless at least one card exists and is opened; `Filter → Labels` says `No labels on board yet` with no clue how to create one. |
| **Checklists** | `CardDialog` → `Checklist` (or `+ Add` → `Checklist`) → `AddChecklistForm` (`Picker.tsx`, `Sections.tsx`) | Named pill `Checklist` inside open card; pre-fills title `"Checklist"`; once added, shows `%` progress bar and `Add an item`. | Two-step creation (name checklist group first, then click `Add an item`); no edit hint on checklist group title or item text (both are click-to-edit); blurring a renamed checklist group title silently discards the edit ([docs/frontend-states.md §4 #8](frontend-states.md)); `Hide checked` appears only after checking ≥1 item. |
| **Due & start dates** | `CardDialog` → `Dates` (`apps/web/src/card/Dates.tsx`) | Named pill `Dates`; custom month calendar + labeled `Start date` and `Due date` inputs; pre-fills `Due date` to today on undated cards (`initialDates` in `card/model.ts`). | Clicking a date cell in the custom calendar silently sets **only `Due date`** (never `Start date`), with no label explaining this. `BoardCalendarView` plots only `dueDate` (`selectors.ts`), so start-date-only cards appear under `{N} without due date`. |
| **Attachments & image covers** | `CardDialog` → icon-only paperclip pill, or drag-drop onto `.details` (`CardDialog.tsx:167-176, 491-502`, `Picker.tsx:297-316`, `Sections.tsx:462-538`) | `title="Attach file"` on paperclip; upload popover says `Choose a file` / `10 MB max`. | Paperclip is the **only quick-add control without visible text**; drag-and-drop onto `.details` has no dropzone hint or `onDragOver` highlight; `Cover` picker hides image-cover thumbnails when 0 images are attached (never telling the user that uploading an image enables image covers); `UploadFile` does not mention supported preview image types (`PNG/JPEG/WebP/GIF/AVIF`) or the 100-file-per-card cap (`apps/api/src/routes/attachments.ts:21`); `Make cover` button in `Files` is icon-only (`title`-only). |
| **Archive & restore** | Cards: `CardDialog → … → Archive`; Lists: `List ⋮ → Archive list` / `Archive all cards`; Boards: `Board/Tile ⋮ → Archive`. Restore: Board `⋮ → Archived items` (`ArchiveDrawer.tsx`) or Overview `Archived` pill (`ArchivedBoardsModal`). | Menu labels `Archive`, `Archived items`, `Archived`. Permanent-delete confirmation explains irreversibility. | Archiving is split across 3 triggers and 2 separate restore modals (board-level vs. overview-level). Neither `Archive` modal nor menu copy explains that archiving is reversible and preserves attachments/comments. `Archive all cards` runs immediately with no confirmation. |
| **Markdown & plain-text fields** | Card description uses `react-markdown` (`Sections.tsx:76-105`); board description (`App.tsx:392`) and comments (`Sections.tsx:591`) are plain text. | `Preview` button appears only *after* clicking into card description edit mode. | No upfront hint that card descriptions support Markdown (and strip raw HTML / disallow `<img>`), nor that board descriptions and comments do not. |
| **Sharing & collaboration** | Board header `Share board` / `Members` pill or avatar stack (`App.tsx`, `Share.tsx`) | Prominent header pill labeled `Share board` for owners (`Members` for non-owners). | Invite form shows `Email address` + `Add`, with **no copy** noting that Tact sends no invitation email and the invitee must also be permitted in Cloudflare Access (`README.md`, `apps/api/src/routes/members.ts`). |
| **Export JSON** | Board header `⋮ → Export JSON` (`App.tsx:253-256`) and `Archived boards` modal download icon (`ArchiveDrawer.tsx:271-279`). | Label `Export JSON` in active board menu; icon-only (`title="Export JSON"`) in archived boards modal. | No explanation of what the JSON includes (active + archived items, attachment URLs only—not file binaries) and no corresponding import UI. |

---

## 2. Templates & Duplication (Data-Fidelity Audit)

### 2.1 Do Templates or Sample Content Exist?

**No.** Verified across all layers of the repository:

| Layer | Evidence | Status |
| --- | --- | --- |
| **Web UI** (`apps/web/src/`) | `Editor.tsx` (create board), `App.tsx` (Overview & board header), `BoardCanvas.tsx` (lists), `Picker.tsx` (card actions). | **None.** No template gallery, template toggle, "Create from template", or starter column presets. |
| **API & Schemas** (`apps/api/src/`, `packages/shared/src/index.ts`) | All routes in `apps/api/src/routes/{boards,lists,cards,details,attachments,members,search,agents}.ts` and `apps/api/src/db/schema.ts`. | **None.** No `templates` table, no `is_template` column, **no `POST /api/boards/:id/copy`**, and **no `POST /api/boards/import`**. (`GET /api/boards/:id/export` + `packages/shared/scripts/verify-export.mjs` are export/verification only.) |
| **Seed data & migrations** (`apps/api/migrations/0001_users.sql`–`0007_read_order.sql`, `apps/api/src/db/users.ts`, `package.json`) | All 7 migrations are DDL (plus `0005`'s backfill of `card_members` from existing `cards.assignee_id`). `getOrCreateUser()` inserts only the `users` row. No seed script exists in `package.json`. | **None.** Every new account and every new board starts completely empty. |

### 2.2 Existing Duplication Capabilities

Only **same-board list copy** and **same-board card copy** exist today as manual template workarounds:

- **Duplicate board:** **Does not exist** (neither API nor UI).
- **Copy list:** `POST /api/lists/:id/copy` (`apps/api/src/routes/lists.ts:292-542`), triggered from `ListMenu → Copy list` (`apps/web/src/board/BoardCanvas.tsx:336-344`).
  - Appends to the **same board** at `max(position) + 1024`.
  - API accepts an optional `{ title }` (`CopyListInputSchema`), but the UI sends an empty body, always defaulting to `` `${source.title} (Copy)`.slice(0, 200) ``.
- **Copy card:** `POST /api/cards/:id/copy` (`apps/api/src/routes/cards.ts:440-594`), triggered from `CardDialog → … (Card actions) → Copy card` (`apps/web/src/card/Picker.tsx:318-378, 502-520`).
  - UI lets the user customize `title` (default `` `${card.title} (Copy)`.slice(0, 200) ``) and pick any active list on the **same board** (`409 CONFLICT` if targeting another board). Appends at `max(position) + 1024`.

### 2.3 Data-Fidelity Matrix: What Copy Operations Keep vs. Drop

Verified line-by-line against `apps/api/src/routes/lists.ts` (`POST /lists/:id/copy`), `apps/api/src/routes/cards.ts` (`POST /cards/:id/copy`), and `apps/api/src/db/details.ts` (`boardExport` for comparison):

| Data / Relation | `POST /api/lists/:id/copy` (`lists.ts:292-542`) | `POST /api/cards/:id/copy` (`cards.ts:440-594`) | `GET /api/boards/:id/export` (`db/details.ts:238-305`, read-only) |
| --- | --- | --- | --- |
| **Target scope** | Same board only | Same board only (`409` cross-board) | Single board (active or archived) |
| **Active cards** | **Copied** in `(position, id)` order, re-spaced to `(index + 1) * 1024` (`lists.ts:378-395`) | **Copied** (single active card) | Exported (active + archived) |
| **Archived items** | **Dropped** — archived cards filtered out (`isNull(cards.archivedAt)`, `lists.ts:307`); archived source list returns `404` | **Blocked (`404`)** — `visibleCard` requires active board, list, and card | **Exported** (`archived: boolean`, `archivedAt`) |
| **Title & description** | **Copied** verbatim (list title defaults to `${title} (Copy)` ≤ 200) | **Copied** (title defaults to `${title} (Copy)` ≤ 200; description verbatim) | Exported |
| **Start date & due date** | **Copied** verbatim (`lists.ts:384-385`) | **Copied** verbatim (`cards.ts:496-497`) | Exported |
| **Card `completed` flag** | **Preserved as-is** (`completed: card.completed`, `lists.ts:386`) | **Reset to `false`** (`completed: false`, `cards.ts:498`) | Exported |
| **Labels (`card_labels`)** | **Copied** (links to existing board `labels`, `lists.ts:403-411`) | **Copied** (`cards.ts:510-514`) | Exported (`availableLabels` + `badges.labels`) |
| **Assignees (`card_members` + legacy `assigneeId`)** | **Copied** for valid current `board_members` only (joined on `board_members` on read + atomically pruned & `assigneeId` synced in write batch, `lists.ts:323-333, 464-525`) | **Copied** for valid current `board_members` only (atomically pruned & `assigneeId` synced in write batch, `cards.ts:539-586`) | Exported (`members`, `assigneeId`, `assigneeIds`, `badges.assignees`) |
| **Checklist groups (`checklists`)** | **Copied** with new UUIDs, preserving `title` and `position` (`lists.ts:422-443`) | **Copied** with new UUIDs, preserving `title` and `position` (`cards.ts:520-526`) | Exported |
| **Checklist items (`checklist_items`)** | **Copied** — **preserves `completed` state** (`completed: item.completed`, `lists.ts:458`), `title`, `position`, and `checklistId` (including legacy `null`) | **Copied** — **preserves `completed` state** (`completed: item.completed`, `cards.ts:533`), `title`, `position`, and `checklistId` (including legacy `null`) | Exported |
| **Color cover (`coverColor`)** | **Copied** verbatim (`lists.ts:388`) | **Copied** verbatim (`cards.ts:500`) | Exported |
| **Image cover (`coverAttachmentId`)** | **Dropped (`null`)** (`lists.ts:389`) | **Dropped (`null`)** (`cards.ts:501`) | Exported (attachment ID only) |
| **Attachments (`attachments` + R2 blobs)** | **Dropped** (0 metadata rows copied, no R2 copy) | **Dropped** (0 metadata rows copied, no R2 copy) | Metadata + relative `/api/attachments/:id/download` URL only (no binaries) |
| **Comments (`comments`)** | **Dropped** (0 rows copied) | **Dropped** (0 rows copied) | Exported (with author email + timestamps) |
| **Timestamps (`createdAt`, `updatedAt`)** | Reset to `now` (`lists.ts:391-392`) | Reset to `now` (`cards.ts:503-504`) | Original timestamps exported |

### 2.4 Data-Fidelity Findings & Template-Workaround Pitfalls

1. **Card completion asymmetry between Copy Card and Copy List:** `POST /api/cards/:id/copy` resets `card.completed` to `false` (`apps/api/src/routes/cards.ts:498`), whereas `POST /api/lists/:id/copy` keeps `card.completed` as `true` (`apps/api/src/routes/lists.ts:386`).
2. **Checked checklist items survive both copies:** Even when `Copy card` resets `card.completed` to `false`, it copies every checklist item with `completed: item.completed` (`cards.ts:533`), producing an incomplete card whose checklists are already 100% checked. Old `startDate` / `dueDate` values also carry over verbatim. Both make "copy an old card/list as a template" error-prone.
3. **Silent omissions in the UI:** Neither `ListMenu → Copy list` (`BoardCanvas.tsx:336-344`) nor `CopyCardForm` (`Picker.tsx:318-378`) tells the user that attachments, image covers (`coverAttachmentId` silently becomes `null`), comments, and (for lists) archived cards are omitted.
4. **D1 parameter-limit safety (verified working):** Both copy routes chunk multi-row inserts (`7` cards, `45` labels/members, `24` checklists, `16` items per statement via `apps/api/src/lib/chunk.ts`) inside one atomic `db.batch()`, avoiding partial copies or D1's 100 bound-parameter cap.

---

## 3. Empty-State Copy Audit

Every empty surface a new user can encounter, verified against the JSX source. *(For how empty states interact with loading/error/offline states, see [docs/frontend-states.md](frontend-states.md); for filter-specific gaps, see [docs/search-and-filtering.md §6](search-and-filtering.md#6-obvious-user-blind-spots).)*

| Surface | File & location | Exact rendered copy | Offers next action? | Dead end? | Notes |
| --- | --- | --- | --- | --- | --- |
| **Overview — 0 boards** | `apps/web/src/App.tsx:502-550`, `Sidebar.tsx:249` | `Good morning/afternoon/evening, <Name>` / `0 boards` / `Create board` tile (sidebar omits `Boards` header) | **Yes** (`Create board` tile, `New board` header pill, sidebar `+`) | No | Actionable, but zero welcoming or explanatory copy. |
| **Empty board — Board view (0 lists)** | `apps/web/src/App.tsx:383-391`, `BoardCanvas.tsx:249-269` | `0 lists · 0 cards` / `Add list` button | **Yes** (`Add list`) | No | Minimalist; no hint on typical columns or workflow. |
| **Empty board — Table view (0 cards, unfiltered)** | `apps/web/src/board/BoardViews.tsx:41-47` | `No matching cards` | **No** | **Yes (dead end)** | **Misleading copy** — implies a filter hid cards even on a brand-new board with 0 filters. No button to add a list/card or jump back to Board view. |
| **Empty board — Calendar view (0 cards, or 0 dated cards)** | `apps/web/src/board/BoardViews.tsx:167-255` | Blank month grid; if undated cards exist, plain `<span>` reading `{N} without due date`; if 0 cards exist, **no copy at all** | **No** | **Yes (dead end)** | `{N} without due date` is non-interactive; no button to create a card, view unscheduled cards, or return to Board view. |
| **Empty list (0 cards, unfiltered)** | `apps/web/src/board/BoardCanvas.tsx:467-546`, `BoardCanvas.module.css:121-126` | **None** inside list body (header shows list title + `0` + bare `+` icon) | **Weak / implicit** (top-right `+` icon only) | **Near dead end** | Empty `24px` drop area with no empty-list copy and no bottom `"Add a card"` CTA in the lane. |
| **Filtered board — 0 visible cards (Board / Table / Calendar)** | `App.tsx:385-391`, `BoardCanvas.tsx`, `BoardViews.tsx` | Hero shows `0 of N cards`; **Board:** empty lanes (`0`), no message; **Table:** `No matching cards`; **Calendar:** blank grid | **No inline action** (must reopen `Filter` menu → `Clear filters`) | **Yes (dead end)** | No inline `Clear filters` button on any of the three views. |
| **Global search — pre-query & 0 results** | `apps/web/src/components/Search.tsx:38-80` | Pre-query: placeholder `Card title`, blank body. Zero matches: `No cards found` | **No** | **Yes (dead end)** | Placeholder omits descriptions; zero-match state gives no hint that comments/labels/archived cards aren't searched and offers no clear-query action. |
| **Board filter — Labels submenu (no labeled active cards)** | `apps/web/src/board/FilterMenu.tsx:177-179` | `No labels on board yet` (below `No labels` toggle) | **No** | **Yes (dead end)** | No guidance that labels are created inside a card, and hides existing board labels that aren't currently attached to an active card. |
| **Board `Archived items` modal — 0 archived cards / lists** | `apps/web/src/components/ArchiveDrawer.tsx:157-218` | `No archived cards` / `No archived lists` | **No** | Informational *(bug on load error)* | Acceptable empty copy when genuinely empty, though no explanation of how items are archived. *(Bug: also displays alongside an undismissible error toast on fetch failure — [docs/frontend-states.md §2.4](frontend-states.md#24-archive-archivedrawer--archivedboardsmodal).)* |
| **Overview `Archived boards` modal — 0 archived boards** | `apps/web/src/components/ArchiveDrawer.tsx:258-303` | `No archived boards` | **No** | Informational *(bug on load error)* | Acceptable when empty; no hint that owners archive boards via `⋮ → Archive`. *(Same load-error bug as above.)* |
| **Card detail — empty description** | `apps/web/src/card/Sections.tsx:107-115` | `Add a more detailed description…` | **Yes** (clickable button enters editor) | No | Best empty state in the app; only missing a Markdown hint. |
| **Card detail — Labels picker (0 board labels)** | `apps/web/src/card/Picker.tsx:161-193` | `Create label` button (no empty-state sentence) | **Yes** | No | Direct next action. |
| **Card detail — empty checklist (0 items, or all checked & hidden)** | `apps/web/src/card/Sections.tsx:359-441` | `0%` progress bar + `Add an item` button; when `Hide checked` hides all items, **no notice** | **Yes** (`Add an item`; `Show checked (N)` in header) | No | Minor gap when all items are hidden by `Hide checked`. |
| **Card detail — 0 attachments / 0 image covers** | `Sections.tsx:464`, `Picker.tsx:253-305`, `CardDialog.tsx:167-176` | `Files` returns `null`; `Cover` hides image-cover thumbnails with no copy | **Weak** (icon-only paperclip pill in quick bar) | Partial | Users have no visible cue in the card body that files can be dropped onto the card or that image uploads unlock image covers. |
| **Card detail — 0 comments** | `apps/web/src/card/Sections.tsx:632-705` | Textarea `placeholder="Write a comment…"` with blank space below | **Yes** (textarea is the immediate CTA) | No | Clean, though no hint that comments are plain text (not Markdown). |
| **`/agents` — unconfigured / restricted / empty** | `apps/web/src/Agents.tsx:96-246` | Restricted/unconfigured: `Agents access is restricted.` or `Unable to reach Tact.` Empty snapshot: `No tasks` (×4), `No runners registered`, `Idle`, `Quota unavailable` / `No quota buckets reported` | Only `← Overview` / `Refresh` | **Yes** for non-Helicon users | New/invited Tact users see `Agents` in the sidebar and immediately hit a dead-end `403`/`503`. |

---

## 4. Ranked Cheapest-First Improvements

Improvements are ordered from smallest/cheapest change upward and split into **green mechanical work** (copy clarifications, tooltips, and next-action buttons reusing existing actions) versus **product/design decisions that belong to Jakub**.

### 4.1 Green Mechanical Work (Copy Fixes, Cues & Reusing Existing Actions)

1. **Fix misleading labels and placeholders (copy-only, 1–2 lines each):**
   - `apps/web/src/components/Search.tsx`: Update `placeholder="Card title"` to reflect title + description search (also flagged in [docs/search-and-filtering.md §7](search-and-filtering.md#7-prioritized-next-steps) and [docs/frontend-states.md §5.1](frontend-states.md#51-copy-only--existing-message-surfacing-gaps-cheapest-first)).
   - `apps/web/src/App.tsx` / `apps/web/src/components/Controls.tsx`: Relabel the board header/tile menu item `"Rename"` → `"Edit board"` so owners discover board description editing (matching `Editor.tsx`'s `"Edit board"` heading).
   - `apps/web/src/board/BoardCanvas.tsx`: Add `title={'Add card to ' + list.title}` to the list header `+` button.
   - `apps/web/src/card/Picker.tsx`: Add a 1-line note inside `CopyCardForm` clarifying that comments and attachments are not copied, and add a visible `"Attachment"` text label to the paperclip quick-add button in `apps/web/src/card/CardDialog.tsx` to match `Labels`, `Dates`, `Checklist`, `Members`, and `Cover`.
   - `apps/web/src/card/Dates.tsx`: Add a concise hint or label clarifying that clicking a day in the calendar grid sets the **Due date**.
   - `apps/web/src/card/Sections.tsx`: Note Markdown support in the description editor placeholder (e.g. `"Write a description (Markdown supported)…"`).
   - `apps/web/src/components/Share.tsx`: Add a 1-line muted note under the invite form stating that Tact does not send invitation emails and invited users must be allowed in Cloudflare Access.
   - `apps/web/src/components/Preferences.tsx`: Add brief `title` attributes or helper captions on `Clear glass` and `Focus mode`.
2. **Eliminate empty-state dead ends by reusing existing actions:**
   - **Table view (`apps/web/src/board/BoardViews.tsx`, `apps/web/src/App.tsx`):** Pass `isFiltered` and `onClearFilters` (reusing `setFilter(emptyFilter)`) / `onSwitchToBoard` (reusing `setView('board')`). Show `"No matching cards"` + a `Clear filters` button when filtered, and `"No cards on this board yet"` + a `Go to Board` button when unfiltered.
   - **Filtered-empty Board & Calendar views (`App.tsx`, `BoardCanvas.tsx`, `BoardViews.tsx`):** When `isFiltered && visibleCards === 0`, render a compact inline status strip with a `Clear filters` button reusing `setFilter(emptyFilter)`.
   - **Empty list body (`apps/web/src/board/BoardCanvas.tsx`):** When `list.cards.length === 0` (and the board is unfiltered, with no composer open), render a subtle `Add card` button inside `.stack` reusing `add()` so new users do not have to discover the bare header `+` icon.
   - **`FilterMenu` empty labels (`apps/web/src/board/FilterMenu.tsx`):** Clarify `"No labels on board yet"` (e.g., `"No labels used yet — open a card to add labels"`) so it isn't a dead end.
3. **Add drag-over feedback for card file drops (`apps/web/src/card/CardDialog.tsx`, `apps/web/src/card/Card.module.css`):**
   - Show a visual drop highlight when dragging files over `.details` (`onDragOver`/`onDrop` are already wired) and note drag-and-drop + supported image preview formats in `UploadFile` (`Picker.tsx`).

### 4.2 Product & Design Decisions for Jakub

1. **Templates & sample content — should they exist at all?**
   - Decide whether a brand-new user (`0 boards`) should stay blank (current), see an optional `"Create sample board"` CTA alongside `"Create board"`, or pick optional starter columns (e.g. `To Do / Doing / Done`) inside the `Create board` modal.
   - If a sample board is wanted, decide its exact contents (e.g. 3 lists and 3–4 short cards demonstrating Markdown description, a label, a checklist, a due date, and archiving).
2. **Board duplication and/or JSON import:**
   - Decide whether to add `POST /api/boards/:id/copy` (duplicate board as a lightweight template workflow) and/or `POST /api/boards/import` (pairing with existing `GET /api/boards/:id/export` and `packages/shared/scripts/verify-export.mjs`).
   - If added, decide what board duplication should copy: lists, active cards, labels, checklists, members, archived items, comments, attachments (and whether R2 objects are duplicated or skipped).
3. **Card & list copy semantics (template reuse vs. exact snapshot):**
   - Currently `POST /api/cards/:id/copy` resets `card.completed = false`, `POST /api/lists/:id/copy` preserves `card.completed`, and **both** keep `checklist_items.completed`, `startDate`/`dueDate`, and assignees while dropping comments, attachments, and `coverAttachmentId`.
   - Decide whether to align `Copy list` and `Copy card` on one default (e.g. reset both `card.completed` and `checklist_items.completed` for template reuse, or keep exact snapshot, or add opt-in checkboxes in the copy UI).
4. **First-class templates vs. copy-based workflow:**
   - Decide whether Tact needs dedicated `is_template` board/card entities, or whether copy-board / copy-list / copy-card is sufficient for Tact's personal-board scope.
5. **Board-level label management without an existing card:**
   - Decide whether to expose label creation/editing from the board header or `FilterMenu` (the API `POST /api/boards/:boardId/labels` already allows it on empty boards) or keep labels strictly inside `CardDialog`.
6. **In-app help / keyboard-shortcuts cheat sheet:**
   - Decide whether to add a lightweight `?` modal in the sidebar/header summarizing core features and shortcuts (`Cmd/Ctrl+K`, `Alt+Arrow`, `N`, Markdown, drag-drop files) or keep the UI chrome minimal and rely on external docs.
7. **Hide `Agents` nav item for non-Helicon users / unconfigured deploys:**
   - Decide whether `GET /api/me` should return a boolean capability flag (e.g. `agentsEnabled`) so `Sidebar.tsx` hides the `Agents` link for invited/new users who would otherwise hit a `403`/`503` dead end (see [docs/roles-and-permissions.md §3.1](roles-and-permissions.md#31-ui-offers-something-the-api-forbids-or-rejects)).
8. **Empty-board actions in Table & Calendar views:**
   - Decide whether `Table` and `Calendar` should stay read/edit views (with only a link back to `Board`) or gain quick card creation and a clickable `{N} without due date` drawer/list in Calendar view.
