# Tact Accessibility Inventory

Code-verified inventory of Tact's general accessibility across all frontend routes and styles (`apps/web/index.html`, `apps/web/src/`): semantics and screen-reader usability, drag-and-drop non-pointer alternatives, keyboard focus visibility and lifecycle, colour contrast and visual cues, small target sizes, and motion / `prefers-reduced-motion` behaviour.

**Related docs (linked, not repeated here):**
- Keyboard shortcut map & conflicts: [docs/keyboard-shortcuts.md](keyboard-shortcuts.md)
- Responsive layout, touch drag, mobile tap targets (`<= 560px` / Apple HIG `44×44px`), and iOS Safari specifics: [docs/mobile-touch-inventory.md](mobile-touch-inventory.md)
- Loading, empty, error, stale/offline, and toast/mutation state patterns: [docs/frontend-states.md](frontend-states.md)
- Notification and alerting channels: [docs/notifications-inventory.md](notifications-inventory.md)
- Earlier PR fix log & design notes (2026-12-28): [docs/accessibility-audit.md](accessibility-audit.md) — several items listed open there (cross-list keyboard focus restoration and move announcements, mobile drawer focus management, `Composer` cancel focus return, `SmokedMenu` `Tab` wrapping, and WAI-ARIA `tablist`/`tabpanel` wiring) have since been implemented in source and are reflected as current state below.

**Verification method:** Static audit of every component and CSS file under `apps/web/index.html` and `apps/web/src/`, cross-checked against `tests/accessibility.test.ts`. Contrast ratios are computed from sRGB hex/alpha values only where both foreground and background are fully deterministic in CSS/code; pairings over translucent glass, `/backdrop.jpg`, or background gradients are marked **`needs-measurement`**.

---

## 1. Semantics & Screen-Reader Usability

### 1.1 Document Metadata & Landmarks

- **Language & title**: `apps/web/index.html:2` sets `<html lang="en">`. Document title updates dynamically via `document.title` in `apps/web/src/App.tsx:183` (`"{board} · Tact"` / `"Overview · Tact"`) and `apps/web/src/Agents.tsx:66` (`"Agents · Tact"`).
- **Workspace routes (`/`, `/boards/:boardId`, `/boards/:boardId/cards/:cardId`)**:
  - `<aside id="workspace-nav" aria-label="Workspace navigation">` (`apps/web/src/components/Sidebar.tsx:74-79`), containing `<section aria-labelledby={headingId}>` for **Preferences** (`apps/web/src/components/Preferences.tsx:52`).
  - **Missing `<nav>` landmark**: Neither the icon rail nor `.navList` (`Overview`, `Agents`, board links) is wrapped in `<nav>`, so screen-reader landmark navigation finds zero `navigation` landmarks.
  - `<main id="main-content" tabIndex={-1} inert={drawer}>` (`apps/web/src/App.tsx:274`). `<header className={styles.header}>` sits inside `<main>` (generic per HTML-AAM, not a `banner` landmark).
  - Board view lanes use named `<section aria-label={list.title}>` regions (`apps/web/src/board/BoardCanvas.tsx:480-488`).
- **Card detail dialog (`apps/web/src/card/CardDialog.tsx`, `apps/web/src/card/Sections.tsx`)**:
  - Native `<dialog aria-label="Card details">` with `<header className={s.top}>`, unnamed `<section>`s for Description, each Checklist, and Attachments (unnamed `<section>` does not expose a `region` landmark), `<aside aria-label="Comments">`, and `<article>` per comment (`Sections.tsx:550`).
- **Agents route (`/agents`, `apps/web/src/Agents.tsx`)**:
  - `<main className={s.page}>`, named `<section aria-label={label}>` per task column, `<article>` per task, and named `<section aria-label={r.name}>` per runner. No `<nav>` around `← Overview`.
- **Error boundary fallback (`apps/web/src/Recovery.tsx:24-36`)**:
  - Renders `<main role="alert">`, which overrides the `main` landmark role with `alert`.

### 1.2 Heading Order (`h1`–`h6`)

| Surface | Heading Structure | Status / Gap |
| --- | --- | --- |
| **Overview (`/`)** (`App.tsx:495`) | `<h1>` greeting | Clean. Board tiles use `<strong>`; sidebar uses `<div className={s.sectionLabel}>` (`Boards`) and `<div>` (`Preferences`). |
| **Board view** (`App.tsx:359`, `BoardCanvas.tsx:490-519`) | `<h1>` board title only | **Gap**: List headers render `<button className={s.handle}><span>{list.title}</span></button>` with **no `<h2>`**, so heading navigation skips every list. |
| **Table view** (`App.tsx:359`, `BoardViews.tsx:31`) | `<h1>` board title | Clean (table uses `aria-label` + `<th scope="col">`). |
| **Calendar view** (`App.tsx:359`, `BoardViews.tsx:177`) | `<h1>` board title → `<h2 aria-live="polite">` Month/Year | Clean `h1 → h2`. |
| **Card dialog** (`CardDialog.tsx:100`, `Sections.tsx:52, 274, 284, 460, 640`) | `<h2>` card title → `<h3>` Description / Checklist(s) / Attachments / Comments | **Two gaps**: (1) Editing the card title unmounts `<h2>` and replaces it with `<textarea>`. (2) `react-markdown` (`Sections.tsx:86-102`) does not offset heading levels, so Markdown `# Heading` inside `Description` injects an `<h1>` beneath `<h3>Description</h3>`. |
| **Modals** (`Editor.tsx:64`, `Share.tsx:82, 111`, `Search.tsx:36`, `ArchiveDrawer.tsx:66, 100, 276`, `CardDialog.tsx:546`) | `<h2>` modal heading | Clean inside `<dialog aria-label={name}>`. |
| **Agents (`/agents`)** (`Agents.tsx:100, 120, 130, 137, 187, 196`) | `<h1>` Agents → `<h2>` Task board / Crew → `<h3>` columns / runners → `<h4>` tasks | Clean `h1 → h2 → h3 → h4`. |
| **Recovery fallback** (`Recovery.tsx:25`) | `<h2>` only | **Gap**: Skips `<h1>` on full-page error fallback. |

### 1.3 Buttons vs. `div`-with-Click Patterns & Nested Interactive Controls

