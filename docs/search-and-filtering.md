# Tact Search & Filtering Inventory

This document inventories how search and filtering work across Tact as implemented in the repository. Every claim is grounded in source files under `apps/api/src/`, `apps/web/src/`, `packages/shared/src/`, `apps/api/migrations/`, and `tests/`. Anything that requires live execution (such as runtime D1 query plans or production latency measurements) is explicitly marked as unverified.

For related references, see [docs/api-reference.md](api-reference.md), [docs/data-model.md](data-model.md), and [docs/keyboard-shortcuts.md](keyboard-shortcuts.md).

---

## 1. Architecture: Server-Side Search vs. Client-Side Filtering

Tact uses a **split architecture** with two independent query/filtering pipelines that do not share state or execution paths:

```mermaid
flowchart LR
    subgraph Global["Global Search (Cmd/Ctrl+K)"]
        SUI["Search modal\n(apps/web/src/components/Search.tsx)"]
        SAPI["GET /api/search?q=&offset=\n(apps/api/src/routes/search.ts)"]
        SD1["D1 SQLite\nboard_members -> boards -> lists -> cards\ninstr(replace(lower(...))) > 0"]
        SUI -->|"180 ms debounce,\n50 results/page"| SAPI --> SD1
    end

    subgraph Board["Board Filter (Current Board Only)"]
        BAPI["GET /api/boards/:id?offset=\n(apps/api/src/routes/boards.ts)"]
        BC["api() auto-pagination\n(apps/web/src/lib/api.ts)\nchases X-Next-Offset (250 slots/page)"]
        FM["FilterMenu + BoardFilter state\n(apps/web/src/board/FilterMenu.tsx,\napps/web/src/App.tsx)"]
        FB["filterBoard() / matchesFilter()\n(apps/web/src/board/filters.ts)"]
        VIEWS["BoardCanvas / BoardTableView /\nBoardCalendarView"]
        BAPI --> BC --> FB
        FM -->|"synchronous, no debounce"| FB --> VIEWS
    end
```

| Mechanism | Where It Runs | Data Source | Scope | Pagination / Loading |
| --- | --- | --- | --- | --- |
| **Global Search** (`Search.tsx`, `GET /api/search`) | **Server-side (Worker + D1 SQL)** | Live SQL join over `board_members`, `boards`, `lists`, `cards` | All **active** cards in **active** lists on **active** boards where caller is a member | On-demand `offset` pagination via JSON `nextOffset`, **50 results/page** (`useInfiniteQuery` + **Show more** button) |
| **Board Filter** (`FilterMenu.tsx`, `filters.ts`) | **Client-side (browser memory)** | Loaded `BoardDetail` (`current.data`) in React Query cache | **Active** cards on the **current** board only | `api()` eagerly chases `X-Next-Offset` (**250 slots/page**) sequentially until the **entire board** is loaded in memory |
| **Checklist "Hide checked"** (`ChecklistBlock` in `card/Sections.tsx`) | **Client-side (component state)** | Loaded `CardDetail.checklist` | Single checklist group inside an open card dialog | `api()` eagerly chases `X-Next-Offset` (**100 rows/page**) on `GET /api/cards/:id` |
| **Archive views** (`ArchiveDrawer`, `ArchivedBoardsModal`) | **Server-filtered listing only** (no search or attribute filter) | `GET /api/boards/:id/archived` and `GET /api/boards?archived=true` | Archived lists/cards on one board, or caller's archived boards | `api()` eagerly chases `X-Next-Offset` (**100 rows/page**) until all archived items are loaded |

- **No filter parameters on board reads:** `GET /api/boards/:id` (`apps/api/src/routes/boards.ts`) accepts only `?offset=` (`readPage(c, 250)`). It has no query parameters for keyword, label, member, due date, completion, or archive state.
- **No search/filter on Overview, Sidebar, or Agents:** `GET /api/boards` (`boards.ts`) supports only `?archived=true` and `?offset=`. Neither the Overview grid (`App.tsx`), the `Sidebar` board list (`Sidebar.tsx`), nor `/agents` (`Agents.tsx`, proxied Helicon tasks/runners) provides search or filter controls (beyond static 4-column status grouping in `taskColumn()`).

