# Tact Mobile & Touch Behaviour Inventory

Static code-verified inventory of small-screen layout, touch interactions, mobile input/viewport mechanics, and iOS Safari risks across `apps/web/index.html` and `apps/web/src/`.

**Related docs (not repeated here):**
- Loading, empty, error, stale/offline, and mutation-feedback states: [docs/frontend-states.md](frontend-states.md)
- ARIA roles/labels, keyboard focus rings, color contrast, and WCAG 2.5.8 target-size audit: [docs/accessibility-audit.md](accessibility-audit.md)
- Keyboard shortcuts (including `Alt + Arrow` board reordering): [docs/keyboard-shortcuts.md](keyboard-shortcuts.md)

---

## 1. Responsive Behaviour as Implemented

### 1.1 Breakpoints Defined in CSS and JS

Tact defines **7 distinct width breakpoints** and **1 pointer media query** across stylesheets and `window.matchMedia()` calls. No `@media (hover: hover)` or `@media (hover: none)` query exists anywhere in the codebase.

| Query | Files | Implemented Behaviour |
| --- | --- | --- |
| `max-width: 1050px` | `apps/web/src/Agents.module.css` | `/agents` `.board` drops from 4 columns to 2 columns (`repeat(2, minmax(0, 1fr))`). |
| `max-width: 850px` | `apps/web/src/card/Card.module.css`, `apps/web/src/card/CardDialog.tsx`, `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/board/selectors.ts` | `CardDialog` narrows to `min(620px, calc(100vw - 24px))` (`max-height: 94dvh`) and stacks `.details` + `.commentsPane` into one vertical scroll container (`.layout { display: block; overflow: auto }`). Header Comments icon changes from toggle-hide/show to always-open + `scrollIntoView({ block: 'start' })`. Tapping a card's `[data-comments-shortcut]` badge navigates with `{ state: { comments: true } }`. |
| `(max-width: 850px) and (pointer: coarse)` | `apps/web/src/card/Badges.module.css` | Enlarges `[data-comments-shortcut]` badge to a `min-height: 32px` tinted pill. (Only pointer-capability media query in the repo.) |
| `max-width: 760px` | `apps/web/src/App.module.css`, `apps/web/src/App.tsx`, `apps/web/src/components/Sidebar.module.css`, `apps/web/src/board/BoardCanvas.module.css`, `apps/web/src/board/useEdgeScroll.ts`, `apps/web/src/board/BoardViews.module.css`, `apps/web/src/styles/global.css` | **Primary mobile breakpoint.** `.workspace` collapses to `100%`; `Sidebar` hides until `[data-open='true']` fixed drawer (`min(318px, 90vw)` with `50px` rail + sidebar) + `.scrim`; `matchMedia` listener auto-closes drawer on resize across `760px`. Header height `58px → 56px`, padding `28px → 14px`. `.viewSwitch` hides text labels (icon-only `36×36px`). Board lanes switch to `flex-basis: min(84vw, 304px)`; `useEdgeScroll` activates single-column edge sliding for card drag. Global `input, textarea` raised to `font-size: 16px`; `.icon` raised to `38×38px`; `.toolPill`/`.actionPill`/`.checkBtn` raised to `36px`. |
| `max-width: 680px` | `apps/web/src/Agents.module.css` | `/agents` `.board` and `.runner` collapse to single column (`100%`); `h1` `34px → 28px`. |
| `max-width: 560px` | `apps/web/src/card/Card.module.css` | `CardDialog` becomes full-viewport (`width: 100%; height: 100dvh; max-height: 100dvh; border: none; border-radius: 0`). Left indents (`.quick`, `.properties`, `.indent`) reset to `0`; `.properties small` hidden; checkboxes grow `16px → 24px`; `.quick button`, `.mini`, `.calendar button`, `.palette button`, `.comment button` get `min-height: 36px`; attachment names wrap instead of truncating. |
| `max-width: 420px` | `apps/web/src/App.module.css` | Header `.actionPill` hides text (`span { display: none }`) and shrinks to `36×36px` icon-only circles (`Share board`/`Members`, `Archived`, `New board`). |
| `max-width: 400px` | `apps/web/src/components/WorkspaceDialogs.module.css` | `Share` `.person` tightens gap (`10px → 8px`), email text (`13.5px → 12.5px`), and `select` padding (`6px 4px`). |

### 1.2 Board Views & Columns on Narrow Screens

- **Board view (`apps/web/src/board/BoardCanvas.module.css`)**: **Horizontal scroll strip** (`display: flex; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain`). Columns never stack or collapse. At `<= 760px`, lanes take `flex-basis: min(84vw, 304px)` with `12px` gap and `16px` horizontal padding, showing one full column plus a peek of the next column; cards scroll vertically inside `.stack { overflow-y: auto; max-height: 100%; }`.
  - `.canvas` sets `scroll-padding: 16px` (desktop `32px`) **without** `scroll-snap-type` / `scroll-snap-align`, so horizontal swiping is free-scroll rather than snapping cleanly to columns.
  - Because `.add:has(.newList) { flex-basis: 158px }` (specificity `(0,2,0)`) overrides `@media (max-width: 760px) .add { flex-basis: min(84vw, 304px) }` (`(0,1,0)`), the collapsed **Add list** button stays `158px` wide while the open list composer expands to `min(84vw, 304px)`.