- **Board card tile (`apps/web/src/board/BoardCanvas.tsx:557-641`) — Critical**:
  - `Task` renders `<div role="button" tabIndex={0} aria-label={card.title} onClick={...} onKeyDown={...}>` (also spreading `@dnd-kit`'s `{...drag.attributes}` before `role`/`tabIndex`).
  - **Nested interactive control (WCAG 4.1.2)**: `<button type="button" className={s.quickCheck}>` (`BoardCanvas.tsx:621-637`) is nested inside `role="button"`. Screen readers treat descendants of `role="button"` as presentational, breaking access to quick-complete.
  - **Label override**: `aria-label={card.title}` hides all child content (labels, description preview, due date/overdue badge, comment/attachment/checklist counts, assignees) from screen readers on the board.
  - **Non-button shortcut**: `[data-comments-shortcut]` (`apps/web/src/card/Badges.tsx:96`) is a `<span title="Comments">` intercepted by `Task`'s `onClick` at `<= 850px` (`BoardCanvas.tsx:568-575`); it is not a focusable `<button>`.
- **Table rows (`apps/web/src/board/BoardViews.tsx:54, 58-92`) — Safe**:
  - `<tr onClick>` acts as a pointer convenience wrapper while keyboard/SR users have native `<button className={s.checkBtn}>` and `<button className={s.cardTitleBtn}>` inside the row.
- **Dialog backdrop click (`Controls.tsx:116`, `CardDialog.tsx:396`) — Safe**:
  - `<dialog onClick>` dismisses only when `e.target === e.currentTarget`; keyboard/SR users have `Escape` and the explicit Close `<button>`.
- **Mobile drawer scrim (`App.tsx:252-260`) — Redundant tab stop**:
  - Scrim is rendered as `<button type="button" aria-label="Close navigation">` outside `<main inert={drawer}>`, creating a duplicate `"Close navigation"` button in the Tab order alongside the `X` button inside `Sidebar.tsx:168-174`.
- **All other triggers**: Verified as native `<button type="button">`, form submit `<button>`, `<Link>`/`<NavLink>` (`<a>`), `<select>`, or `<label>`-wrapped `<input>`.

### 1.4 Form Labels

- **Visible `<label>` + programmatic association**:
  - `Dates.tsx:75-93` (`Start date`, `Due date`), `Picker.tsx:113, 179, 229, 310, 341, 351` (label `Name`, label checkboxes wrapping `<Chip>`, `Checklist title`, `Choose a file`, copy `Title` and `List`), `CardDialog.tsx:419-448` (`<label title="Move to list">` + `<select aria-label="Move to list">`), `Recovery.tsx:29` (saved draft textareas).
- **Programmatic `aria-label` only (no persistent visible `<label>`; placeholder disappears while typing)**:
  - `Editor.tsx:69, 78` (`Title`, `Board description`), `Share.tsx:119, 148` (`Email address`, `Access for {email}`), `Search.tsx:39` (`Search cards`, placeholder still reads `"Card title"` — see [docs/frontend-states.md](frontend-states.md) §5.1), `FilterMenu.tsx:110` (`Filter by keyword`), `BoardCanvas.tsx:753` (`Card title` / `List name`), `CardDialog.tsx:80` (`Title` edit textarea), `Sections.tsx:75, 155, 170, 261, 348, 578, 664` (`Description`, checklist checkbox/title/item inputs, comment edit/new textareas).
- **Error association gap**: Zero form fields set `aria-invalid` or `aria-describedby` referencing validation/API error messages; errors render separately in `<Toast>` or inline alerts, and disabled submit buttons offer no explanation when input is blank.

### 1.5 ARIA Attributes Present vs. Missing by Surface

| Surface & Files | Present | Missing / Defective |
| --- | --- | --- |
| **Workspace & Board**<br>`App.tsx`, `Sidebar.tsx`, `Preferences.tsx`, `BoardCanvas.tsx`, `BoardViews.tsx`, `Badges.tsx` | Skip link (`App.tsx:249`); `main[inert={drawer}]`; mobile menu `aria-expanded` + `aria-controls="workspace-nav"`; full WAI-ARIA tabs on view switcher (`role="tablist"`, `role="tab"`, `aria-selected`, `aria-controls`, roving `tabIndex`, `role="tabpanel"`, `aria-labelledby`, `App.tsx:370-445`); `aria-current="page"` on rail + `NavLink`s; `role="switch" aria-checked` on Preferences; `role="img" aria-label="Starred"` on sidebar star; `aria-pressed` on star & quick-complete buttons; `aria-live="polite" aria-atomic="true"` move announcer (`BoardCanvas.tsx:192-199`); `aria-keyshortcuts` on list handle & card; `<table aria-label>` + `<th scope="col">`; Calendar `<h2 aria-live="polite">` + `aria-current="date"`; `Avatar` `role="img" aria-label` / `aria-hidden` when `decorative`. | No `<nav>` landmark in `Sidebar.tsx`; 5 duplicate controls between icon rail and wide sidebar (`Sidebar.tsx:87-244`); `Task` nests `<button>` inside `role="button"` and masks badge text with `aria-label={card.title}`; list handle's `aria-label="Move {title}"` hides the card count `<small>` (`BoardCanvas.tsx:496-516`); `CardBadges` icons rely on `title` with no `.sr-only` labels (`Badges.tsx:83-127`); `+N` avatar overflow pills (`App.tsx:328`, `Badges.tsx:125`) lack accessible names; Table `dateCell` (`BoardViews.tsx:114-121`) has no SR text for overdue/complete; Calendar `.calCard` (`BoardViews.tsx:222-235`) has no SR completion state and no day-of-week grid semantics. |
| **Card Editor**<br>`CardDialog.tsx`, `Sections.tsx`, `Picker.tsx`, `Dates.tsx` | Native `<dialog aria-label="Card details">`; `LoaderCircle` `role="status"` (`Loading card` / `Saving`); `aria-haspopup="dialog"` + `aria-expanded` on all 7 `.quick` buttons and `Card actions`; `aria-pressed` on Mark complete, Comments toggle, Hide checked, cover image toggle, color/cover swatches, Members options, Calendar day buttons; `role="group"` on Label/Cover palettes with human-readable swatch names (`"Color Mint"`, `"Cover Forest green"`); named `<progress aria-label>`; contextual checklist delete & attachment cover/delete labels; `<aside aria-label="Comments">` + `<time dateTime>`; Dates `<strong aria-live="polite">`. | `<dialog aria-label="Card details">` omits the card title; `Properties` triggers (members, labels, `+`, dates, `CardDialog.tsx:193-245`) and Attachments `Add` (`Sections.tsx:464`) set `aria-haspopup="dialog"` without `aria-expanded`; title/checklist/item edit buttons give no edit affordance in their accessible name; Description `Preview` toggle lacks `aria-pressed` (`Sections.tsx:55`); Comments `Edit`/`Delete` buttons repeat without comment context (`Sections.tsx:601-618`); mobile `<= 850px` Comments header button keeps `aria-pressed` even though it only scrolls (`CardDialog.tsx:457-469`); Markdown links (`Sections.tsx:90`) open in new tab without announcing `"(opens in new tab)"` (unlike `Agents.tsx:163`). |
| **Dialogs**<br>`Controls.tsx`, `Editor.tsx`, `Share.tsx`, `Search.tsx`, `ArchiveDrawer.tsx`, `Agents.tsx` | Native `<dialog>` via `showModal()` (`Controls.tsx:100`); `ArchiveDrawer` full WAI-ARIA tabs + `tabpanel` + contextual Restore/Delete/Export labels (`ArchiveDrawer.tsx:102-310`); `Search` `role="status" aria-live="polite"` on empty state and spinner; `Share` contextual role `<select>` labels and `role="status"` spinner. | `<dialog aria-label={name}>` rather than `aria-labelledby` referencing `<h2>`; `Search` never announces non-zero result counts (`Search.tsx:60-76`); `/agents` task approval uses native `window.confirm()` (`Agents.tsx:177`) instead of `<Modal>`. |
| **Menus**<br>`SmokedMenu.tsx`, `Controls.tsx`, `BoardCanvas.tsx`, `FilterMenu.tsx`, `Picker.tsx` | Triggers align `aria-haspopup="dialog"` + `aria-expanded`; panel uses `role="dialog" aria-label={label} tabIndex={-1}`; submenu rows set `aria-expanded`; collapsed submenu wrapper sets `aria-hidden={!expanded}` and unmounts children; `FilterMenu` options set `aria-pressed`. | `SmokedMenu` traps `Tab` without setting `aria-modal="true"` or marking background `inert` (SR virtual cursor can still browse behind it); submenu trigger rows lack `aria-controls`; portaled menu lacks `aria-controls` from its trigger button. |
| **Toasts**<br>`Controls.tsx`, `App.tsx`, `CardDialog.tsx`, `Recovery.tsx` | `Toast` renders `role="alert"` for errors and `role="status"` when `tone="status"` (`Controls.tsx:148`, `CardDialog.tsx:520`); dismiss button has `aria-label="Dismiss"`. | Live region mounts dynamically with the toast rather than updating a pre-mounted container (less reliable in some Safari/VoiceOver & JAWS setups); 5 s (`App.tsx:221`) and 3 s (`CardDialog.tsx:359`) auto-dismiss timers do not pause on hover/focus (WCAG 2.2.1). *(Toast lifetime/layout differences across views are covered in [docs/frontend-states.md](frontend-states.md) §4 #6.)* |

### 1.6 Drag-and-Drop: Non-Pointer Alternatives

`@dnd-kit/core` is configured with `MouseSensor` and `TouchSensor` only (`BoardCanvas.tsx:109-115`; no `@dnd-kit` `KeyboardSensor`). Custom keyboard handling and UI controls cover the operations unevenly:

| Operation | Keyboard Alternative | Menu / Single-Pointer Alternative | Notes & Gaps |
| --- | --- | --- | --- |
| **Move card between lists** | **Yes** — `Alt + ArrowLeft` / `Alt + ArrowRight` on focused card (`BoardCanvas.tsx:140-169`, `docs/keyboard-shortcuts.md`) | **Yes** — `<select aria-label="Move to list">` in `CardDialog.tsx:419-448` (appends to bottom of target list); bulk `"Move all cards"` in `ListMenu` (`BoardCanvas.tsx:379-410`) | Focus restores across lists via `pendingFocusRef` (`BoardCanvas.tsx:89-100`) and announces via `aria-live="polite"`. Optimistic announcement fires before server confirmation (rollback only raises error toast). `Alt + Arrow` is not surfaced visually and collides with browser Back/Forward on Windows/Linux. |
| **Reorder card within a list** | **Yes** — `Alt + ArrowUp` / `Alt + ArrowDown` on focused card (`BoardCanvas.tsx:140-169`) | **No** (WCAG 2.5.7 gap) | Only bulk `"Sort by"` exists in `ListMenu` (`BoardCanvas.tsx:346-378`); no single-pointer `"Move up"`/`"Move down"` or target-position selector. |
| **Reorder lists left / right** | **Yes** — `Alt + ArrowLeft` / `Alt + ArrowRight` on focused list handle (`BoardCanvas.tsx:490-513`) | **No** (WCAG 2.5.7 gap) | `ListMenu` (`BoardCanvas.tsx:280-436`) has no `"Move left"` / `"Move right"` actions. |
| **Attach file via drag-and-drop** | **Yes** — `Attach file` button → `<input type="file">` (`CardDialog.tsx:174`, `Picker.tsx:297-322`) | **Yes** | Full non-drag parity. |

---

## 2. Focus Management & Visibility

### 2.1 Visible Focus Styles (Global vs. Per-Component)

- **Global rule (`apps/web/src/styles/global.css:76-79, 257-266`)**:
  - `:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }` with `--focus-ring: rgba(245, 245, 247, 0.78)` (`tokens.css:35`).
  - Inputs and textareas suppress outline only for pointer focus (`input:focus:not(:focus-visible), textarea:focus:not(:focus-visible) { outline: none; }`) and explicitly apply `outline: 2px solid var(--focus-ring); outline-offset: 2px;` on `:focus-visible`.
- **Per-component overrides**:
  - `Sidebar.module.css:297-299`: `.navRow:focus-visible { outline-offset: -2px; }` — **DEFECT (WCAG 2.4.7 / 1.4.11)**: On `.navRowActive` (background `--pill-active-bg: #f5f5f7`), the inset `-2px` outline draws `rgba(245, 245, 247, 0.78)` directly on top of `#f5f5f7` (**1.00:1 contrast — invisible focus ring** on the active sidebar link!).
  - `SmokedMenu.module.css:20`: `.panel { outline: none; }` — suppresses focus outline if the panel itself (`tabIndex={-1}`) falls back to receiving focus.
  - `BoardCanvas.module.css:138-140`: `.task:focus-visible { outline-offset: -2px; }` (inset on dark `#161619` card to avoid `.stack` overflow clipping — clearly visible).
  - `WorkspaceDialogs.module.css:67-69`: `.person select:focus-visible { outline-offset: -1px; }`.
  - `Card.module.css:181-184, 794-797`: `.list:focus-within` and `.upload:focus-within` draw the `2px solid var(--focus-ring)` outline around their visually hidden (`opacity: 0`) `<select>` and `<input type="file">`.
  - `Card.module.css:616-624`: `.coverThumb[aria-pressed='true']:focus-visible` shifts `outline-offset` to `3px` to distinguish focus from the `1px`-offset selection outline.

### 2.2 Focus Trapping & Restoration in Dialogs, Menus, and Drawers

| Surface & File(s) | Trapping | Initial Focus | Restoration on Close |
| --- | --- | --- | --- |
| **`Modal`** (`Controls.tsx:86-139`) — `Editor`, `Share`, `Search`, `ArchiveDrawer`, `ArchivedBoardsModal`, `CardDialog` confirm | Native `<dialog>.showModal()` (top-layer trap + inert background) | Focuses & selects first `<input>` if present; otherwise browser picks first focusable child (`X` Close button unless a child sets `autoFocus`, as `Share`/`ArchiveDrawer`/`CardDialog` confirmations do). | Captures `previous = document.activeElement` and calls `previous.focus()` if `previous?.isConnected`. |
| **`CardDialog`** (`CardDialog.tsx:343-354, 568-646`) | Native `<dialog>.showModal()` | **Focus drop on load**: Initial loading branch renders only `Close card` + spinner (browser focuses `Close card`); once `detail.data` arrives, React swaps to the loaded sheet branch, unmounting that button and dropping focus out of the header. | Restores `previous` if `previous?.isConnected`. |
| **`SmokedMenu`** (`SmokedMenu.tsx:83-163`) | Custom `Tab`/`Shift+Tab` wrap inside `handleKeyDown`; `Escape` capture handler. Background is **not** `inert` for SR virtual cursor. | Focuses first `[data-menu-row]` (or `panel` fallback); `autoFocus` inputs in submenus win. Note: `FilterMenu` focuses `Labels` instead of its top keyword `<input>`. | Restores focus to `anchor` unless closed by outside pointer click or focus already moved elsewhere. |
| **Mobile Drawer** (`App.tsx:188-218, 252-274`) | `<main inert={drawer}>` + `Escape` listener. **No `Tab` wrap**: Tab can reach `.skip-link` (pointing to inert `#main-content`) and duplicate `.scrim` close button. | Moves focus to `#workspace-nav` Close button or first focusable control. | Restores focus to `menuBtnRef` (`Open menu`) when closed without opening a dialog/card. |

### 2.3 Focus Loss Scenarios (Verified in Code)

1. **Card archived or deleted from `CardDialog` (`CardDialog.tsx:312-316, 345-353`)**: `CardDialog` closes and tries to focus `previous` (the card tile on the board/table/calendar). Once the card is removed from the DOM, `previous.isConnected` is `false` and **focus drops to `<body>`**.
2. **Card opened from `Search` and closed (`Search.tsx:60-66`, `CardDialog.tsx:345-353`)**: `Search` unmounts when clicking a result `<Link>`, so `CardDialog`'s captured `previous` is disconnected; closing `CardDialog` **drops focus to `<body>`** rather than focusing the board card or search trigger.
3. **Menu-to-modal handoff (`Controls.tsx:53, 96-106`, `BoardCanvas.tsx:327, 424`, `App.tsx:241`)**: Clicking `Rename`, `Archive`, or `Archived items` inside `Actions`/`ListMenu` closes `SmokedMenu` and mounts `<Modal>` in the same render. `Modal`'s `useEffect` captures `document.activeElement` while it is still the unmounting `SmokedMenuRow` (before `SmokedMenu`'s cleanup restores `trigger`), so closing the modal finds `previous.isConnected === false` and **drops focus to `<body>`**.
4. **Board/list archived via `Editor`, or archived item restored/deleted in `ArchiveDrawer`/`ArchivedBoardsModal`, or member/checklist/attachment/comment deleted (`Editor.tsx:50-56`, `ArchiveDrawer.tsx:180-238`, `Share.tsx:86-108`, `Sections.tsx:203, 307, 524, 608`)**: Removing the item's DOM node leaves `previous.isConnected === false` (and canceling in-place confirmations in `ArchiveDrawer` or non-owner `Share` does not return focus to the initiating control).
5. **Inline form submits & comment controls (`BoardCanvas.tsx:236`, `Sections.tsx:341, 569, 595, 644, 681`)**:
   - Submitting a new card in `BoardCanvas` `Composer` calls `close()` without restoring focus to the list's `+` button (only `onCancel` and `Add list` restore focus).
   - Submitting a new checklist item in `ChecklistBlock` omits `restoreAddFocusRef.current = true` (only Cancel sets it).
   - Saving/canceling an edited comment (`CommentItem`), clicking `Cancel` on a new comment (`Comments`), and clicking `Hide comments` (`X`) all unmount/hide the focused control without moving focus to a sibling/trigger.
6. **Auto-dismissing `Toast` (`App.tsx:221`, `CardDialog.tsx:359`)**: Clicking `Dismiss` (or having the 5 s / 3 s timer expire while focused on `Dismiss`) unmounts the toast with no focus target.

*(Inline flows that **do** restore focus cleanly: `BoardCanvas` `Alt+Arrow` moves via `pendingFocusRef`, `Composer` cancel and `Add list` submit, `CardDialog` `Title` Enter/Escape, `Description` Save/Cancel, checklist `Item` edit Save/Cancel, and `ChecklistBlock` title edit and `Add an item` Cancel.)*

### 2.4 Skip Links

- **Workspace (`App.tsx:249-251, 274`, `global.css:81-98`)**: Present — `<a href="#main-content" className="skip-link">Skip to main content</a>` (`transform: translateY(-200%)` → `0` on `:focus-visible`) targeting `<main id="main-content" tabIndex={-1}>`. Minor edge case: remains tabbable while the mobile drawer makes `#main-content` `inert`.
- **Agents (`/agents`, `Agents.tsx`)**: No skip link (single `← Overview` link precedes `<header><h1>Agents</h1></header>`).

---

## 3. Visual Accessibility

### 3.1 Text & UI Colour Contrast Inventory

Deterministic pairings are computed from sRGB values in `apps/web/src/styles/tokens.css` and component modules; WCAG 2.1 AA requires **`>= 4.5:1`** for normal text, **`>= 3.0:1`** for large text (`>= 24px` or `>= 18.67px` bold) and non-text UI components / focus indicators (WCAG 1.4.11).

#### Computed Pairs (Both Values Explicit in Code)

| Element / Usage | Foreground | Background | Ratio | WCAG AA Status | Source |
| --- | --- | --- | ---: | --- | --- |
| Primary text on canvas | `--text-primary` (`#f5f5f7`) | `--bg-canvas` (`#0e0e10`) | **17.71:1** | Pass (AAA) | `tokens.css:9, 21` |
| Primary text on card / tile | `--text-primary` (`#f5f5f7`) | `--surface-card` (`#161619`) | **16.58:1** | Pass (AAA) | `tokens.css:10, 21` |
| Active pill / primary button / active tab | `--pill-active-fg` (`#111114`) | `--pill-active-bg` (`#f5f5f7`) | **17.31:1** | Pass (AAA) | `tokens.css:26-27`, `global.css:150` |
| Secondary text on canvas | `--text-secondary` (`#a6a5ad`) | `--bg-canvas` (`#0e0e10`) | **7.90:1** | Pass (AAA) | `tokens.css:9, 22` |
| Secondary text on lane | `--text-secondary` (`#a6a5ad`) | `--surface-lane` (`#121215`) | **7.66:1** | Pass (AAA) | `tokens.css:12, 22` |
| Secondary text on card | `--text-secondary` (`#a6a5ad`) | `--surface-card` (`#161619`) | **7.40:1** | Pass (AAA) | `tokens.css:10, 22` |
| Secondary text on card hover | `--text-secondary` (`#a6a5ad`) | `--surface-card-hover` (`#1d1d22`) | **6.88:1** | Pass (AA) | `tokens.css:11, 22` |
| Muted text on canvas | `--text-muted` (`#8d8c94`) | `--bg-canvas` (`#0e0e10`) | **5.80:1** | Pass (AA) | `tokens.css:9, 23` |
| Muted text on lane (list counts, calendar headers) | `--text-muted` (`#8d8c94`) | `--surface-lane` (`#121215`) | **5.62:1** | Pass (AA) | `tokens.css:12, 23` |
| Muted text on card (table dashes, check icon) | `--text-muted` (`#8d8c94`) | `--surface-card` (`#161619`) | **5.43:1** | Pass (AA) | `tokens.css:10, 23` |
| Input placeholder on card input | `--text-muted` (`#8d8c94`) | `--surface-input` (`rgba(255,255,255,0.055)`) over `#161619` (`#232326`) | **4.71:1** | Pass (AA) | `tokens.css:10, 13, 23`, `global.css:248` |
| Danger button text | `--danger-text` (`#1c0b0c`) | `--danger` (`#ff7a7a`) | **7.54:1** | Pass (AAA) | `tokens.css:38-39`, `global.css:159` |
| Overdue / danger badge on card | `--danger` (`#ff7a7a`) | `--danger-soft` (`rgba(255,107,107,0.14)`) over `#161619` (`#372224`) | **5.87:1** | Pass (AA) | `tokens.css:38, 40`, `Badges.module.css:94` |
| Danger text on card (`/agents` failed/blocked/deletions) | `--danger` (`#ff7a7a`) | `--surface-card` (`#161619`) | **7.15:1** | Pass (AAA) | `tokens.css:10, 38`, `Agents.module.css:133` |
| Success badge / `/agents` Approve button | `--success` (`#74e0ae`) | `--success-soft` (`rgba(92,214,159,0.16)`) over `#161619` (`#21352e`) | **8.07:1** | Pass (AAA) | `tokens.css:41-42`, `Badges.module.css:99` |
| Success text / icon on card | `--success` (`#74e0ae`) | `--surface-card` (`#161619`) | **11.19:1** | Pass (AAA) | `tokens.css:10, 41`, `Agents.module.css:143` |
| Member avatars (all 6 colors) | `#141418` | `#f4a261`, `#7fd1ae`, `#e9c46a`, `#f28b82`, `#d4a373`, `#c9c9d1` | **7.69:1 – 11.16:1** | Pass (AAA) | `Badges.tsx:12-19, 43`, `Badges.module.css:9` |
| Built-in label chips (all 20 palette colors) | `ink(hex)` (`#101820` or `#fff`) | `Picker.tsx` `palette[0..19]` (tightest: `#206a83` w/ `#fff` at 6.09:1; `#9f8fef` w/ `#101820` at 6.24:1) | **6.09:1 – 16.4:1** | Pass (AA, tested in `tests/accessibility.test.ts`) | `Picker.tsx:39-60`, `model.ts:112-117` |
| Focus ring on dark canvas | `--focus-ring` (`rgba(245,245,247,0.78)`) | `--bg-canvas` (`#0e0e10`) | **10.86:1** | Pass (1.4.11 >= 3:1) | `tokens.css:9, 35`, `global.css:76` |
| **Active sidebar row focus ring** | `--focus-ring` (`rgba(245,245,247,0.78)`, `outline-offset: -2px`) | `--pill-active-bg` (`#f5f5f7`) | **1.00:1** | **FAIL (2.4.7 & 1.4.11)** | `Sidebar.module.css:297-311` |
| **Starred icon on active sidebar row** | `#e9c46a` (`opacity: 0.9`) | `--pill-active-bg` (`#f5f5f7`) | **1.47:1** | **FAIL (1.4.11 >= 3:1)** | `Sidebar.module.css:307-319` |
| **Hairline UI control borders** (inputs, `.subtle`, `.toolPill`, `.select`) | `--border-hairline` (`rgba(255,255,255,0.08)`) | `--surface-card` (`#161619`) | **1.24:1** | **FAIL (1.4.11 >= 3:1)** | `tokens.css:10, 17`, `global.css:168, 234` |
| **Strong UI borders** (input focus, dashed `.newBoard`/`.newList`, `/agents` buttons) | `--border-strong` (`rgba(255,255,255,0.15)`) | `--surface-card` (`#161619`) | **1.59:1** | **FAIL (1.4.11 >= 3:1)** | `tokens.css:10, 18`, `global.css:253`, `App.module.css:334` |
| **Input fill vs. card background** | `--surface-input` (`rgba(255,255,255,0.055)`) | `--surface-card` (`#161619`) | **1.15:1** | **Low boundary cue (1.4.11)** | `tokens.css:10, 13` |

*(Note: `ink(hex)` in `apps/web/src/card/model.ts:112-117` thresholds at relative luminance `> 0.2`. All 20 built-in swatches clear `>= 6.0:1`, though arbitrary API-supplied hex colors near `L ≈ 0.20` would dip to `~4.3:1`.)*

#### Translucent, Photo & Gradient Surfaces (`needs-measurement`)

These surfaces composite semi-transparent fills and `backdrop-filter` over `/backdrop.jpg`, arbitrary scrolling board content, or background gradients, so contrast cannot be certified from tokens alone:

- **Frosted & Clear glass Sidebar / Icon Rail / Preferences (`Sidebar.module.css`, `Preferences.module.css`, `tokens.css:62-135`)**: Text (`rgba(245,245,247,0.78–0.90)`), `.searchPill` (`0.66–0.78`), `.railBtn`/`.addBoardBtn` (`0.82`), and toggle tracks (`--toggle-track-off`/`on`) sit over `/backdrop.jpg` + `--glass-scrim`. Highest risk is **Clear glass mode** (`--glass-sidebar-bg: rgba(16,20,16,0.12)`, `blur(8px)`, `brightness(1.04)`) over the bright upper sky of the photo and **Focus mode** (`--chrome-muted-opacity: 0.78` on `.railStack` and `.account`). → **`needs-measurement`**.
- **SmokedMenu popovers (`SmokedMenu.module.css`, `tokens.css:73-75, 118-120`)**: `.rowValue` (`rgba(245,245,247,0.68)`), `.rowChevron` (`0.66`), `--text-muted` inside `FilterMenu`/`Dates` over `--glass-menu-bg` (`0.78` Frosted / `0.60` Clear) floating over arbitrary board cards or covers. → **`needs-measurement`**.
- **Modals & `CardDialog` sheet (`global.css:191-216`, `Card.module.css:19-28`, `ArchiveDrawer.module.css:30-33`)**: `--glass-sheet-bg` (`0.86` Frosted / `0.72` Clear) over `dialog::backdrop` (`rgba(6,7,10,0.62)`), including `ArchiveDrawer` `.tab span` (`opacity: 0.88` on `--text-secondary`) and `.commentsPane` (`rgba(0,0,0,0.22)` over sheet). → **`needs-measurement`**.
- **Workspace `.header` (`App.module.css:66, 93`)**: `rgba(14,14,16,0.72)` with `blur(14px)` over `.refraction` (`opacity: 0.26`), plus `.headerRight` dimmed to `opacity: 0.78` in Focus mode. → **`needs-measurement`**.
- **`/agents` `.runner`, `.column`, and amber `#e4ad52` quota text (`Agents.tsx:35`, `Agents.module.css:4-8, 63-74`)**: `--surface-input` + `blur(16px)` over `#0e0e10` + top-left radial teal gradient `rgba(86,160,143,0.11)` (computed ~8.5:1 on flat `#0e0e10`, slight gradient variance in top-left corner). → **`needs-measurement`**.

### 3.2 Colour-Alone vs. Text / Icon Cues (WCAG 1.4.1)

- **Passes (colour + text and/or icon)**:
  - **Labels (`Badges.tsx:52-60`)**: Always display `label.name` text inside the colored chip.
  - **Label & Cover swatch pickers (`Picker.tsx:125-138, 257-272`)**: Active swatch renders a `<Check />` icon on a dark badge + `aria-pressed` + human-readable color name.
  - **`CardDialog` due/complete status (`CardDialog.tsx:246-248`)**: Renders explicit `"Overdue"` and `"Complete"` text pills.
  - **Card completion on Board & Table (`BoardCanvas.tsx:621-637`, `BoardViews.tsx:58-92`)**: Icon swap (`<Circle>` → `<CheckCircle2>`) + `line-through` + `aria-pressed`. (Calendar `.calCard` uses `line-through` visually without an icon or SR cue.)
  - **Starred boards**: Outline vs. filled `<Star>` + `aria-pressed` / `aria-label="Starred"`.
  - **`/agents` (`Agents.tsx`)**: Column dots accompany heading text; red `failed`/`blocked` statuses have text; `+`/`−` prefixes accompany diff counts; quota bar colors accompany numeric `%`, bar width, `role="progressbar"`, and `"Stale quota"` text.
  - **Markdown & PR links (`global.css:336`, `Agents.module.css:171`)**: Underlined.
- **Failures (rely on colour alone)**:
  1. **Board card overdue date (`apps/web/src/card/Badges.tsx:83-94`)**: Both normal due dates and overdue dates render `<Clock />` + `{dateLabel}`; overdue differs **only by red `.late` color** (plus hover-only `title="Overdue"`).
  2. **Table view overdue date (`apps/web/src/board/BoardViews.tsx:114-121`)**: `dateCell` renders `{displayDate(card.dueDate)}` with `[data-late="true"]` red styling and **no icon, text, or accessible label** indicating overdue status.

### 3.3 Target Sizes for Small Icon Buttons

*(Full mobile touch target sizing against Apple HIG `44×44px` is inventoried in [docs/mobile-touch-inventory.md](mobile-touch-inventory.md) §2.3; below summarizes WCAG 2.5.8 `24×24px` desktop compliance and icon-button specifics.)*

| Control | File(s) | Desktop Size | Mobile Size (`<= 760px` / `<= 560px`) | WCAG 2.5.8 (`>= 24px`) |
| --- | --- | --- | --- | --- |
| Global `.icon` (menu, star, actions, close, `+`, `⋮`, delete, chevrons, dismiss) | `global.css:120-127, 395-398` | `30×30px` | `38×38px` | Pass |
| Sidebar `.railBtn` / `.logoLink` | `Sidebar.module.css:76, 108` | `36×36px` / `34×34px` | `36×36px` / `34×34px` | Pass |
| Sidebar `.addBoardBtn` (`+`) | `Sidebar.module.css:213, 362` | `26×26px` | `36×36px` | Pass |
| Board card `.quickCheck` | `BoardCanvas.module.css:202-224` | `24×24px` (when visible) | `24×24px` (completed only) | Pass (at floor; `0px` margin from card target) |
| Table `.checkBtn` | `BoardViews.module.css:168, 383` | `28×28px` | `36×36px` | Pass |
| Header `.avatarStack` / `CardDialog` member buttons | `App.module.css:102`, `Badges.module.css:5, 16` | `28px` | `28px` | Pass |
| `CardDialog` `.labels .mini` (`+` add label) | `Card.module.css:313, 879` | `26px` height | `26px` (specificity bug) | Pass (see mobile doc) |
| `CardDialog` `.palette button` / `.calendar button` | `Card.module.css:730, 768, 879` | `28px` / `30px` height | `36px` | Pass |
| `CardDialog` checklist `<input type="checkbox">` | `Card.module.css:89-91, 933-936`, `Sections.tsx:153` | **`16×16px`** (unwrapped) | `24×24px` | **Borderline** (passes only via 24 px spacing exception; small hit target) |
| `/agents` `← Overview` nav link | `Agents.tsx:96`, `Agents.module.css:16-22` | **`~20px` height** | `~20px` height | **Below 24 px** (standalone nav control) |

---

## 4. Motion & `prefers-reduced-motion`

### 4.1 Global Reduced-Motion Rule

`apps/web/src/styles/global.css:401-415`:
```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 1ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 1ms !important;
  }
  .spinner { animation: none; }
}
```

### 4.2 Animations & Transitions Inventory

| Category | Location | Effect & Duration | Respected by `prefers-reduced-motion`? |
| --- | --- | --- | --- |
| **Looping spinner** | `global.css:365-373` (`.spinner` on `LoaderCircle`) | `@keyframes spin` (`1s linear infinite`) during active loads/saves | **Yes** — explicitly disabled (`animation: none`) |
| **Panel/dialog/toast entry** | `global.css:208, 352, 375-384`, `SmokedMenu.module.css:21`, `Card.module.css:31` | `@keyframes panelFadeIn` (`220ms`, opacity + `translate3d(0,-8px,0)` + `scale(0.985)`) | **Yes** — collapsed to `1ms`, `1` iteration |
| **Gliding highlight pills** | `Sidebar.module.css:269-272`, `SmokedMenu.module.css:49-52`, `useGlidingHighlight.ts` | `transform`/`height` `240ms`, `opacity` `150–160ms` | **Yes** — transitions collapse to `1ms` |
| **Submenu expansion & chevron** | `SmokedMenu.module.css:98, 128, 144` | `grid-template-rows` `260ms`, `rotate(90deg)` `260ms`, `opacity` `200ms` | **Yes** — transitions collapse to `1ms` |
| **Glass & Focus mode transitions** | `Sidebar.module.css:15, 25, 34, 53, 97, 333`, `App.module.css:27, 94`, `SmokedMenu.module.css:22`, `Card.module.css:32` | `backdrop-filter`, `background`, `opacity` `280ms` | **Yes** — transitions collapse to `1ms` |
| **Switch thumb & interactive hover/reveal** | `Preferences.module.css:67, 81`, `global.css:50, 93, 241`, `BoardCanvas.module.css:35, 76, 149, 213, 245`, `App.module.css:284`, `BoardViews.module.css:133`, `WorkspaceDialogs.module.css:82` | Switch slide `220ms`, `.quickCheck` width/opacity `180ms`, `.skip-link` slide `150ms`, button/card color/border `150–180ms` | **Yes** — transitions collapse to `1ms` |
| **Hover/drag static transforms** | `Sidebar.module.css:84` (`.logoLink:hover` `scale(1.04)`), `BoardCanvas.module.css:309` (`.overlay` `scale(1.025) rotate(1deg)`) | Non-animated static scale/rotate (`180ms` transition) | **Partial** — transition collapses to `1ms`, but static scale/tilt still snaps (note: `DESIGN.md:133` claims slide/scale offsets are removed) |
| **Mobile drag edge-scroll (`rAF`)** | `apps/web/src/board/useEdgeScroll.ts:29-42` | JS `requestAnimationFrame` smoothstep (`>= 180ms`) animating `board.scrollLeft` | **No** — does not check `prefers-reduced-motion: reduce` |
| **Drag `autoScroll`** | `BoardCanvas.tsx:176` (`@dnd-kit/core`) | JS `rAF` container scroll while holding drag near viewport edge; `DragOverlay` sets `dropAnimation={null}` | **Partial** — drop bounce disabled (`dropAnimation={null}`), but `@dnd-kit` autoScroll is JS-driven |
| **Programmatic scroll** | `BoardCanvas.tsx:74`, `CardDialog.tsx:357, 466` | `scrollIntoView({ block, inline })` (default instant, no `behavior: 'smooth'`) | **Yes** — instant scroll |

### 4.3 Auto-Playing or Looping Motion

- **Only looping animation**: `.spinner` (`LoaderCircle`) while requests are pending; stopped under `prefers-reduced-motion: reduce`.
- **Periodic JS timers (no motion)**: `Agents.tsx:69-72` runs a 1 s `setInterval` updating elapsed/countdown text (not inside an `aria-live` region, so it does not spam screen readers) plus a 30 s query poll; `model.ts:74-84` schedules a single midnight `setTimeout` for local date rollover.
- **None present**: No auto-playing video/GIFs, no pulsing live dots, no animated shimmer skeletons, no auto-advancing carousels.

---

## 5. Ranked Cheapest-First Gaps

### 5.1 Green Mechanical Fixes (Cheapest First — Reusing Existing Patterns)

No visual redesign or product trade-offs required:

1. **Fix invisible focus ring on active sidebar link (`apps/web/src/components/Sidebar.module.css:297-311`)**: Override `.navRowActive:focus-visible` to render a dark inner outline (`var(--pill-active-fg)`) instead of light `--focus-ring` at `outline-offset: -2px` on `#f5f5f7` (`1.00:1`).
2. **Fix starred icon contrast on active sidebar row (`apps/web/src/components/Sidebar.module.css:314-319`)**: Give `.navRowActive .starIcon` a dark ink/amber color meeting `>= 3:1` against `#f5f5f7` (currently `1.47:1`).
3. **Remove `outline: none` on `SmokedMenu` `.panel:focus-visible` (`apps/web/src/components/SmokedMenu.module.css:20`)**: Allow `:focus-visible` ring if the panel itself receives fallback focus.
4. **Respect `prefers-reduced-motion: reduce` in mobile edge-scroll (`apps/web/src/board/useEdgeScroll.ts:29-42`)**: Check `window.matchMedia('(prefers-reduced-motion: reduce)').matches` in `slide()` and set `board.scrollLeft = left + distance` immediately instead of running the `rAF` easing loop.
5. **Add `<nav>` landmark in `Sidebar.tsx` & fix `Recovery.tsx` heading/landmark (`apps/web/src/components/Sidebar.tsx:194-276`, `apps/web/src/Recovery.tsx:24-25`)**: Wrap sidebar links in `<nav aria-label="Workspace">`; in `Recovery.tsx`, use `<h1>` instead of `<h2>` and move `role="alert"` onto an inner wrapper so `<main>` keeps its landmark role.
6. **Prevent mobile drawer skip-link / duplicate scrim tab stop (`apps/web/src/App.tsx:249-260`)**: Hide `.skip-link` from focus while `drawer` is open (`aria-hidden` / `tabIndex={-1}`) and make `.scrim` non-tabbable (`tabIndex={-1}` or pointer-only backdrop) since `Sidebar` already provides the focused `"Close navigation"` button.
7. **Eliminate colour-only overdue status & unlabeled icon counts (`apps/web/src/board/BoardViews.tsx:114-121, 222-235`, `apps/web/src/card/Badges.tsx:83-127`, `apps/web/src/App.tsx:328`)**: Add `.sr-only` text (`"Overdue"`, `"Complete"`, `"N comments"`, `"N attachments"`, `"done of total checklist items"`, `"+N more members"`) and a non-color visual overdue marker on Board `CardBadges` and Table `dateCell` (matching `CardDialog`'s existing `"Overdue"` pill).
8. **Fill remaining ARIA attribute gaps reusing existing patterns (`CardDialog.tsx`, `Sections.tsx`, `SmokedMenu.tsx`, `Search.tsx`)**:
   - Add `aria-expanded` to `Properties` & `Files` popup triggers (`CardDialog.tsx:193-245`, `Sections.tsx:464`).
   - Add `aria-pressed={preview}` on Description `Preview` toggle (`Sections.tsx:55`).
   - Include card title in `CardDialog` `<dialog aria-label>` (`CardDialog.tsx:387`), contextual labels on `CommentItem` `Edit`/`Delete` (`Sections.tsx:601-618`), and `"(opens in new tab)"` on Markdown links (`Sections.tsx:90`, matching `Agents.tsx:163`).
   - Wire `aria-controls` on `SmokedMenuRow` expandable submenus (`SmokedMenu.tsx:229-274`).
   - Announce non-zero search match counts in a polite status region (`Search.tsx:60-76`).
9. **Fix focus loss on card load, menu-to-modal handoffs, inline forms, and item deletion/archiving (`CardDialog.tsx`, `Controls.tsx`, `BoardCanvas.tsx`, `Sections.tsx`, `Share.tsx`, `ArchiveDrawer.tsx`)**:
   - Preserve focus across `CardDialog`'s loading-to-loaded branch swap (`CardDialog.tsx:568-646`).
   - Capture the triggering menu button (not the unmounting `SmokedMenuRow`) when `Actions`/`ListMenu` opens `Editor`/`ArchiveDrawer`.
   - Restore focus after `Composer` card submit (`BoardCanvas.tsx:236`), `ChecklistBlock` item submit (`Sections.tsx:341`), `CommentItem` edit save/cancel (`Sections.tsx:569, 595`), `Comments` cancel (`Sections.tsx:681`), and `Hide comments` (`Sections.tsx:644`).
   - Add fallback focus targets (adjacent card / list header / `#main-content` / modal container) whenever `previous.isConnected` is `false` after card archive/delete, list archive, Search→Card close, or row removal in `ArchiveDrawer`/`Share`.
10. **Pause auto-dismissing toasts on hover/focus & use persistent live-region container (`apps/web/src/components/Controls.tsx`, `App.tsx:221`, `CardDialog.tsx:359`)**: Prevent premature 3 s / 5 s dismissal while a user reads or focuses `Dismiss`, and ensure first-mount announcements fire reliably across screen readers.
11. **Raise desktop checklist checkbox hit area & `/agents` `← Overview` height to `>= 24px` (`apps/web/src/card/Sections.tsx:153-161`, `apps/web/src/card/Card.module.css:89-91`, `apps/web/src/Agents.module.css:16-22`)**: Increase clickable area of desktop `16×16px` checklist checkboxes and give `← Overview` `min-height: 24px` (or `32px`).

### 5.2 Jakub's Decisions (Design, Architecture & Trade-Offs)

Ordered from highest accessibility impact to narrower visual/UX choices:

1. **Refactor Board `Task` nested controls & list `<h2>` headings (`apps/web/src/board/BoardCanvas.tsx`, `BoardCanvas.module.css`)**:
   - **Critical WCAG 4.1.2**: Replace `<div role="button">` containing `<button className={s.quickCheck}>` with a non-interactive card container (`<article>`/`<div>`) holding a primary open `<button>` + sibling quick-complete `<button>` + accessible metadata (`aria-describedby`), make `[data-comments-shortcut]` a real `<button>` if kept, and separate list `<h2>` from the drag-handle `<button>` while preserving full-card `@dnd-kit` drag and card layout.
2. **Non-pointer alternatives for within-list card reorder & list left/right reorder (`apps/web/src/board/BoardCanvas.tsx`, `CardDialog.tsx`)**:
   - **WCAG 2.5.7**: Decide the UI shape for single-pointer reordering (e.g., `"Move left"`/`"Move right"` in `ListMenu`; position selector or `"Move up"`/`"Move down"` in `CardDialog` / card menu) and whether to surface `Alt + Arrow` hints or change bindings that overlap browser history navigation (overlaps [docs/mobile-touch-inventory.md](mobile-touch-inventory.md) §4.2 #2 and [docs/keyboard-shortcuts.md](keyboard-shortcuts.md)).
3. **Border contrast (`1.24–1.59:1`), Clear glass / Focus mode legibility & OS contrast/transparency media queries (`apps/web/src/styles/tokens.css`, `Sidebar.module.css`, `SmokedMenu.module.css`)**:
   - Subtle `rgba(255,255,255,0.08–0.15)` borders on `#161619` are part of the dark glass visual aesthetic (`DESIGN.md`) but fall below WCAG 1.4.11 (`3:1`) for input/control boundaries; translucent Clear glass (`data-glass="clear"`) and Focus mode need real-browser contrast measurement. Decide whether to raise default borders slightly or add `@media (prefers-contrast: more)` and `@media (prefers-reduced-transparency: reduce)` opaque/high-contrast overrides in `tokens.css`.
4. **Visible persistent form labels & inline `aria-invalid` validation (`Editor.tsx`, `Share.tsx`, `Search.tsx`, `FilterMenu.tsx`, `Sections.tsx`)**:
   - Decide whether to keep placeholder-only modal/inline inputs or adopt visible `<label>`s (matching `Picker` and `Dates`) and inline field-level error associations.
5. **Sidebar duplicate navigation controls (`apps/web/src/components/Sidebar.tsx`, `Sidebar.module.css`)**:
   - Decide whether to deduplicate the 5 controls repeated between the 54 px icon rail and wide sidebar (and whether to drop the icon rail in the mobile drawer; overlaps [docs/mobile-touch-inventory.md](mobile-touch-inventory.md) §4.2 #7).
6. **Replace native `window.confirm()` on `/agents` with Tact `<Modal>` (`apps/web/src/Agents.tsx`)**:
   - Aligns focus trapping, restoration, and styling with every other confirmation in Tact (overlaps [docs/frontend-states.md](frontend-states.md) §5.2 #10).
7. **Calendar screen-reader semantics & Markdown heading remapping (`BoardViews.tsx`, `Sections.tsx`)**:
   - Decide whether `BoardCalendarView` should gain full `role="grid"` / full-date cell semantics or a mobile/SR-friendly agenda list (overlaps [docs/mobile-touch-inventory.md](mobile-touch-inventory.md) §4.2 #4), and whether `react-markdown` in card `Description` should shift `#`–`###` down to `<h4>`–`<h6>` so user Markdown never breaks the dialog heading outline.
8. **Mobile `44×44px` HIG targets & hover-only `.quickCheck` on touch**:
   - Tracked in [docs/mobile-touch-inventory.md](mobile-touch-inventory.md) §4.2 #5 and [docs/accessibility-audit.md](accessibility-audit.md) #3–#4.