---

## 2. Searchable & Filterable Entities and Fields

| Entity / Field | Global Search (`GET /api/search`) | Board Keyword Filter (`filters.ts`) | Board Structured Filters (`FilterMenu.tsx`) | Other Surfaces / Notes |
| --- | --- | --- | --- | --- |
| **Card title** (`cards.title`) | **Yes** (substring) | **Yes** (substring) | No | Matches trimmed phrase anywhere in title (`search.ts`, `filters.ts`). |
| **Card description** (`cards.description`) | **Yes** (substring) | **Yes** (substring) | No | Matches **raw Markdown source**, not stripped preview text (`BoardCanvas.tsx` strips Markdown only for display). |
| **Comments** (`comments.body`, author email) | **No** | **No** | **No** | Not joined in `search.ts`; `boardCards()` (`db/details.ts`) returns only `badges.comments` count, never comment text. |
| **Checklist groups** (`checklists.title`) | **No** | **No** | **No** | Not loaded on board view; only loaded in `cardDetail()` (`GET /api/cards/:id`). |
| **Checklist items** (`checklist_items.title`, `completed`) | **No** | **No** | **No** | `boardCards()` returns only `badges.total` and `badges.done` counts. Inside `CardDialog`, each `ChecklistBlock` (`card/Sections.tsx`) has a local per-group **Hide checked** toggle. |
| **Attachments** (`attachments.filename`, `content_type`, R2 file contents) | **No** | **No** | **No** | `boardCards()` returns only `badges.attachments` count. R2 blob contents are never indexed or scanned. |
| **Archived cards** (`cards.archived_at IS NOT NULL`) | **No** | **No** | **No** | Filtered out by `isNull(cards.archivedAt)` in `search.ts` and `boards.ts`. Listed unfiltered in `ArchiveDrawer` (`GET /api/boards/:id/archived`). |
| **Archived lists** (`lists.archived_at IS NOT NULL`) | **No** (and hides all cards inside them) | **No** | **No** | Filtered out by `isNull(lists.archivedAt)` in `search.ts` and `boards.ts`. Listed unfiltered in `ArchiveDrawer`. |
| **Archived boards** (`boards.archived_at IS NOT NULL`) | **No** (and hides all lists/cards inside them) | **No** | **No** | Filtered out by `isNull(boards.archivedAt)` in `search.ts` and `access.ts`. Listed unfiltered in `ArchivedBoardsModal` (`GET /api/boards?archived=true`). |
| **Board names & descriptions** (`boards.title`, `boards.description`) | **No** | **No** | **No** | `boards.title` is returned as display context (`SearchResult.boardTitle`) and used as primary sort key in `search.ts`, but is never matched against `q`. |
| **List names** (`lists.title`) | **No** | **No** | **No** | Returned as display context (`SearchResult.listTitle`) and shown in Table view, but never matched against `q` or `filter.keyword`. |
| **Labels** (`labels.name`, `labels.color`, `card_labels`) | **No** | **No** | **Yes (by label ID + `No labels`)** | `FilterMenu.tsx` only lists labels currently attached to at least one active card on the board (see [§6 Blind Spots](#6-obvious-user-blind-spots)). |
| **Assignees / Members** (`card_members`, legacy `cards.assignee_id`, `users.email`) | **No** | **No** | **Yes (by user ID + `Unassigned`)** | `FilterMenu.tsx` populates member options from `GET /api/boards/:boardId/members`; `matchesFilter()` checks `card.assigneeIds` with fallback to `card.assigneeId`. |
| **Due date & completion** (`cards.due_date`, `cards.completed`) | **No** | **No** | **Yes (4 mutually exclusive presets)** | `overdue`, `dueSoon` (today through +7 days inclusive), `noDate`, `completed` (`filters.ts`). |
| **Start date** (`cards.start_date`) | **No** | **No** | **No** | Displayed via `cardDateLabel()` (`card/model.ts`), but ignored by `matchesFilter()`, `BoardCalendarView` (`selectors.ts`), and `POST /api/lists/:id/sort` (`lists.ts`). |
| **Covers** (`cover_color`, `cover_attachment_id`) | **No** | **No** | **No** | Visual only. |
| **Helicon agents / tasks** (`/agents`) | **No** | **No** | **No** | Proxied statelessly via `apps/api/src/routes/agents.ts`; `Agents.tsx` has no search or filter UI. |

---

## 3. Text Matching Semantics (and Divergences)

Both text matchers perform **literal contiguous substring matching** on `title` and `description`, after trimming leading/trailing whitespace (`SearchQuerySchema` uses `TitleSchema.trim()` in `packages/shared/src/index.ts`; `matchesFilter()` calls `filter.keyword.trim().toLowerCase()` in `apps/web/src/board/filters.ts`). Neither tokenizes multi-word queries, supports boolean operators/quotes, or strips diacritics.

However, the two paths **diverge** in subtle ways:

| Behavior | Global Search (`apps/api/src/routes/search.ts`) | Board Keyword (`apps/web/src/board/filters.ts`) |
| --- | --- | --- |
| **Matching primitive** | SQLite `instr(text, lower(?)) > 0` (explicitly avoids `LIKE`/`GLOB` so `%`, `_`, `\` are literal and queries avoid D1's 50-byte `LIKE` limit) | JS `String.prototype.includes()` (all punctuation and regex characters are literal) |
| **Max query length** | **200 chars** (enforced by `SearchQuerySchema` / `TitleSchema` and `<input maxLength={200}>` in `Search.tsx`) | **Unbounded** (no `maxLength` in `FilterMenu.tsx`; verified with 5,000-char keyword in `tests/filters.test.ts`) |
| **Case folding** | SQLite ASCII `lower()` **plus** manual `replace()` for only the 14 Czech diacritic letters (`áčďéěíňóřšťúůýž`) present in `q` | Full Unicode `String.prototype.toLowerCase()` |
| **Non-Czech non-ASCII case** (e.g., `Ü/ü`, `Ł/ł`, `Ñ/ñ`, Cyrillic) | **Case-sensitive** (SQLite `lower()` only folds `A–Z` and `search.ts` only patches Czech letters) | **Case-insensitive** |
| **Diacritics / accents** | Significant (`prilis` does not match `PŘÍLIŠ`) | Significant (`prilis` does not match `PŘÍLIŠ`) |
| **Unicode NFC vs. NFD** | Not normalized (decomposed `e` + U+0301 will not match precomposed `é`) | Not normalized |
| **Input debounce** | **180 ms** (`Search.tsx`) | **None** — runs synchronously on every keystroke (`FilterMenu.tsx`) |
| **Result ordering** | `boards.title ASC, boards.id ASC, lists.position ASC, lists.id ASC, cards.position ASC, cards.id ASC` (no relevance ranking; title hits do not rank above description hits) | Preserves existing list/card `position` order (no relevance ranking) |

---

## 4. Composition Rules (Search, Filters, Views & Actions)

### 4.1 Global Search vs. Board Filters

- **No composition:** Global Search (`Search.tsx` → `GET /api/search`) ignores the currently open board and all active `BoardFilter` selections. It offers no filter controls of its own (no board scope, label, member, due date, completion, or archive toggles).
- **Navigation from search results:** Clicking a result navigates to `/boards/:boardId/cards/:cardId` and closes the search modal (`Search.tsx`).
  - If the result is on a **different board**, `useEffect([boardId])` in `App.tsx` resets `filter` to `emptyFilter` and `view` to `'board'`.
  - If the result is on the **same board** while filters are active, the filters remain active in the background. `CardDialog` still opens cleanly because `App.tsx` resolves `card` via `findBoardCard(dialogBoard, cardId)` against the **unfiltered** `current.data`, even if the card is hidden from `visibleBoard` (in that case, `BoardCanvas.tsx`'s `scrollIntoView` lookup for `[data-card="..."]` is a silent no-op).

### 4.2 Composition Inside Board Filters (`matchesFilter` in `apps/web/src/board/filters.ts`)

Board filters evaluate **AND across active groups** and **OR within multi-select groups**:

```text
card matches ⟺
     (keyword is blank OR title/description contains keyword)
 AND (no label filter  OR (noLabels ∧ card has 0 labels)    ∨ (card has ANY selected labelId))
 AND (no member filter OR (unassigned ∧ card has 0 members) ∨ (card has ANY selected memberId))
 AND (no due filter    OR card matches selected single due preset)
```

Exact semantics of each group:

1. **Keyword (`filter.keyword`):** Blank/whitespace-only keywords are inactive and leave other active groups untouched (`activeFilterCount` ignores whitespace-only keywords).
2. **Labels (`filter.labelIds`, `filter.noLabels`):**
   - Multi-select **OR** across selected `labelIds` and `noLabels`.
   - Reads `card.badges?.labels ?? []`; cards with missing `badges` or empty `labels` match `noLabels`.
   - Cannot express AND across labels (e.g., "has both `Bug` and `Urgent`") or negation ("does not have `Blocked`").
3. **Members (`filter.memberIds`, `filter.unassigned`):**
   - Multi-select **OR** across selected `memberIds` and `unassigned`.
   - Reads `card.assigneeIds ?? (card.assigneeId ? [card.assigneeId] : [])` (legacy single-assignee fallback).
   - Cannot express AND across members ("assigned to both Alice and Bob") or negation.
4. **Due date (`filter.due: DueFilter | null`):**
   - **Single-select** (clicking the currently selected option clears it back to `null`).
   - Evaluated against `today = localDay()` (local `YYYY-MM-DD`), kept live across local midnight/DST transitions via `useSyncExternalStore(subscribeLocalDay, localDay)` in `App.tsx` (`apps/web/src/card/model.ts`).
   - Preset definitions:
     - `'overdue'`: `Boolean(card.dueDate) && !card.completed && card.dueDate < today` (strictly before local today; excludes completed cards).
     - `'dueSoon'`: `Boolean(card.dueDate) && !card.completed && card.dueDate >= today && card.dueDate <= weekOut`, where `weekOut` is `today + 7` calendar days using a DST-safe noon anchor (`new Date(today + 'T12:00:00')`). Inclusive of both today and day +7 (8 calendar days total).
     - `'noDate'`: `!card.dueDate` (includes start-date-only cards and completed cards with no due date).
     - `'completed'`: `card.completed === true` (regardless of `dueDate`).
   - Because `'completed'` occupies the single `due` slot, completion state **cannot** be composed with `'noDate'`, `'overdue'`, or `'dueSoon'`, and there is no `'incomplete'` filter.
5. **Archive state:** Does **not** compose with either Global Search or Board Filters. Active-only visibility (`archived_at IS NULL` on board, list, and card) is hard-coded in `search.ts`, `boards.ts`, and `access.ts`.

### 4.3 Badge Count, Views, Drag-and-Drop & Lifecycle

- **Active filter count badge (`activeFilterCount` in `filters.ts`):** Counts individual facets (`1` for non-blank keyword + `labelIds.length` + `noLabels` + `memberIds.length` + `unassigned` + `1` for `due`), not the number of active groups.
- **Applies across all 3 board views (`App.tsx`):** `visibleBoard = filterBoard(board, filter, today)` feeds `BoardCanvas`, `BoardTableView` (`tableRows(visibleBoard)`), and `BoardCalendarView` (`calendarCards(visibleBoard)`).
  - In **Board** view, every list column stays visible even when 0 cards match (`filterBoard()` maps each list's `cards` array without dropping lists).
  - The board header hero switches from `{totalCards} cards` to `{visibleCards} of {totalCards} cards` when `isFiltered`.
- **Reordering while filtered (`apps/web/src/board/drag.ts` — `projectMove`):** Dragging or `Alt + Arrow`-moving a card in a filtered Board view translates the visual drop index in `visibleBoard` back to the true adjacent `previousCardId` / `nextCardId` in the unfiltered `board`, preserving hidden cards in place (verified in `tests/drag.test.ts`).
- **List menu bulk actions do NOT respect active filters (`BoardCanvas.tsx`):** `Lane` passes `fullList={board.lists[i] ?? list}` (unfiltered) to `ListMenu`. Consequently, **Move all cards**, **Archive all cards**, **Copy list**, and **Sort by** operate on *every* active card in that list, including cards hidden by the active filter.
- **Ephemeral state:** `filter` lives only in React component state (`useState` in `App.tsx`) — it is not serialized to URL query parameters, is lost on reload, and resets when switching boards.

---

## 5. Performance Limits & Scaling on Large Boards

### 5.1 Backend / D1 Bottlenecks

1. **Unindexed full scan in `GET /api/search` (`apps/api/src/routes/search.ts`):**
   - There is **no FTS5 virtual table** or text index in `apps/api/migrations/` (`0001`–`0007`) or `apps/api/src/db/schema.ts`.
   - Every search joins `board_members` (`board_members_user_id_idx`) → `boards` → `lists` (`lists_board_id_idx`) → `cards` (`cards_list_id_idx`) and runs `instr(replace(...lower(col)...), lower(?)) > 0` across both `cards.title` (up to 200 chars) and `cards.description` (up to 20,000 chars) for **every active card** accessible to the user.
   - Ordering by `boards.title ASC, boards.id ASC, lists.position ASC, lists.id ASC, cards.position ASC, cards.id ASC` spans three tables and `boards` has no index on `(title, id)`, so SQLite must sort matching rows in a temporary B-tree. *(Exact `EXPLAIN QUERY PLAN` for `GET /api/search` and real D1 latency/CPU timings are **unverified** — no shell or D1 execution was run; `tests/api.test.ts` asserts `EXPLAIN QUERY PLAN` only for `lists`, `cards`, `comments`, and `checklist_items`.)*
   - Bound parameter count stays safely below D1's 100-parameter cap even in the worst case: up to 14 distinct Czech letters × 2 params + 1 needle = 29 params per column × 2 columns = 58 + 3 (`userId`, `limit`, `offset`) = **61 bound parameters max** (tested under `assertD1Limits` in `tests/api.test.ts`).
   - Deep `OFFSET` pagination (`LIMIT 51 OFFSET ?`): each **Show more** click re-executes the full text scan and sort, discarding `offset` rows.

2. **Sequential multi-page board loads + `OFFSET` cost (`apps/api/src/routes/boards.ts`, `apps/api/src/db/details.ts`, `apps/web/src/lib/api.ts`):**
   - `GET /api/boards/:id` paginates at **250 slots/page** (`readPage(c, 250)`), where each slot is one active card or one empty active list.
   - `api()` in `apps/web/src/lib/api.ts` automatically chases `X-Next-Offset` in a **sequential `while` loop** until every page is fetched before returning `BoardDetail` to TanStack Query. On a 2,500-card board, opening the board performs **10 sequential Worker/D1 round-trips** before rendering or filtering.
   - Because `GET /api/boards/:id` uses SQL `OFFSET`, scanning page `k` discards `250 * k` joined rows on each request (quadratic `O(N²)` total rows scanned across all pages of a full load).
   - Inside each page, `boardCards()` (`apps/api/src/db/details.ts`) runs a 3-statement `db.batch` containing **4 correlated scalar `COUNT(*)` subqueries per card** (`checklist_items` total, `checklist_items` completed via covering index `checklist_completed_idx`, `attachments`, `comments`) — up to 1,000 correlated counts per 250-card page. When `ids.length > 90`, it binds `ids` as a single JSON array via `json_each(?)` to stay under D1's 100-parameter limit.
   - **Full description payload on every board load:** `toCard()` sends the complete `description` (up to 20,000 chars per card) in `GET /api/boards/:id` so client-side keyword filtering works without an API call, even though `BoardCanvas.tsx` only displays `card.description.slice(0, 500)`. On description-heavy boards, a single 250-card page can approach several megabytes of JSON.
   - **Frequent full-board reloads:** In `apps/web/src/App.tsx` (lines 123–129), the board query sets `refetchOnWindowFocus: true` and `gcTime: 0`, and most mutations invalidate `boardQueryKey(boardId)`. On large boards, switching browser tabs, navigating away and back, or toggling a card checkbox triggers a full sequential re-fetch of all pages.

3. **Archive & card-detail shared-offset pagination (`boards.ts`, `db/details.ts`, `api.ts`):**
   - `GET /api/boards/:id/archived` and `GET /api/cards/:id` (`cardDetail`) apply the same `offset` (`pageSize = 100`) to every batched query (`2` in `/archived`; `7` in `/cards/:id`) and `api()` fetches all pages sequentially before rendering. Opening **Archived items** on a board with 500 archived cards triggers 5 sequential round-trips before showing anything.
   - `GET /api/boards/:id/export` (`boardExport` in `db/details.ts`) is **unpaginated** and loads every active and archived list, card, checklist, item, comment, attachment metadata, label, and member in one Worker invocation. *(Worker memory/CPU limits on very large exports are **unverified**.)*

4. **`OFFSET` pagination drift under concurrent edits (`boards.ts`, `search.ts`, `api.ts`):**
   - Neither `GET /api/boards/:id` nor `GET /api/search` uses keyset/cursor pagination or snapshots. If cards are created, moved, or archived while pages are being fetched, rows near page boundaries can be **skipped or duplicated**.
   - `appendPage()` in `apps/web/src/lib/api.ts` merges split lists across page boundaries (`last.id === more[0]?.id`) and deduplicates `assigneeIds`, but does **not** deduplicate `cards` or `lists`, which can yield duplicate cards in state (and duplicate React keys) if a boundary shift occurs mid-load.

### 5.2 Frontend / Browser Bottlenecks

1. **Un-debounced keyword filtering & repeated work (`FilterMenu.tsx`, `filters.ts`):**
   - `FilterMenu.tsx` calls `onChange({ ...filter, keyword: e.target.value })` on every keystroke with no debounce.
   - `filterBoard()` scans every card and calls `.toLowerCase()` on full `title` and `description` strings (up to 20 KB each) on every keystroke.
   - When `filter.due === 'dueSoon'`, `matchesFilter()` allocates `new Date(today + 'T12:00:00')` and calls `localDay(limit)` **inside the per-card check** (`apps/web/src/board/filters.ts`, lines 60–62) rather than once per filter pass.
   - `FilterMenu.tsx` (lines 52–61) rebuilds `labelMap` and sorts `boardLabels` by iterating every card on the board on **every render** of `FilterMenu` (not wrapped in `useMemo`).
2. **No list, table, or archive virtualization (`BoardCanvas.tsx`, `BoardViews.tsx`, `ArchiveDrawer.tsx`):**
   - `BoardCanvas.tsx` mounts a DOM node + `@dnd-kit/core` `useDraggable` hook + `stripMarkdown(card.description.slice(0, 500))` for every visible card simultaneously.
   - `BoardTableView` renders all matching rows into one `<tbody>`; `ArchiveDrawer` renders all archived cards/lists at once. *(Exact card count where frame drops become noticeable is **unverified** without browser profiling.)*
3. **Zero search cache retention (`Search.tsx`):** `useInfiniteQuery` sets `gcTime: 0`, so closing and reopening `Cmd/Ctrl + K` or editing back to a previous query always re-queries D1.

---

## 6. Obvious User Blind Spots

1. **Comments, checklists, attachments, labels, assignees, board names, and list names are unsearchable:** Typing a comment phrase, checklist item, uploaded PDF filename, label name (`"Urgent"`), assignee email (`"alice"`), board name, or list name (`"Blocked"`) into either Global Search or Board Keyword returns zero hits unless that text also appears in a card's title or description.
2. **Archived items are a search black hole:** Archived cards, archived lists, and archived boards never appear in Global Search or Board Filters. Inside **Archived items** (`ArchiveDrawer.tsx`) and **Archived boards** (`ArchivedBoardsModal`), there is **no search input, no filter, and no read-only card preview** — users on mature boards must visually scroll through chronologically sorted lists and restore a card just to inspect its description, comments, or attachments.
3. **Global Search cannot be filtered or scoped:** A user searching a common term like `"deploy"` across many boards cannot restrict `Cmd/Ctrl + K` to the current board, a label, an assignee, or incomplete/overdue cards, and results show only `title`, `boardTitle`, and `listTitle` (no snippet, no highlight, no due date/completed indicator, no labels).
4. **Unused board labels are missing from `FilterMenu`:** Because `GET /api/boards/:id` omits `availableLabels`, `FilterMenu.tsx` harvests labels only from cards currently active on the board (`card.badges?.labels`). A label that exists on the board (visible inside `CardDialog` → `Labels`) but has zero active cards — or is attached only to archived cards — cannot be selected in **Filter**.
5. **Stale/ghost filter selections have no toggle to remove individually:** `App.tsx` does not prune `filter.labelIds` or `filter.memberIds` when board data or members refresh. If a user filters by a label and that label is deleted or removed from all active cards (or filters by a member who leaves/is removed), the filter stays active, keeps inflating the active-count badge, and disappears from the `FilterMenu` option list — only clicking **Clear filters** clears it.
6. **Multi-word queries fail unless words appear verbatim in order:** Searching `"auth timeout"` does not match `"Fix auth token timeout"`. Both `search.ts` and `filters.ts` require an exact contiguous substring.
7. **Diacritics are strict, and non-Czech Unicode case-folding diverges between Search and Board Filter:**
   - Searching `"prilis"` or `"cafe"` will not match `"PŘÍLIŠ"` or `"Café"` in either surface.
   - Searching `"über"` matches `"Über"` in the **Board Keyword** filter (`JS .toLowerCase()`), but returns **no match** in **Global Search** (`search.ts` only folds ASCII + Czech `[áčďéěíňóřšťúůýž]`).
8. **Raw Markdown syntax breaks phrase searches:** Because both searchers match raw `cards.description`, a card containing `Check **billing** docs` will not match the query `"check billing"` or `"billing docs"`.
9. **Due-date & completion filter gaps:**
   - `Completed` is mutually exclusive with `No due date`, `Overdue`, and `Due within 7 days`.
   - There is no **"Incomplete"** filter, no **"Due today"**, no **"Due later (>7 days)"**, and no custom date range.
   - Cards with only a `startDate` (and `dueDate: null`) match **No due date** and are omitted from **Calendar** view (`calendarCards()` in `selectors.ts` keys exclusively on `card.dueDate`).
   - No AND semantics for labels/members and no NOT/exclude filters.
10. **Misleading Search UI copy and API error messages:**
    - `Search.tsx` renders `placeholder="Card title"` even though descriptions are also searched (whereas `FilterMenu.tsx` accurately says `"Keyword in title or description…"`).
    - `SearchQuerySchema` (`packages/shared/src/index.ts`) reuses `TitleSchema`, so API `400` validation errors for `?q=` return `fields.q: ["Title is required."]` / `["Title must be 200 characters or fewer."]`.
11. **Bulk list actions silently act on filtered-out cards:** With an active board filter showing 2 of 20 cards in a list, clicking **Archive all cards** or **Move all cards** in `ListMenu` (`BoardCanvas.tsx`) archives/moves all 20 cards because `ListMenu` receives `fullList` with no filter-scope warning.
12. **Filters are non-shareable and reset on reload/navigation:** Because `BoardFilter` is local React state in `App.tsx`, reloading the page loses active filters and users cannot bookmark or share a filtered board view.
13. **Minor workflow friction:**
    - Opening **Filter** focuses the **Labels** submenu button instead of the keyword search input (`SmokedMenu.tsx` auto-focuses the first `[data-menu-row]`).
    - Adding a card via a list's inline **+** composer while a filter is active can cause the newly created card to vanish immediately if it doesn't satisfy the active filter (e.g., an active label/member/due filter), with no notice.
    - `Cmd/Ctrl + K` is inactive on `/agents` because `Sidebar` is only mounted inside `Workspace` (`App.tsx`).

---

## 7. Prioritized Next Steps

1. **Fix low-effort correctness & UX rough edges (quick wins):**
   - Return board `availableLabels` from `GET /api/boards/:id` (or fetch them once per board) so `FilterMenu` displays all board labels, and prune deleted/invalid `labelIds` and `memberIds` from `BoardFilter` when board/member queries update.
   - Fix `Search.tsx` placeholder to `"Search titles and descriptions…"`, give `SearchQuerySchema.q` dedicated query error messages instead of reusing `TitleSchema`, and focus the keyword `<input>` when opening `FilterMenu`.
   - Debounce the board keyword input (e.g., 120–180 ms), memoize `boardLabels` in `FilterMenu.tsx`, and compute `weekOut` once per `filterBoard()` call instead of per card in `matchesFilter()`.
   - Clarify or warn in `ListMenu` when **Archive all cards** / **Move all cards** is invoked while a filter is hiding cards.

2. **Add search/filtering to Archived items and Overview/Sidebar:**
   - Add a client-side keyword filter (and list filter) inside `ArchiveDrawer.tsx` and a title filter inside `ArchivedBoardsModal` (and optionally a quick board filter in `Sidebar.tsx` / Overview for users with many boards).
   - Consider allowing read-only inspection of archived cards (or showing description/labels/counts in `ArchiveDrawer`) so users don't have to restore cards just to check their contents.

3. **Upgrade text matching to tokenized multi-word + consistent Unicode/diacritic handling:**
   - Split whitespace-separated terms with AND matching so `"auth timeout"` matches `"Fix auth token timeout"`.
   - Normalize input (`NFC`) and align case-folding/diacritic behavior between global search and board keyword filtering (e.g., diacritic-insensitive matching or SQLite FTS5 `unicode61 remove_diacritics 2`) so European languages and accents behave consistently everywhere.

4. **Replace full-scan `instr()` search with trigger-maintained D1 SQLite FTS5:**
   - Add an FTS5 index covering `cards.title` and `cards.description` (and expand to `comments.body`, `checklists.title`, `checklist_items.title`, and `attachments.filename` as weighted/tagged columns or a secondary entity search) so `GET /api/search` stops scanning every active card body per request and can return match snippets/context (e.g., "Matched in comment").

5. **Compose search with structured filters & persist filter state in URLs:**
   - Sync `BoardFilter` to URL query parameters so filtered views survive reloads and can be shared.
   - Decouple completion (`all` / `incomplete` / `completed`) from due-date presets, and add missing high-value presets (`dueToday`, `startDate` visibility/filtering, and optional AND mode for labels/members).
   - Expose optional filter params (`boardId`, `labelId`, `memberId`, `due`, `completed`, `includeArchived`) on `GET /api/search` so global search and board filters compose cleanly.

6. **Eliminate large-board scaling cliffs:**
   - Deduplicate `lists`/`cards` (or switch to keyset pagination) in `GET /api/boards/:id` and `apps/web/src/lib/api.ts` to prevent boundary duplicates/skips under concurrent edits.
   - Reduce board-load payload bloat by sending a truncated description preview on `GET /api/boards/:id` once text search is backed by an index/server query (keeping full descriptions in `GET /api/cards/:id`), raise `gcTime` on board queries above `0`, and add DOM virtualization to `BoardCanvas` / `BoardTableView` / `ArchiveDrawer` for boards with hundreds of cards.