- **Table view (`apps/web/src/board/BoardViews.module.css`)**: **Horizontal-scrolling 6-column table** inside `.tableWrap { overflow: auto }`. Does not reflow into stacked cards on phones; `.cardCell { min-width: 180px }` plus 5 `nowrap` columns require sideways scrolling (~600px+ total width) with no sticky first column or scroll hint.
- **Calendar view (`apps/web/src/board/BoardViews.module.css`)**: **Squeezed 7-column grid** (`grid-template-columns: repeat(7, minmax(0, 1fr))`) with no `min-width` or agenda fallback. On a `375px` phone (`343px` inside `16px` wrap padding), each day column is **`~49px` wide** (`~39px` after `5px` padding; **`~22px` text width** inside `.calCard` after `padding: 5px 7px` and `3px` left border), truncating card titles to 2–3 characters.
- **Overview (`/`, `apps/web/src/App.module.css`)**: `.grid` uses `repeat(auto-fill, minmax(min(100%, 260px), 1fr))` and collapses cleanly to 1 column on phones.
- **Agents (`/agents`, `apps/web/src/Agents.module.css`)**: Stacks cleanly to 1 column at `<= 680px`.

### 1.3 Header, Toolbar Overflow & Fixed-Width Traps

1. **Board `.header` right-side overflow & crushed title (`apps/web/src/App.tsx`, `apps/web/src/App.module.css`)**:
   - `.headerRight` has `flex-shrink: 0` (`App.module.css:91`), `.header` does not wrap, and `.main` has `overflow: hidden` (`App.module.css:18`).
   - On a `375px` phone (`347px` inside `14px` padding), non-shrinking chrome on a board route consumes:
     - Left fixed: menu (`38px`) + crumb icon (`16px`) + star (`38px`) + actions (`38px`) + gaps = **`~154px`**.
     - Right fixed: `Filter` `.toolPill` (text `"Filter"` is **never hidden** at any breakpoint: `~74px`, or **`~98px`** with active count badge) + `.avatarStack` (always shown when `memberList.length > 0`, **never hidden on mobile**: `28px` for 1 member, up to **`~102px`** for 4 avatars + `+N`) + `Share` `.actionPill` (`36px` at `<= 420px`, **`~115px`** at `421–760px` where `"Share board"` text is still visible) + `8px` gaps.
   - **Result**:
     - On a `375px` phone with 1 member (solo owner, no active filter): `~308px` of `347px` is fixed chrome, leaving **`~39px` (3–4 characters)** for the board title crumb.
     - On a `375px` phone with 4+ members + active filter: fixed items total **`~404px` inside `347px`**, crushing the title to `0px` and clipping `.headerRight` (including the Share button) off the right edge.
     - At **`421px–480px`** (e.g., `430px` iPhone Pro Max): `"Share board"` text reappears (`~115px`), so 4+ members + filter totals **`~483px` inside `402px`**, overflowing right off the viewport.
2. **Calendar 7-column squeeze (`apps/web/src/board/BoardViews.module.css:302-366`)**: No `min-width` on `.calGrid` and no mobile list/week layout; day cards are unreadable on phones.
3. **Table 6-column width (`apps/web/src/board/BoardViews.module.css:91-145`)**: `.cardCell { min-width: 180px }` forces horizontal scroll on phones without a sticky card column.
4. **Sidebar mobile drawer dual-column waste (`apps/web/src/components/Sidebar.module.css:346-356`)**: `.shell[data-open='true']` keeps the `50px` icon rail inside the `min(318px, 90vw)` drawer, shrinking the label sidebar to `~244px` and duplicating 5 actions already inside the drawer (see [docs/accessibility-audit.md](accessibility-audit.md)).
5. **Hero board description vertical consumption (`apps/web/src/App.module.css:160-182`)**: `.heroRow` is `flex: none` above `.viewPanel`; a multi-line `.boardDesc` (`white-space: pre-wrap`) is never clamped/collapsible on phones and can push `.canvas` down to a small fraction of `100dvh`.
6. **Workspace `.failure` row (`apps/web/src/App.module.css:349-354`)**: `display: flex; margin: 28px 32px; gap: 16px` with no `flex-wrap: wrap` and no mobile padding override; long error messages crowd the `Retry` button on narrow screens.
7. **Safe widths (verified non-traps)**: `SmokedMenu` clamps width to `min(${width}px, calc(100vw - 20px))` (`SmokedMenu.tsx:171`), generic `<Modal>` clamps to `min(460px, calc(100vw - 32px))` (`global.css:205`), and `.toast` clamps to `max-width: 90vw` (`global.css:347`).

### 1.4 Card Detail & Modal Sizing

