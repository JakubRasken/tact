# Tact Due-Date Views & Overdue Visibility Inventory

This document inventories the view-level picture for due dates in Tact: every UI surface where due dates appear (or are omitted), how each surface evaluates dates and overdue status, whether surfaces can disagree for the same card, what cross-board time/assignee aggregation exists today (and what query/index is missing), how completed/archived/due-today/sorted cards behave in views, and a ranked list of gaps separating unambiguous mechanical work from product decisions for Jakub.

Every claim is verified directly against `apps/web/src/`, `apps/api/src/`, `apps/api/migrations/`, `packages/shared/src/`, and `tests/`. Docs-only inventory; no behaviour changes.

**Related references (not repeated here):**
- Timezone/DST rollover audit & test coverage: [docs/testing.md §2](testing.md#2-timezone--environment-sensitivity), `tests/filters.test.ts`, and `tests/api.test.ts` (Prague midnight persistence/replay)
- Board filter composition & search architecture: [docs/search-and-filtering.md](search-and-filtering.md)
- Notification channels, reminders & preference storage: [docs/notifications-inventory.md](notifications-inventory.md)
- Loading, empty, error & mutation UI states: [docs/frontend-states.md](frontend-states.md)
- Cache freshness & stale-tab divergence: [docs/board-freshness-conflicts.md](board-freshness-conflicts.md)
- Schema, indexes & HTTP routes: [docs/data-model.md](data-model.md), [docs/api-reference.md](api-reference.md)

---

## Executive Summary

- **Per-board views exist, including a monthly Calendar tab** (`Board`, `Table`, `Calendar` on `/boards/:boardId`), **but zero cross-board time views exist.** There is no "Due today", "Upcoming", "Agenda", "My cards", or cross-board calendar view, and Overview/Sidebar show no per-board overdue counts.
- **Overdue work hides in normal use:**
  - Leaving a board hides all its overdue work (Overview, Sidebar, and Global Search show no due dates or overdue counts).
  - Inside a board, **`BoardCalendarView` never styles overdue cards** (unlike Board card faces, Table rows, and `CardDialog`).
  - **Cards due today have zero urgency styling** on Board card faces and Table rows — they look identical to cards due months away until local midnight passes, and `FilterMenu` has no "Due today" preset (only 8-day "Due within 7 days").
- **Date logic is uniform date-only (`YYYY-MM-DD`) in browser local time** across all board/card surfaces (`localDay()` in `apps/web/src/card/model.ts`), completely separate from `/agents` (which formats Helicon ISO datetimes in hardcoded `Europe/Prague`). Even so, surfaces **can disagree** visually (`Calendar` omits overdue), structurally (`Table` drops `startDate`; `Calendar` drops start-only cards), on stale open `CardDialog` refreshes, and across users in different timezones.
- **Sorting by due date exists only as a destructive, server-persisted list action** (`POST /api/lists/:id/sort` `{ by: 'dueDate' }`), not as a view-only Table/Board sort. It is stable in V8 TimSort, puts undated cards last, and **sorts completed past-due cards to the very top**.

---

## 1. Surface-by-Surface Due-Date Matrix

All Tact card dates are stored and transmitted as bare ISO calendar dates (`YYYY-MM-DD`, validated by `z.iso.date()` in `packages/shared/src/index.ts:163-164, 279-280`, stored in `cards.start_date` and `cards.due_date` in `apps/api/src/db/schema.ts:75-76`). No time-of-day or timezone is stored.

| Surface & File(s) | What Renders | Date Representation & Timezone Source | Overdue Predicate & Visual Treatment | Live Midnight Update? |
| --- | --- | --- | --- | --- |
| **Board View — Card Face Badge**<br>`apps/web/src/board/BoardCanvas.tsx:608`<br>`apps/web/src/card/Badges.tsx:66-100`<br>`apps/web/src/card/Badges.module.css:89-99` | `cardDateLabel(card)` (`MMM D`, `MMM D – MMM D`, or `Starts MMM D`; year omitted if equal to local `new Date().getFullYear()`). Renders green check icon alone if `completed` with no dates. | Date-only (`YYYY-MM-DD`), formatted via `displayDate()` (`new Date(v + 'T12:00:00').toLocaleDateString('en-US', ...)`), **browser local TZ** (`model.ts:59-99`). | `card.dueDate && card.dueDate < localDay() && !card.completed`.<br>Overdue → red pill (`.late`, `Clock`, `title="Overdue"`).<br>Completed → green pill (`.done`, `CircleCheck`, `title="Complete"`).<br>Due today / future / start-only → muted text, `Clock`, `title="Dates"`. | **Indirect** — `Badges.tsx:86` calls `localDay()` directly; re-renders at local midnight because parent `App.tsx:167` subscribes to `subscribeLocalDay`. |
| **Board View — Table Tab**<br>`apps/web/src/board/BoardViews.tsx:21-140`<br>`apps/web/src/board/BoardViews.module.css:225-242` | `Due date` column shows `displayDate(card.dueDate)` or `—`. **Ignores `startDate`** (start-only cards show `—`; ranged cards show `dueDate` only). No column-sort controls. | Date-only (`YYYY-MM-DD`), **browser local TZ** (`localDay()` at `BoardViews.tsx:27`). | `card.dueDate && card.dueDate < today && !card.completed`.<br>Overdue → red cell (`data-late`).<br>Completed with `dueDate` → green cell (`data-done`).<br>Due today / future → muted text. | **Indirect** — calls `localDay()` on render; re-renders via `App.tsx:167`. |
| **Board View — Calendar Tab**<br>`apps/web/src/board/BoardViews.tsx:142-257`<br>`apps/web/src/board/selectors.ts:16-30`<br>`apps/web/src/board/BoardViews.module.css:262-365` | Per-board **monthly grid** (Sun–Sat) with Prev/Next/`Today` controls and non-interactive `"{N} without due date"` counter. Places cards on `dueDate` only (**ignores `startDate`**; no multi-day range bars; start-only cards counted as unscheduled). | Date-only (`YYYY-MM-DD`), **browser local TZ** (`localDay()` at `BoardViews.tsx:150`). Cell keys built via `localDay(new Date(year, month, i + 1))`. | **None.** `calCard` sets only `data-completed` (strikethrough) and optional `borderLeftColor: card.coverColor`. Today's date number gets `data-today` / `aria-current="date"`, but **overdue cards have zero visual indicator**. | **Partial** — `today` highlight updates via `App.tsx:167`; displayed month `cursor` stays on the mounted month across month boundaries until clicking `Today`. |
| **Card Dialog — Properties Pill**<br>`apps/web/src/card/CardDialog.tsx:118-266`<br>`apps/web/src/card/Card.module.css:359-375` | `Dates` property button showing `cardDateLabel(card)` + explicit text badge (`Overdue` or `Complete`). | Date-only (`YYYY-MM-DD`), **browser local TZ** (`localDay()` at `CardDialog.tsx:124`). | `card.dueDate && card.dueDate < localDay() && !card.completed`.<br>Renders `<span className={s.overdue}>Overdue</span>` or `<span className={s.complete}>Complete</span>`. | **Indirect** — re-renders at midnight via `App.tsx:167`, **but** `['card', id]` does not refetch on window focus (see §2). |
| **Card Dialog — Dates Editor & Picker Row**<br>`apps/web/src/card/Picker.tsx:621-637`<br>`apps/web/src/card/Dates.tsx:6-117` | Picker row displays `cardDateLabel(card) ?? 'None'`. `Dates` submenu renders Sun–Sat mini calendar + native `<input type="date">` for Start date and Due date. Mini calendar clicks set `dueDate` only. | Date-only (`YYYY-MM-DD`), **browser local TZ** (`localDay()` at `Dates.tsx:8`; `initialDates()` at `model.ts:68-72`). Undated cards pre-fill `dueDate = today`; start-only cards keep `dueDate = ''` and open on `startDate`'s month. | No overdue indicator inside editor. Highlights `today` with `aria-current="date"` and selected `dueDate` with `aria-pressed`. Does **not** validate `startDate <= dueDate`. | `aria-current="date"` updates on re-render; pre-filled `initial` state (`useState`) stays pinned to mount-day if left open across midnight. |
| **Board Header & Filter Menu**<br>`apps/web/src/App.tsx:167-171, 287-490`<br>`apps/web/src/board/FilterMenu.tsx:33-38, 252-290`<br>`apps/web/src/board/filters.ts:53-65` | Board header shows **no** due/overdue counts (only list/card totals and active filter facet count). `FilterMenu` → `Due date` offers 4 single-select presets: `Overdue`, `Due within 7 days`, `No due date`, `Completed` (see [docs/search-and-filtering.md §4.2](search-and-filtering.md#42-composition-inside-board-filters-matchesfilter-in-appswebsrcboardfiltersts)). | Date-only (`YYYY-MM-DD`), **browser local TZ** via one shared `today = useSyncExternalStore(subscribeLocalDay, localDay)` snapshot passed into `filterBoard(board, filter, today)`. | `overdue`: `card.dueDate && !card.completed && card.dueDate < today`.<br>`dueSoon`: `today <= dueDate <= today + 7d` (noon-anchored `T12:00:00`, 8 calendar days inclusive; excludes completed).<br>No `"Due today"` preset. | **Direct & atomic** (`useSyncExternalStore` + `subscribeLocalDay` in `App.tsx:167`). |
| **Overview (`/`) & Sidebar**<br>`apps/web/src/App.tsx:537-588`<br>`apps/web/src/components/Sidebar.tsx` | **Absent.** Shows board titles, `Member` badge, and star state only. No due/overdue badges, no agenda, no "My cards". | N/A | N/A | N/A |
| **Global Search (`Cmd/Ctrl+K`)**<br>`apps/web/src/components/Search.tsx`<br>`apps/api/src/routes/search.ts` | **Absent.** Results show `title` and `boardTitle / listTitle` only (`SearchResult` in `packages/shared/src/index.ts:59-65`). | N/A | N/A | N/A |
| **Archived Items Drawer**<br>`apps/web/src/components/ArchiveDrawer.tsx:177-211`<br>`apps/api/src/routes/boards.ts:273-319` | **Absent in UI.** API returns full `Card` objects (including `dueDate`, `startDate`, `completed`), but `ArchiveDrawer` renders only `card.title` and `card.listTitle`. | API returns raw `YYYY-MM-DD \| null` | None rendered | N/A |
| **Agents Overview (`/agents`)**<br>`apps/web/src/Agents.tsx`<br>`apps/web/src/agentsOverview.ts:6-41` | Unrelated domain (Helicon tasks & runner quotas), noted for TZ contrast: shows quota reset times/countdowns and task durations. | **UTC ISO datetimes** formatted in **hardcoded `Europe/Prague`** (`Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague' })`), independent of browser TZ. | Past-due quota resets show `"awaiting update"`; task staleness uses 10 min / 90 s thresholds. | 1 s `setInterval` + 30 s poll. |

---

## 2. Can Surfaces Disagree About "Overdue" for the Same Card?

**Short answer: Yes** — even though all four active overdue checks (`Badges.tsx:86`, `BoardViews.tsx:52-53`, `CardDialog.tsx:124`, `filters.ts:58`) share the exact same predicate (`Boolean(card.dueDate) && !card.completed && card.dueDate < localDay()`).

Five concrete disagreement modes exist in the current code:

1. **Calendar tab vs. Board / Table / CardDialog (always disagrees visually):** A card due yesterday shows a red overdue pill in Board view, Table view, and `CardDialog`, and matches `Filter → Overdue`, yet renders with plain neutral styling in `BoardCalendarView` (`apps/web/src/board/BoardViews.tsx:226-243`). When browsing a past month, even the `Today` cell highlight is off-screen.
2. **Open `CardDialog` vs. background Board after external edit (stale-tab disagreement):** `['board', boardId]` sets `refetchOnWindowFocus: true`, whereas `['card', summary.id]` inherits `refetchOnWindowFocus: false` (`apps/web/src/App.tsx:123-129`, `apps/web/src/card/CardDialog.tsx:287-291`; see [docs/board-freshness-conflicts.md §1.3](board-freshness-conflicts.md#13-freshness-matrix-by-surface)). If another tab or an agent marks a card complete or changes its `dueDate` and the user returns to the window while `CardDialog` is open, the board card badge updates immediately while `CardDialog` keeps displaying the stale `Overdue` / `Complete` pill until closed/reopened or mutated.
3. **Midnight render-straddle (transient sub-millisecond disagreement):** `App.tsx:167-170` snapshots `today` once for `filterBoard(board, filter, today)`, but does **not** pass `today` as a prop to `BoardCanvas`/`CardBadges`, `BoardTableView`, `BoardCalendarView`, or `CardDialog`. Each of those components calls `localDay()` independently during render. A render crossing `23:59:59.999 → 00:00:00.000` can filter against yesterday while painting a badge against today until `subscribeLocalDay` fires a tick later.
4. **Start-date visibility disagreement across tabs:** A start-only card (`startDate` set, `dueDate: null`) renders `"Starts MMM D"` on Board card faces and `CardDialog` (never overdue), renders `—` in `BoardTableView`, and disappears from the `BoardCalendarView` grid (`unscheduled` count).
5. **Cross-timezone disagreement between collaborators (or travelling user):** Because `dueDate` is a floating `YYYY-MM-DD` with no stored timezone (`users` has only `id, email, created_at` in `apps/api/migrations/0001_users.sql`) and overdue is evaluated against each browser's `localDay()`, at `2026-06-15T22:30:00Z` a card due `2026-06-15` is **Overdue** in `Europe/Prague` (`2026-06-16`) and **not overdue (Due within 7 days)** in `UTC` or `America/New_York` (`2026-06-15`), as pinned in `tests/filters.test.ts:744-760`.

---

## 3. Cross-Board Time Views & Assigned-to-Me Filtering

### 3.1 Current State

**Nothing aggregates due dates, overdue work, or assigned cards across boards.**

- **Frontend routes (`apps/web/src/App.tsx:713-733`):** Only `/`, `/boards/:boardId`, `/boards/:boardId/cards/:cardId`, and `/agents` exist. There is no `/upcoming`, `/calendar`, `/agenda`, or `/my-cards` route, and `Sidebar.tsx` has no such navigation item.
- **Assigned-to-me filtering:**
  - **Cross-board:** Absent.
  - **Single board (`apps/web/src/board/FilterMenu.tsx:203-249`):** Possible manually via **Filter → Members → [select own email]**, which checks `card.assigneeIds` with legacy `card.assigneeId` fallback (`filters.ts:46-51`). There is no one-click `"Assigned to me"` shortcut, and selections reset on board switch or reload (`App.tsx:184-191`).

### 3.2 Existing Cross-Board Endpoints vs. What Is Missing

Only two API endpoints read across a user's boards (`apps/api/src/index.ts:48-55`):

| Existing Endpoint | File | Why It Cannot Power a Cross-Board Due View Today |
| --- | --- | --- |
| `GET /api/boards` | `apps/api/src/routes/boards.ts:22-51` | Returns `Board[]` (`id`, `title`, `description`, `role`, `starred`) only — no cards and no due/overdue counts. Client-side fan-out (`GET /api/boards/:id` per board) would be N+1 multi-page fetches loading full 20 KB descriptions and 4 badge subqueries per card. Could optionally carry per-board overdue/due-soon counts **only if** extended with a client-supplied `today` (`YYYY-MM-DD`) query param (Worker runtime is UTC and `users` has no timezone). |
| `GET /api/search` | `apps/api/src/routes/search.ts:12-69` | Joins `board_members → boards → lists → cards` across active boards/lists/cards, **but** requires a non-empty `q` (`SearchQuerySchema`), filters strictly by substring match on `title`/`description`, omits `dueDate`, `startDate`, `completed`, and assignees from `SearchResult`, and orders by `(boards.title, boards.id, lists.position, cards.position, cards.id)`. |

### 3.3 Exact Missing Query & Index for Cross-Board Aggregation

Supporting a cross-board due/overdue/agenda or "My cards" view requires a **new endpoint** (e.g., `GET /api/cards/due` or `GET /api/my-cards`) plus one **D1 index**:

1. **Missing SQL query (over `board_members → boards → lists → cards`):**
   - **Access & active scope:** `board_members.user_id = :userId`, `boards.archived_at IS NULL`, `lists.archived_at IS NULL`, `cards.archived_at IS NULL` (matching `apps/api/src/routes/search.ts:42-55` and `apps/api/src/db/access.ts`).
   - **Time & completion predicates (client-supplied validated `z.iso.date()` cutoffs so browser-local calendar semantics match board views):**
     - `cards.due_date IS NOT NULL`
     - Optional `cards.completed = 0` (default for overdue/upcoming views)
     - Date window: `cards.due_date < :today` (overdue), `cards.due_date = :today` (today), or `cards.due_date <= :until` (e.g., `today + 7 days` / calendar month range `BETWEEN :from AND :to`).
   - **Optional assigned-to-me predicate:**
     ```sql
     EXISTS (
       SELECT 1 FROM card_members cm
       WHERE cm.card_id = cards.id AND cm.user_id = :userId
     ) OR cards.assignee_id = :userId
     ```
     *(Keeping the legacy `cards.assignee_id` fallback matches `boardCards()` in `apps/api/src/db/details.ts:198-205` and `matchesFilter()` in `apps/web/src/board/filters.ts:47`.)*
   - **Deterministic ordering & pagination:** `ORDER BY cards.due_date ASC, boards.title ASC, boards.id ASC, cards.position ASC, cards.id ASC` with `readPage()` (`X-Next-Offset` or JSON `nextOffset`).
   - **Returned projection:** `id`, `title`, `dueDate`, `startDate`, `completed`, `coverColor`, `listId`, `listTitle`, `boardId`, `boardTitle` (plus optional labels/assignees).

2. **Missing D1 index (`apps/api/src/db/schema.ts:88-96`, `apps/api/migrations/0007_read_order.sql`):**
   - `cards` currently has **only** `cards_list_id_idx(list_id, archived_at, position, id)` — **no index on `due_date`**. Without one, any cross-board due query must scan every active card across all lists of every accessible board. A partial index such as `CREATE INDEX cards_due_date_idx ON cards(due_date, list_id, id) WHERE archived_at IS NULL AND due_date IS NOT NULL` (or `(archived_at, completed, due_date)`) would bound due-date range lookups.
   - For **assigned-to-me**, `card_members_user_idx(user_id)` **already exists** (`0005_trello_parity.sql:18`), making assigned-only lookups index-driven on `card_members` (still joining `cards → lists → boards → board_members` to verify active ancestry and membership).

---

## 4. Overdue, Completed, Archived, Timezone-Boundary & Sorting Semantics

### 4.1 Completed Cards with Past Due Dates

- **Never overdue:** Every overdue check explicitly requires `!card.completed` (`Badges.tsx:86`, `BoardViews.tsx:52-53`, `CardDialog.tsx:124`, `filters.ts:58`).
- **Visual treatment:**
  - Board card face (`Badges.tsx:89-99`) and Table view (`BoardViews.tsx:113-125`): past `dueDate` stays visible in a **green** completed pill; title gets line-through.
  - `CardDialog` (`CardDialog.tsx:257-262`): date text + green `Complete` pill.
  - `BoardCalendarView` (`BoardViews.tsx:226-243`): card remains on its past `dueDate` day cell with muted strikethrough text. **Cannot be filtered out while keeping future/undated incomplete cards visible**, because `FilterMenu` has no `"Incomplete"` option (`Completed` shares the single-select `due` slot).
- **Copy asymmetry (`apps/api/src/routes/cards.ts:463-465` vs `apps/api/src/routes/lists.ts:402-404`):**
  - `POST /api/cards/:id/copy` copies `startDate` and `dueDate` while resetting `completed: false` — copying a completed card with a past `dueDate` immediately produces an **overdue** card.
  - `POST /api/lists/:id/copy` preserves `completed: card.completed` alongside `dueDate`.

### 4.2 Archived Cards (and Archived Lists / Boards)

- **Excluded from all active views & sorts:** `GET /api/boards/:id`, `GET /api/search`, and `POST /api/lists/:id/sort` all filter `archived_at IS NULL` across the ancestor chain (`boards.ts`, `search.ts`, `lists.ts`, `access.ts`).
- **Preserved in D1 & exports:** `due_date`, `start_date`, and `completed` remain unchanged when archived (`boards.ts:273-319`, `details.ts:227-305`).
- **Hidden in `ArchiveDrawer`:** Although `GET /api/boards/:id/archived` returns full `Card` payloads with dates and `completed`, `ArchiveDrawer.tsx:177-211` displays only `card.title` and `card.listTitle`.
- **Re-entry on restore:** Restoring a card, list, or board (`POST /api/{cards,lists,boards}/:id/restore`) re-exposes the card with its original `dueDate` and `completed` state; an unfinished card whose `dueDate` elapsed while archived immediately surfaces as overdue.

### 4.3 Cards Due Today at Timezone Boundaries

Full DST/midnight rollover verification is documented in [docs/testing.md §2](testing.md#2-timezone--environment-sensitivity) and tested in `tests/filters.test.ts` and `tests/api.test.ts:1572-1607`. View-level semantics:

- **Strict `<` boundary:** A card with `dueDate === localDay()` is **not overdue**; it belongs to `Due within 7 days` (`dueSoon`), not `Overdue`.
- **Local midnight flip:** Open board views automatically flip a card from due-today to overdue at `00:00:00.000` **browser local time** (never UTC midnight) via `subscribeLocalDay` (`apps/web/src/card/model.ts:74-84`, `App.tsx:167`), including 23 h spring-forward and 25 h fall-back DST days.
- **Urgency blind spot:** On the day a card is actually due (`dueDate === today`), **only** `BoardCalendarView` highlights today's cell (`data-today="true"`). Board card faces, Table rows, `CardDialog`, and `FilterMenu` provide no visual or filter distinction between "due today" and "due next week / next year" until local midnight turns the card overdue.

### 4.4 Sorting by Due Date Within Lists

Implemented in `POST /api/lists/:id/sort` (`apps/api/src/routes/lists.ts:555-607`) and triggered from `ListMenu` → **Sort by** → **Due date** (`apps/web/src/board/BoardCanvas.tsx:333-366`, shown only when `fullList.cards.length > 1`):

```ts
// apps/api/src/routes/lists.ts:581-585
if (!a.dueDate && !b.dueDate) return a.position - b.position;
if (!a.dueDate) return 1;
if (!b.dueDate) return -1;
return a.dueDate.localeCompare(b.dueDate);
```

- **Exists?** Yes, **server-persisted list sort only** (rewrites every active card's `position` in D1 to `1024, 2048, ...` via `applyRebalance()`, permanently replacing manual card order). There is **no** view-only / non-destructive sort in Board or Table views.
- **Stable?** **Yes (effectively stable under V8/Workers ES2019 TimSort):**
  - `activeCards` is fetched ordered by `asc(cards.position), asc(cards.id)` (`lists.ts:569`).
  - Two undated cards preserve relative `position` (and `id` on tied position via TimSort).
  - Two cards with the same `dueDate` return `0` from `localeCompare`, so TimSort preserves their prior `(position, id)` order.
  - *Minor code note:* `a.dueDate.localeCompare(b.dueDate)` relies on default locale collation rather than explicit ASCII code-point comparison (`<` / `>`) + `a.position - b.position`, though for `YYYY-MM-DD` strings they agree in standard ICU locales.
- **Important view-level caveats:**
  1. **Completed cards sort to the top:** `completed` is ignored by the comparator, so finished cards with past due dates jump ahead of active cards due today.
  2. **`startDate` is ignored:** Start-only cards sort to the bottom alongside undated cards.
  3. **Unfiltered scope:** `BoardCanvas.tsx:464` passes `fullList` to `ListMenu`, so sorting a filtered list reorders all hidden cards in D1 too.
  4. **Ascending only:** Only soonest-first is available.
  5. **Test coverage gap:** `tests/api.test.ts:1636-1645` tests sorting two dated cards (`2026-12-20` vs `2026-12-25`), but does not assert undated-last placement, tied-date stability, or completed-card ordering (also noted in [docs/testing.md §6 Rank 8](testing.md#6-ranked-coverage-gaps)).

---

## 5. Ranked Gaps (Cheapest First)

### 5.1 Green Mechanical Work (Unambiguous, Cheapest First)

Small, self-contained improvements that reuse existing plumbing and fix verified inconsistencies without making product/UX policy calls:

| Rank | Gap | Target File(s) | Scope & Rationale |
| --- | --- | --- | --- |
| **G1** | **Extract shared `isCardOverdue(card, today)` & pass `App.tsx`'s `today` snapshot down** | `apps/web/src/card/model.ts`, `App.tsx`, `BoardCanvas.tsx`, `Badges.tsx`, `BoardViews.tsx`, `CardDialog.tsx`, `filters.ts` | Replaces 4 duplicated inline overdue checks with one helper and eliminates the midnight render-straddle between `filterBoard` and child views. Zero behaviour change in normal renders. |
| **G2** | **Add overdue styling (`data-late`) to `BoardCalendarView` cards** | `apps/web/src/board/BoardViews.tsx`, `apps/web/src/board/BoardViews.module.css` | Reuses the exact same `--danger` / `--danger-soft` overdue tokens already used by Board card faces, Table rows, and `CardDialog` so Calendar stops hiding overdue status. |
| **G3** | **Use `cardDateLabel(card)` in `BoardTableView` `Due date` column** | `apps/web/src/board/BoardViews.tsx` | Aligns Table view with Board card faces, `CardDialog`, and `Picker` so start-only and ranged cards stop showing `—` or dropping `startDate`. |
| **G4** | **Add `"Due today"` filter preset reusing existing `DueFilter` plumbing** | `apps/web/src/board/filters.ts`, `apps/web/src/board/FilterMenu.tsx`, `tests/filters.test.ts` | Pure client-side addition (~5 lines): `due === 'dueToday'` matches `Boolean(card.dueDate) && !card.completed && card.dueDate === today`. Zero API or schema changes. |
| **G5** | **Add `"Assigned to me"` shortcut (or pin current user first) in `FilterMenu`** | `apps/web/src/App.tsx`, `apps/web/src/board/FilterMenu.tsx` | `App.tsx` already has `me.data?.id` and `FilterMenu` already toggles `memberIds`; avoids scanning the member list on every board. |
| **G6** | **Display `dueDate` / `completed` on archived cards in `ArchiveDrawer`** | `apps/web/src/components/ArchiveDrawer.tsx` | `GET /api/boards/:id/archived` already sends `dueDate`, `startDate`, and `completed`; zero backend changes. |
| **G7** | **Add non-destructive column sort (e.g., by `Due date`) to `BoardTableView`** | `apps/web/src/board/BoardViews.tsx` | Lets users sort a board's cards by due date across all lists without permanently mutating D1 `cards.position`. |
| **G8** | **Make `lists.ts` due-date comparator code-point-explicit + add sort regression tests** | `apps/api/src/routes/lists.ts`, `tests/api.test.ts` | Replace `a.dueDate.localeCompare(b.dueDate)` with explicit `<` / `>` + `a.position - b.position` fallback, and pin undated-last, tied-date stability, and completed-card behavior in `tests/api.test.ts`. |

### 5.2 Product & UX Decisions for Jakub (Cheapest First)

Items that require product direction before implementation:

| Rank | Decision | Target Area | Options / Trade-Offs |
| --- | --- | --- | --- |
| **P1** | **Visual urgency for "Due today" / "Due soon" on card faces & Table** | `apps/web/src/styles/tokens.css`, `Badges.tsx`, `BoardViews.tsx`, `CardDialog.tsx` | Currently only strictly overdue cards get colored (`--danger`). Decide whether cards due today (or within 24 h / 7 d) should get an amber warning token (none exists in `tokens.css` today; `Agents.tsx` hardcodes `#e4ad52`) or stay monochrome to preserve `DESIGN.md`'s calm glass aesthetic. |
| **P2** | **Board header overdue counter / one-click overdue filter** | `apps/web/src/App.tsx` | Decide whether the board hero/header should surface an inline overdue count (e.g., clickable `"3 overdue"` activating `Filter → Overdue`) or remain clean counts (`N lists · M cards`) with overdue access staying inside `Filter`. |
| **P3** | **Decouple `Completed` from `Due date` filters & add `"Incomplete"`** | `apps/web/src/board/filters.ts`, `FilterMenu.tsx` | Today `Completed` occupies the single-select `DueFilter` slot, so users cannot filter "Incomplete" (e.g., to hide finished cards on Calendar or Board) or combine completion with `No due date` (also flagged in [docs/search-and-filtering.md §6.9](search-and-filtering.md#6-obvious-user-blind-spots)). Decide whether to split completion into its own filter group. |
| **P4** | **Completed-card sort order, `startDate > dueDate` rules & card-copy dates** | `apps/api/src/routes/lists.ts`, `cards.ts`, `packages/shared/src/index.ts`, `Dates.tsx` | Three small semantic policy calls: (a) should `Sort by due date` push completed cards below active cards or keep strict chronological order; (b) should `startDate > dueDate` be rejected or left unconstrained; (c) should copying a completed card (`POST /api/cards/:id/copy`) keep its past `dueDate` while resetting `completed: false` (immediately overdue) or clear `dueDate`? |
| **P5** | **Cross-board "Due / Overdue / My cards" view (or Overview badges)** | New `GET /api/cards/due` + D1 `cards(due_date)` index, `App.tsx`, `Sidebar.tsx` | Decide between: (a) staying strictly board-centric; (b) adding lightweight per-board overdue counts on Overview tiles (`GET /api/boards?today=...`); or (c) adding a dedicated cross-board **Upcoming / My cards** view (requires new endpoint + index from §3.3). If (c), decide default scope: **all accessible cards** (better for solo personal boards where cards are unassigned) vs. **assigned to me** (with a toggle). |
| **P6** | **Calendar / Agenda view direction** | `apps/web/src/board/BoardViews.tsx`, `App.tsx`, `Sidebar.tsx` | A minimal per-board monthly `BoardCalendarView` already exists. Decide whether to: (a) keep it minimal (with G2 overdue styling); (b) invest in it (Monday-first week option for `Europe/Prague`, week/agenda view, `startDate..dueDate` spans, click-to-schedule); (c) build a cross-board calendar/agenda; or (d) remove the Calendar tab if it isn't used. |
| **P7** | **Reminder & notification policy (proactive due alerts + user timezone)** | Worker `scheduled()`, D1 `users`/preferences | See [docs/notifications-inventory.md §5–§6](notifications-inventory.md#5-gaps-ranked-by-user-value-vs-effort): decide whether passive in-app due views suffice or whether off-app reminders (email/webhook + Cron Trigger + stored user timezone + reminder dedupe table) are worth the operational surface. |
| **P8** | **Date-only vs. optional time-of-day deadlines** | `packages/shared/src/index.ts`, `cards` schema, `Dates.tsx` | Confirm whether date-only `YYYY-MM-DD` stays a permanent invariant (DST-safe, simple, already tested) or if time-of-day deadlines are ever desired. |