- **`CardDialog` (`apps/web/src/card/CardDialog.tsx`, `apps/web/src/card/Card.module.css`)**:
  - `> 850px`: `min(980px, calc(100vw - 44px))` (or `min(640px, ...)` with comments hidden), `max-height: 90dvh`, 2-column grid.
  - `561–850px`: `min(620px, calc(100vw - 24px))`, `max-height: 94dvh`, stacked single scroll pane.
  - `<= 560px`: Full-bleed `width: 100%; height: 100dvh; max-height: 100dvh; border-radius: 0;` with `.dialog { max-width: 100% }` overriding UA `<dialog>` max-width, and `<Picker>` rendered as a sibling of `.sheet` (`portal={false}`) so `position: fixed` is not trapped by `.sheet`'s `backdrop-filter`.
  - No `env(safe-area-inset-*)` padding is applied to `.top`, `.details`, or `.discussion` at `<= 560px`.
- **Generic `<Modal>` (`apps/web/src/components/Controls.tsx`, `global.css`, `WorkspaceDialogs.module.css`, `ArchiveDrawer.module.css`)**:
  - Stays a floating rounded card (`min(460px, calc(100vw - 32px))`, `max-height: 88dvh`) even on phones.
  - `Search` pins near the top (`margin-top: min(14dvh, 110px)`) with `.results { max-height: min(52dvh, 410px) }`.
  - `Share` (`.people`) and `ArchiveDrawer` (`.list`) cap inner scroll lists at `min(52dvh, 410px)` and `min(50dvh, 380px)`.

---

## 2. Touch Interactions

### 2.1 Drag & Drop Implementation & Mobile Viability

- **Library & events (`apps/web/package.json`, `apps/web/src/board/BoardCanvas.tsx:111-116`)**:
  - Board drag/drop uses **`@dnd-kit/core` v6.3.1** (not HTML5 drag events; HTML5 `onDragOver`/`onDrop` is only used for desktop file upload drops in `CardDialog.tsx:491-502` and `Picker.tsx:300-308`, while phones use `<input type="file">`).
  - Sensors: `MouseSensor` (`distance: 5`) + **`TouchSensor` (`delay: 220, tolerance: 6`)** (DOM `touchstart`/`touchmove`/`touchend`, not `PointerSensor`).
- **Does touch move/reorder work?**
  - **Cards**: **Implemented and intended to work** via 220 ms long-press (`TouchSensor`) plus custom mobile column sliding in `apps/web/src/board/useEdgeScroll.ts` (`<= 760px`). Dragging a card into the outer `min(48px, 12%)` edge slides one column per entry and rearms after moving `12px` back toward center (`edgeDirection`, lines 8–13).
  - **Lists**: **Partially broken/impractical on phones.** `useEdgeScroll` is enabled only when `active?.kind === 'card'` (`BoardCanvas.tsx:73`). Dragging a list handle falls back to `@dnd-kit`'s default `autoScroll` (`threshold.x: 0.065`) while `DragOverlay` renders up to 4 full cards over an `84vw` viewport.
- **Code-evidenced touch drag defects & friction**:
  1. **No `touch-action` CSS anywhere (`BoardCanvas.module.css:89-93`)**: `.handle, .task` set `user-select: none; -webkit-touch-callout: none;` but omit `touch-action`. While omitting `touch-action: none` preserves normal list/board scrolling before the 220 ms delay, on iOS Safari once native scrolling begins or if WebKit commits a scroll gesture, `TouchSensor`'s `touchmove` `preventDefault()` cannot always reclaim the gesture reliably.
  2. **`.quickCheck` blocks `onPointerDown`, not `onTouchStart` (`BoardCanvas.tsx:696`)**: Because `TouchSensor` listens to `touchstart` rather than `pointerdown`, `onPointerDown={(e) => e.stopPropagation()}` does **not** stop touch drag activation on the quick-complete button of a completed card; a slightly long tap (> 220 ms) starts dragging the card instead of unchecking it.
  3. **Edge-scroll collides with iOS Safari edge-swipe Back (`useEdgeScroll.ts:8-13`)**: The left edge trigger (`x < min(48, width * 0.12)` = `45px` on a `375px` screen) overlaps iOS Safari's left-edge back-navigation gesture, and the "edge → pull back 12px → edge again" mechanic has no in-UI cue.
  4. **No hold-progress / press feedback during the 220 ms delay**: Neither `.task` nor `.handle` has `:active` visual feedback while holding before drag activates.
  5. **Pen/stylus input gap**: Using `MouseSensor` + `TouchSensor` (instead of `PointerSensor`) means pure pointer/stylus devices that do not synthesize mouse/touch events cannot drag.

### 2.2 Alternative (Non-Drag) Move & Reorder Paths

| Action | Non-drag touch path? | Code location |
| --- | --- | --- |
| **Move card to another list** | **Yes** (appends to bottom of target list) | `CardDialog.tsx:419-448` (`<select aria-label="Move to list">` inside top-left `.list` pill). |
| **Move all cards in a list** | **Yes** | `BoardCanvas.tsx:379-410` (`ListMenu` → `"Move all cards"`). |
| **Sort cards in a list** | **Yes** (Due date, Title, Newest, Oldest) | `BoardCanvas.tsx:346-378` (`ListMenu` → `"Sort by"`). |
| **Reorder card within a list** | **No** (drag or `Alt + ArrowUp/Down` only) | `BoardCanvas.tsx:140-169` — no menu or `CardDialog` position selector. |
| **Reorder lists left/right** | **No** (drag or `Alt + ArrowLeft/Right` only) | `BoardCanvas.tsx:290-440` (`ListMenu` has no move-left/move-right). |

*(See [docs/accessibility-audit.md](accessibility-audit.md) "Needs Jakub's Design Call" #2 for the related WCAG 2.5.7 finding.)*

### 2.3 Tap Target Sizes on Main Phone Actions (`<= 560px` / `<= 420px`)

[docs/accessibility-audit.md](accessibility-audit.md) raised WCAG 2.5.8 failures (`< 24px`) and bumped several mobile controls to `36–38px`, while noting full Apple HIG `44×44px` remains open. Below are the **actual remaining small targets** verified in CSS on phone viewports, including a CSS-specificity regression:

| Control | File(s) | Computed Phone Size | Notes |
| --- | --- | --- | --- |
| `CardDialog` label chips (`.labels button`) | `Badges.module.css:25`, `Card.module.css:302-311` | **`24px` height** | Determined by `.chip { line-height: 24px }`. |
| Board `.quickCheck` (completed cards) | `BoardCanvas.module.css:202-227` | **`24×24px`** | Sits directly on top of the card-open tap surface. |
| `CardDialog` `+` add-label button (`.labels .mini`) | `Card.module.css:313-316, 879-884` | **`26px` height** | **Specificity bug**: `.labels .mini` `(0,2,0)` overrides `@media (max-width: 560px) .mini { min-height: 36px }` `(0,1,0)`. |
| Header `.avatarStack` (Board members) | `App.module.css:102-116`, `Badges.module.css:16-19` | **`28px` height** | Wraps `24px` avatars + `2px` padding; never resized on mobile. |
| `CardDialog` assigned member avatars | `Card.module.css:295-300`, `Badges.module.css:5-6` | **`28×28px`** | Unchanged at `<= 560px`. |
| Calendar `.calCard` buttons | `BoardViews.module.css:355-366` | **`~28px` height × `~39px` width** | Cramped inside 7-column phone grid. |
| `ArchiveDrawer` `.tab` (Cards / Lists) | `ArchiveDrawer.module.css:11-21` | **`30px` height** | Never resized on mobile. |
| `BoardCanvas` `.handle` (list drag handle) | `BoardCanvas.module.css:62-71` | **`~30px` height** | `padding: 5px 4px`. |
| `CardDialog` `.list` ("Move to list" pill) | `Card.module.css:154-166` | **`~32px` height** | Never resized at `<= 560px`. |
| `ListMenu` `.menuChoices button` | `BoardCanvas.module.css:259-269` | **`32px` min-height** | Never resized on mobile. |
| `CardBadges` comments shortcut pill | `Badges.module.css:104-110` | **`32px` min-height** | Coarse-pointer override at `<= 850px`. |
| `Share` `.person select` | `WorkspaceDialogs.module.css:49-65, 118-120` | **`~32px` height** | `padding: 6px 4px` at `<= 400px`. |
| Global `.primary`, `.danger`, `.subtle` buttons | `global.css:136-148` | **`34px` min-height** | Never raised at `<= 760px` (affects Save, Cancel, Add card/list, Retry, Restore, Archive, Delete). |
| `FilterMenu` `.filterOpt` rows | `BoardViews.module.css:60-71` | **`34px` min-height** | Never raised on mobile. |
| Sidebar `.logoLink` / `.railBtn` / `.searchPill` / `.addBoardBtn` | `Sidebar.module.css:76-153, 362-365` | **`34–36px`** | Below 44px HIG. |
| Header `.actionPill`, `.toolPill`, `.viewSwitch button`, `CardDialog` `.quick`/`.mini`/`.calendar`/`.palette`/`.comment`, Table `.checkBtn` | `App.module.css`, `BoardViews.module.css`, `Card.module.css` | **`36px`** | Raised at `<= 760px`/`<= 560px`; below 44px HIG. |
| Global `.icon` (menu, star, actions, close, `+`, `⋮`, delete) | `global.css:395-398` | **`38×38px`** | Raised at `<= 760px`; below 44px HIG. |
| `SmokedMenu` `.row`, `Sidebar` `.navRow`, `Preferences` `.row` | `SmokedMenu.module.css:59`, `Sidebar.module.css:284`, `Preferences.module.css:25` | **`38–40px` height** | Full-width rows; close to HIG. |
| `/agents` `← Overview` and `View PR ↗` links | `Agents.tsx:96, 159`, `Agents.module.css:16-22` | **`~20px` height** | Inline links with no padding or `min-height`. |
| Board `.newList` (`48px`), Overview `.tile` (`104px`) | `BoardCanvas.module.css:100`, `App.module.css:280` | **`>= 48px`** | Meets Apple HIG. |

### 2.4 Hover-Only Affordances That Disappear on Touch

1. **Card quick-complete toggle (`.quickCheck`, `BoardCanvas.module.css:202-227`)**: `width: 0; opacity: 0` unless `.task:hover`, `.task:focus-within`, or `[data-done='true']`. Incomplete cards never expose board-level completion on touch (see [docs/accessibility-audit.md](accessibility-audit.md) #3).
2. **Card edit-pencil cue (`.editHint`, `BoardCanvas.module.css:238-250`)**: `opacity: 0` unless `:hover` or `:focus-visible`. Visual affordance only (tapping still opens the card).
3. **`title` tooltip-only metadata**:
   - **Assignee emails** on board cards and Table view (`Badges.tsx:39-44`): `Avatar` shows only 2-letter initials; full email is in `title={email}` only (unreadable on touch without opening the card).
   - **Image attachment "Make cover" / "Remove cover" button** (`Sections.tsx:500-519`): bare `<ImageIcon />` with meaning only in `title` / `aria-label` (no visible text label on touch).
   - **Truncated board titles, label chips, sidebar account email, and `CardBadges` icons** (`App.tsx:293`, `Badges.tsx:56, 86-112`, `Sidebar.tsx:295`): rely on `title` attributes that do not appear on touch.
4. **Ungated `:hover` & gliding highlight pill (`useGlidingHighlight.ts`, `Sidebar.tsx`, `SmokedMenu.tsx`, all CSS modules)**:
   - None of the `:hover` styles across the app are wrapped in `@media (hover: hover)`, so iOS Safari leaves tapped buttons/cards in a sticky hover state until another tap.
   - `useGlidingHighlight` activates on `onPointerEnter`, which fires on touch tap and can leave the translucent highlight pill stuck on the tapped row in `SmokedMenu` / `Sidebar` until scroll or outside tap.
5. **Focus-mode chrome dimming (`App.module.css:93-99`, `Sidebar.module.css:96-104`)**: `.headerRight` and `.railStack` stay at `opacity: 0.78` when Focus mode is on (brightening only on `:hover` / `:focus-within`).

---

## 3. Input, Viewport & iOS Safari Details

### 3.1 Viewport Meta & Zoom Behaviour

- **Meta tag (`apps/web/index.html:5-6`)**:
  ```html
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  ```
  - Pinch-to-zoom is **preserved** (no `maximum-scale=1` or `user-scalable=no`).
  - No `viewport-fit=cover` and **zero `env(safe-area-inset-*)`** rules in CSS. Portrait Safari auto-insets by default, but landscape iPhone notches and standalone/home-screen mode have no safe-area padding on full-bleed `CardDialog` (`<= 560px`), fixed `Sidebar` drawer, or fixed `.toast` (`bottom: 22px`).
  - No `<meta name="theme-color" ...>` for Safari browser-chrome tinting.
- **iOS Safari auto-zoom on `< 16px` form controls**:
  - `global.css:383-387` raises `input, textarea { font-size: 16px; }` at `<= 760px`, preventing zoom on most text inputs and textareas.
  - **Three concrete gaps that still trigger iOS Safari auto-zoom**:
    1. **`FilterMenu` keyword `<input type="search">` (`BoardViews.module.css:47-51`)**: `.filterSearch input { font-size: 13px; }` has specificity `(0,1,1)`, **overriding** `global.css`'s `input { font-size: 16px }` `(0,0,1)`! Tapping the board Filter search input zooms iOS Safari.
    2. **All `<select>` elements are omitted from the `16px` rule**:
       - `Share.tsx` `.person select` (`WorkspaceDialogs.module.css:50`): `font-size: 12.5px`.
       - `CardDialog.tsx` `.list select` ("Move to list", `Card.module.css:154-179`): inherits `13px`.
       - `Picker.tsx` `CopyCardForm` `.selectInput` (`Card.module.css:628-636`): inherits `14px`.
    3. **Landscape phones (`> 760px` wide, e.g., iPhone 15 at `844–932px` landscape)**: The `16px` rule is gated on `max-width: 760px` rather than `pointer: coarse`, so inputs drop back to `14px` in phone landscape and trigger auto-zoom.

### 3.2 Virtual-Keyboard Overlap on Card, Comment & Popover Editing

- **Root cause**: `body { overflow: hidden; }` (`global.css:30`), `.workspace { height: 100dvh; }` (`App.module.css:2`), full-screen `CardDialog` (`height: 100dvh`, `Card.module.css:843-853`), and `SmokedMenu` (`position: fixed`, `max-height: calc(100dvh - 20px)`, `SmokedMenu.module.css:3-5`) all size/anchor against the **layout viewport (`100dvh` / `window.innerHeight`)**. On iOS Safari, opening the soft keyboard shrinks only `window.visualViewport`, **not** `100dvh` or `window.innerHeight`. There are zero `visualViewport` listeners anywhere in the app.
- **Concrete overlap points**:
  1. **Comments & Description in `CardDialog` (`Sections.tsx:83-135, 670-699`)**: Focusing `"Write a comment…"` expands the textarea (`rows: 1 → 3`) and mounts the `Save`/`Cancel` `.row` *after* focus at the bottom of `.layout`, often placing `Save`/`Cancel` behind the iOS keyboard with no sticky editor footer.
  2. **Error `.toast` while typing in `CardDialog` (`global.css:341-353`, `Card.module.css:65-68`)**: `.toast` is `position: fixed; bottom: 22px;` against the layout viewport bottom — directly **behind the open soft keyboard**, hiding save/validation errors until the keyboard is dismissed.
  3. **`SmokedMenu` popovers with `autoFocus` inputs (`Picker.tsx:116, 232, 344`, `FilterMenu.tsx:107`, `SmokedMenu.tsx:44-80`)**: Opening **Labels (Create/Edit)**, **Checklist (Add)**, or **Copy card** auto-focuses an `<input>` inside a `position: fixed` popover positioned using `window.innerHeight`. When the keyboard appears, the lower part of the popover (including `Create`/`Add`/`Save` buttons) can sit behind the keyboard; `SmokedMenu`'s capture `scroll` listener (`SmokedMenu.tsx:76`) also repositions the panel on any inner scroll.
  4. **Inline `Composer` (`BoardCanvas.tsx:715-774`)**: Adding a card at the bottom of a long list focuses an input near the bottom of `100dvh`, potentially hiding `Add card` / `Cancel` behind the keyboard.
  5. **`Search` / `Editor` / `Share` modals (`Controls.tsx:96-103`, `WorkspaceDialogs.module.css:1-3, 24-30`)**: `Modal` auto-focuses the first `<input>`. `Search` starts high (`margin-top: min(14dvh, 110px)`), but `.results` (`max-height: min(52dvh, 410px)`) extends behind the keyboard; `Editor` and `Share` stay vertically centered in `100dvh`.

### 3.3 Date & Time Inputs on Mobile

- **Scope**: Only `apps/web/src/card/Dates.tsx` (inside `CardDialog` → `Picker` → `SmokedMenu`) uses date inputs (`<input type="date">` for `Start date` and `Due date`, calendar-day `YYYY-MM-DD`; no time inputs exist).
- **Mobile issues evidenced in code**:
  1. **Double calendar UI**: `Dates.tsx` renders a custom 7-column calendar grid directly above two native `<input type="date">` controls inside a `min(318px, calc(100vw - 20px))` `SmokedMenu`. On iOS Safari, tapping either `<input type="date">` opens iOS's own native calendar popover on top of Tact's custom calendar.
  2. **Implicit single-field coupling**: Tapping a day in the custom calendar only sets `dueDate` (`Dates.tsx:68`), never `startDate`, with no visual hint.
  3. **Outside-pointer dismissal risk (`SmokedMenu.tsx:90-106`)**: `SmokedMenu` closes on any `document` `pointerdown` outside `panelRef`; dismissing a native picker or accidentally tapping outside closes the menu and **discards unsaved date changes** without confirmation.
  4. **Clearing a draft date**: The `"Remove"` button (`Dates.tsx:96-105`) renders only when `card.dueDate || card.startDate` is already saved on the server; clearing a newly entered draft date relies on the browser's native date-picker Clear button.

### 3.4 iOS Safari Specific Risks Visible in Code

1. **`100vh` check**: **Clean** — `100vh` is not used anywhere; the app uses `dvh` consistently. (Remaining `dvh` caveats are virtual-keyboard non-resizing and missing safe-area insets documented in §§3.1–3.2.)
2. **Missing `-webkit-backdrop-filter` in `/agents` (`apps/web/src/Agents.module.css:73, 147`)**: `.runner` and `.column` declare `backdrop-filter: blur(16px)` **without** `-webkit-backdrop-filter` (every other stylesheet includes both). Older iOS Safari (`<= 17.x`) skips the blur, and applying `blur(16px)` to every task column and runner card inside a scrolling container adds GPU compositing cost.
3. **Heavy / stacked / animated `backdrop-filter` layers**:
   - Mobile drawer stacks `.rail` + `.sidebar` (`blur(22px) saturate(185%)`, `Sidebar.module.css:45-51`) over `.scrim` (`blur(6px)`, `App.module.css:374`) over `.header` (`blur(14px)`, `App.module.css:67`) over `.refraction` (`filter: blur(26px)`, `App.module.css:47`).
   - `CardDialog` + `Picker` stacks `SmokedMenu` (`blur(32px)`, `SmokedMenu.module.css:12-17`) over `.sheet` (`blur(36px)`, `Card.module.css:21-22`) over `dialog::backdrop` (`blur(6px)`, `global.css:213-214`).
   - Touch drag animates `.overlay .face` (`blur(22px)`, `BoardCanvas.module.css:315-317`) per frame while simultaneously applying `blur(12px)` on the dragged placeholder (`BoardCanvas.module.css:334-335`) — a known iOS Safari frame-drop hazard during touch drags.
   - `Sidebar.module.css:54`, `Card.module.css:33`, and `SmokedMenu.module.css:23` put `backdrop-filter` in `transition`, triggering non-composited repaints on theme toggle.
4. **Missing `overscroll-behavior` on vertical scroll containers**: `.canvas` sets `overscroll-behavior-x: contain`, and `CardDialog` / `SmokedMenu` / `WorkspaceDialogs` set `overscroll-behavior: contain`, but `.stack` (`BoardCanvas.module.css:122`), `.tableWrap` / `.calWrap` (`BoardViews.module.css`), `.overview` (`App.module.css:256`), `.navList` (`Sidebar.module.css:248`), and `.page` (`Agents.module.css:2`) do not — allowing iOS Safari rubber-banding / pull-to-refresh at scroll edges.
5. **Wasted mobile preload (`apps/web/index.html:9`, `Sidebar.module.css:340-342`)**: `<link rel="preload" as="image" href="/backdrop.jpg" />` downloads the desktop sidebar background image on every phone load even though `.shell` is `display: none` at `<= 760px` until the drawer is opened.
6. **Native `window.confirm()` on `/agents` (`apps/web/src/Agents.tsx:177`)**: Synchronous browser alert dialog instead of Tact's `<Modal>` (also noted in [docs/frontend-states.md](frontend-states.md) and [docs/accessibility-audit.md](accessibility-audit.md)).

---

## 4. Ranked Cheapest-First Fixes for Phone Use

### 4.1 Green Mechanical CSS & Component Fixes (No Product Trade-Offs)

Ordered from smallest/cheapest change upward:

1. **Fix `FilterMenu` & `<select>` iOS Safari auto-zoom (`apps/web/src/styles/global.css`, `apps/web/src/board/BoardViews.module.css`)**:
   - Add `select` to the `16px` rule in `global.css` (`input, textarea, select { font-size: 16px; }`) and extend the media query to `@media (max-width: 760px), (pointer: coarse)` so landscape phones are covered too.
   - Remove or override `.filterSearch input { font-size: 13px; }` on mobile/coarse pointers so it stops overriding `global.css`'s `16px` rule.
2. **Fix `.labels .mini` specificity bug (`apps/web/src/card/Card.module.css:313, 879`)**:
   - Override `.labels .mini { min-height: 36px; }` inside `@media (max-width: 560px)` (or lower specificity) so the `+` add-label button isn't stuck at `26px`.
3. **Stop `onTouchStart` propagation on `.quickCheck` (`apps/web/src/board/BoardCanvas.tsx:696`)**:
   - Add `onTouchStart={(e) => e.stopPropagation()}` alongside `onPointerDown` so tapping/holding a completed card's checkmark doesn't trigger `@dnd-kit`'s `TouchSensor`.
4. **Add `-webkit-backdrop-filter` to `/agents` (`apps/web/src/Agents.module.css:73, 147`)**:
   - Pair `backdrop-filter: blur(16px)` with `-webkit-backdrop-filter: blur(16px)` for consistency across Safari versions.
5. **Gate `:hover` rules & touch-only glide highlight behind `@media (hover: hover)` (`apps/web/src/styles/global.css`, component CSS modules, `apps/web/src/components/useGlidingHighlight.ts`)**:
   - Eliminates sticky hover highlights on iOS Safari after tapping buttons/cards and prevents the glide pill from sticking on touch in `Sidebar` and `SmokedMenu` (skip `moveTo` when `e.pointerType === 'touch'`).
6. **Add `safe-area-inset-*` padding on full-screen mobile surfaces (`apps/web/src/styles/global.css`, `apps/web/src/card/Card.module.css`, `apps/web/src/components/Sidebar.module.css`)**:
   - Add `env(safe-area-inset-bottom)` to `.toast` (`bottom: calc(22px + env(safe-area-inset-bottom))`), mobile `Sidebar` `.sidebar`, and `<= 560px` `CardDialog` `.details`/`.discussion` (and `env(safe-area-inset-top)` to `.top` if `viewport-fit=cover` is ever enabled).
7. **Raise remaining undersized mobile interactive controls to at least `36px` (`apps/web/src/styles/global.css`, `BoardCanvas.module.css`, `BoardViews.module.css`, `Card.module.css`, `ArchiveDrawer.module.css`, `Agents.module.css`)**:
   - Raise `.primary`/`.danger`/`.subtle` (`34px`), `.menuChoices button` (`32px`), `.filterOpt` (`34px`), `ArchiveDrawer` `.tab` (`30px`), `CardDialog` `.list` (`~32px`), header `.avatarStack` (`28px`), and `/agents` `← Overview` / `View PR ↗` links (`~20px`) on mobile breakpoints to match the `36–38px` baseline already used elsewhere.
8. **Wrap `.failure` banner on narrow screens (`apps/web/src/App.module.css:349-354`)**:
   - Add `flex-wrap: wrap` and mobile margin (`18px 16px` at `<= 760px`) so `Retry` never gets squeezed.
9. **Add `overscroll-behavior: contain` to inner vertical scrollers (`BoardCanvas.module.css`, `BoardViews.module.css`, `App.module.css`, `Sidebar.module.css`)**:
   - Prevents unintended Safari pull-to-refresh / document bounce when scrolling `.stack`, `.tableWrap`, `.calWrap`, `.overview`, and `.navList`.
10. **Scope `/backdrop.jpg` preload to desktop widths (`apps/web/index.html:9`)**:
    - Add `media="(min-width: 761px)"` to `<link rel="preload" as="image" href="/backdrop.jpg" />` so phones don't eagerly download a hidden desktop sidebar photo on initial load.
11. **Use `visualViewport` for `SmokedMenu` clamping & scroll `CardDialog` editor actions into view (`apps/web/src/components/SmokedMenu.tsx`, `apps/web/src/card/Sections.tsx`)**:
    - Clamp `SmokedMenu` against `window.visualViewport?.height ?? window.innerHeight` (and listen to `visualViewport` `resize`/`scroll`) so popovers with inputs stay above the virtual keyboard.
    - Scroll the `Save`/`Cancel` row into view when `Comments` expands on focus, and avoid `autoFocus` on touch inside `SmokedMenu` submenus if the keyboard obscures the popover.

### 4.2 Design & Product Decisions for Jakub

Ordered from highest phone-usability impact to broader layout trade-offs:

1. **Board header overflow strategy (`<= 760px` & `421–480px`) (`App.tsx`, `App.module.css`)**:
   - Currently `.headerRight` (`Filter` + `.avatarStack` + `Share`) overflows off-screen on 375–480px phones with multiple members and crushes the board title to `0–4` characters.
   - **Decision**: Hide `.avatarStack` on mobile (`<= 760px`, since `Share`/`Members` opens the member list), collapse `"Filter"` text to icon+badge at `<= 480px` (matching `.actionPill`), and move the `.actionPill` icon-only breakpoint from `420px` up to `560px` — *or* split the board header into two compact rows on phones?
2. **Non-drag touch reorder for cards & lists (`BoardCanvas.tsx`, `CardDialog.tsx`)**:
   - Touch drag is inherently finicky on narrow horizontal carousels (edge-scroll vs iOS swipe-back, broken off-screen list drag).
   - **Decision**: Add single-tap menu controls ("Move left" / "Move right" in `ListMenu`; list + position or "Move up" / "Move down" / "Move to top/bottom" in `CardDialog` / card actions) alongside touch drag, or invest in improving drag (e.g., visual hold feedback + explicit edge zones + list `useEdgeScroll`)?
3. **Board column scrolling: free-scroll vs scroll-snap (`BoardCanvas.module.css`)**:
   - Currently horizontal scrolling is free-scroll (`84vw` lanes, no snap).
   - **Decision**: Add `scroll-snap-type: x proximity` / `mandatory` (disabled while dragging) so swiping between lists lands cleanly on each column, or keep free-scroll?
4. **Calendar & Table views on phones: dedicated mobile layout vs horizontal scroll (`BoardViews.tsx`, `BoardViews.module.css`)**:
   - **Calendar**: Current 7-column grid squeezes day cards to `~22px` of text on a `375px` phone. **Decision**: Switch to a mobile agenda/day-list view (or horizontal-scrolling min-width week/month grid with `min-width: 640px`), or hide Calendar on narrow screens?
   - **Table**: Current 6-column table requires sideways scrolling. **Decision**: Keep horizontal scroll (optionally with sticky first `Card` column), hide secondary columns on `<= 680px`, or switch to stacked card rows?
5. **Apple HIG `44×44px` targets & board density (`global.css`, `App.module.css`, `Card.module.css`, `BoardCanvas.module.css`)**:
   - Current mobile targets are `36–38px` (with `.quickCheck` at `24px` and hidden on incomplete touch cards).
   - **Decision**: Step primary mobile controls up to `44×44px` (requiring slightly taller header/toolbars or moving secondary actions into menus) and decide whether `.quickCheck` should be permanently visible on `@media (hover: none)` (overlaps [docs/accessibility-audit.md](accessibility-audit.md) #3 & #4).
6. **Card `Dates` picker on mobile (`Dates.tsx`, `Card.module.css`)**:
   - Currently shows both a custom mini-calendar and two native `<input type="date">` fields inside a floating `SmokedMenu`.
   - **Decision**: On phones (`<= 560px`), hide the redundant custom calendar grid (relying on native date pickers), or turn `CardDialog` pickers (`SmokedMenu`) into bottom sheets on mobile so they don't collide with the virtual keyboard?
7. **Mobile sidebar drawer: keep or drop the `50px` icon rail (`Sidebar.tsx`, `Sidebar.module.css`)**:
   - Currently the mobile drawer renders both the `50px` icon rail and the full labeled sidebar (duplicating 5 controls and narrowing board titles).
   - **Decision**: Hide `.rail` at `<= 760px` so the drawer is a single clean vertical nav list, or keep the rail for visual parity with desktop (overlaps [docs/accessibility-audit.md](accessibility-audit.md) #7)?
8. **Mobile GPU / `backdrop-filter` budget (`BoardCanvas.module.css`, `Card.module.css`, `Sidebar.module.css`, `App.module.css`)**:
   - Stacked `22–36px` blurs (and per-frame `blur(22px)` on `.overlay` during touch drag) can drop frames on older iPhones.
   - **Decision**: Keep full frosted glass on mobile, or reduce/disable `backdrop-filter` on `.overlay` during touch drag and dial down blur radii on `@media (max-width: 760px)`?
9. **Long board descriptions & touch-visible metadata (`App.module.css`, `Badges.tsx`, `Sections.tsx`)**:
   - **Decision**: Clamp `.boardDesc` on phones (e.g., 2 lines or collapsible) so board lanes keep vertical room; decide whether image attachment "Make cover" icon should show text or move into an action menu on touch, and whether assignee names need any board-level touch reveal beyond opening the card.
