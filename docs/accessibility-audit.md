# Tact Accessibility Audit

- **Date:** 2026-12-28
- **Scope:** Full static audit of all frontend UI components and CSS modules under `apps/web/src` and `apps/web/index.html`, covering keyboard navigation, visible focus states, ARIA roles/labels, form labels, WCAG 2.1 AA color contrast (Default Frosted glass, Clear glass, and Focus mode), reduced motion, and mobile Safari touch target sizes (`<= 760px`, `<= 560px`, `<= 420px`).
- **Constraint note:** File-only audit (no browser runtime or shell execution). Contrast ratios were calculated directly from sRGB hex/alpha values in `tokens.css` and component CSS modules.

## Summary by Severity

| Severity | Fixed in this PR | Needs Jakub's design call | Total |
| --- | ---: | ---: | ---: |
| Critical | 3 | 1 | 4 |
| High | 4 | 4 | 8 |
| Medium | 5 | 5 | 10 |
| Low | 0 | 2 | 2 |
| **Total** | **12** | **12** | **24** |

## What Already Works Well

- **Native top-layer modals:** `Modal` (`Controls.tsx`) and `CardDialog` use native `<dialog>` with `showModal()`, providing native Escape cancellation, backdrop inertness, and focus containment.
- **Mobile drawer background inertness:** `<main inert={drawer}>` in `App.tsx` prevents background interaction when the mobile navigation drawer is open.
- **Mobile Safari input zoom prevention:** `global.css` raises `input, textarea` to `font-size: 16px` at `<= 760px`, preventing iOS Safari auto-zoom on focus.
- **Label chip contrast:** `ink()` in `apps/web/src/card/model.ts` achieves **>= 6.0:1** contrast across all 20 built-in label colors in `Picker.tsx`.
- **Semantic status colors:** `--danger` (`#ff7a7a`) on `--danger-soft` (~5.5:1) and `--danger-text` (~7.3:1), `--success` (`#74e0ae`) on `--success-soft` (~8.2:1), and `/agents` amber (`#e4ad52`, ~8.4:1) all pass WCAG AA.
- **Decorative icons:** `lucide-react` v1.94.0 automatically adds `aria-hidden="true"` to icons without accessibility props, avoiding icon noise for screen readers.

---

## Fixed in this PR

### 1. [Critical] Table view rows cannot be opened with a keyboard
- **Criterion:** WCAG 2.1.1 Keyboard (Level A)
- **Files:** `apps/web/src/board/BoardViews.tsx`, `apps/web/src/board/BoardViews.module.css`
- **Issue:** `BoardTableView` bound `onClick={() => onOpenCard(card.id)}` only to `<tr>`. Keyboard users could focus the quick-complete checkmark button, but had no focusable control to open any card in Table view. `<table>` also lacked an accessible name and `<th>` headers lacked `scope="col"`.
- **Fix:** Rendered each card title as a native `<button type="button" className={s.cardTitleBtn}>` that opens the card (keeping `<tr>` click for full-row pointer convenience), added `aria-label={`${board.title} cards`}` to `<table>`, and added `scope="col"` to every `<th>`.

### 2. [Critical] Mobile header & view-switcher buttons lose their accessible names via `display: none`
- **Criterion:** WCAG 4.1.2 Name, Role, Value (Level A)
- **Files:** `apps/web/src/App.tsx`, `apps/web/src/App.module.css`
- **Issue:** At `<= 760px`, `.viewSwitch button span { display: none; }` removed `"Board"`, `"Table"`, and `"Calendar"` from the accessibility tree. At `<= 420px` (iPhone Safari), `.actionPill span { display: none; }` removed `"Share board"`, `"Members"`, `"Archived"`, and `"New board"` from the accessibility tree, leaving nameless icon-only buttons for VoiceOver.
- **Fix:** Added explicit `aria-label` attributes to the three view-switcher tab buttons and the header `.actionPill` buttons.

### 3. [Critical] Global `input:focus, textarea:focus { outline: none }` suppresses keyboard focus rings
- **Criterion:** WCAG 2.4.7 Focus Visible (Level AA), 1.4.11 Non-text Contrast (Level AA)
- **Files:** `apps/web/src/styles/global.css`
- **Issue:** `input:focus, textarea:focus` (`(0, 1, 1)` specificity) overrode `:focus-visible` (`(0, 1, 0)`) with `outline: none`. Every text input, textarea, search box, date input, and checklist/label checkbox lost its visible keyboard focus ring, falling back to a ~1.2:1 hairline border change (or no indicator at all on checkboxes).
- **Fix:** Scoped `outline: none` strictly to `input:focus:not(:focus-visible), textarea:focus:not(:focus-visible)` and explicitly set `outline: 2px solid var(--focus-ring); outline-offset: 2px;` on `input:focus-visible, textarea:focus-visible`.

### 4. [High] `prefers-reduced-motion: reduce` caused `.spinner` to strobe at 1000 RPM
- **Criterion:** WCAG 2.3.1 Three Flashes or Below Threshold (Level A), 2.3.3 Animation from Interactions (Level AAA)
- **Files:** `apps/web/src/styles/global.css`
- **Issue:** `@media (prefers-reduced-motion: reduce)` set `animation-duration: 1ms !important` without limiting `animation-iteration-count` or disabling `.spinner` (`animation: spin 1s linear infinite`), turning loading spinners into a 1ms infinite strobe loop for users requesting reduced motion.
- **Fix:** Added `animation-iteration-count: 1 !important;` inside `@media (prefers-reduced-motion: reduce)` and explicitly set `.spinner { animation: none; }`.

### 5. [High] Muted text token and translucent labels failed WCAG AA 4.5:1 contrast
- **Criterion:** WCAG 1.4.3 Contrast (Minimum) (Level AA)
- **Files:** `apps/web/src/styles/tokens.css`, `apps/web/src/components/SmokedMenu.module.css`, `apps/web/src/components/Sidebar.module.css`, `apps/web/src/components/Preferences.module.css`, `apps/web/src/components/ArchiveDrawer.module.css`
- **Issue:**
  - `--text-muted: #6e6d74` measured **3.77:1** on `#0e0e10`, **3.65:1** on `#121215` (lane counts), **3.53:1** on `#161619` (table dashes, weekday headers, empty filter text), and **3.06:1** on `--surface-input` (placeholders).
  - `SmokedMenu` `.rowValue` (`rgba(245, 245, 247, 0.46)`) measured **~4.35:1** even on dark frosted glass (and lower in Clear glass); `.rowChevron` (`0.44`) was dim.
  - `Sidebar` `.sectionLabel` (`0.56`) and `Preferences` `.label` (`0.54`) had low contrast over the translucent forest backdrop.
  - Focus mode (`--chrome-muted-opacity: 0.68`) dimmed secondary header text to ~3.88:1.
  - `ArchiveDrawer` `.tab span` applied `opacity: 0.72` on `--text-secondary` (~3.67:1 on inactive tabs).
- **Fix:** Within the monochrome dark glassmorphic palette:
  - Raised `--text-muted` to `#8d8c94` (**5.43:1** on `#161619`, **5.62:1** on `#121215`, **4.71:1** on `#232326` inputs) and lifted `--text-secondary` slightly to `#a6a5ad` to preserve typographic hierarchy.
  - Raised `[data-focus='true']` `--chrome-muted-opacity` from `0.68` to `0.78` (>= 5.2:1 on secondary header text).
  - Raised `SmokedMenu` `.rowValue` to `rgba(245, 245, 247, 0.68)` and `.rowChevron` to `rgba(245, 245, 247, 0.66)`.
  - Raised `Sidebar` `.sectionLabel` and `Preferences` `.label` to `rgba(245, 245, 247, 0.78)` with subtle `text-shadow: 0 1px 2px rgba(0, 0, 0, 0.45)`, and raised `.railBtn` / `.addBoardBtn` to `0.82`.
  - Raised `ArchiveDrawer` `.tab span` opacity to `0.88`.

### 6. [High] Interactive targets below WCAG 2.5.8 minimum (24x24 px) and tight mobile Safari targets
- **Criterion:** WCAG 2.5.8 Target Size (Minimum) (Level AA)
- **Files:** `apps/web/src/board/BoardViews.module.css`, `apps/web/src/board/BoardCanvas.module.css`, `apps/web/src/card/Card.module.css`, `apps/web/src/styles/global.css`, `apps/web/src/App.module.css`, `apps/web/src/components/Sidebar.module.css`
- **Issue:**
  - `BoardTableView` `.checkBtn` had no dimensions (`16x16px`).
  - `CardDialog` `.commentActions button` ("Edit" / "Delete") had ~17px height.
  - `BoardCanvas` `.quickCheck` was `18x18px` when visible.
  - `CardDialog` checklist `<input type="checkbox">` was `18x18px` on mobile (`<= 560px`).
  - Mobile Safari icon/pill targets (`.icon` 34px, `.addBoardBtn` 26px, `.viewSwitch button` 28px, `.actionPill`/`.toolPill` 32px, `.calendar button` 30px, `.palette button` 28px) were cramped.
- **Fix:** Raised `.checkBtn` to `28x28px` (`36x36px` mobile), `.comment button` to `min-height: 28px` (`36px` mobile), visible `.quickCheck` to `24x24px`, and mobile `<= 560px` checkboxes to `24x24px`. Raised mobile `.icon` to `38x38px`, and mobile `.addBoardBtn`, `.viewSwitch button`, `.actionPill`, `.toolPill`, `.quick button`, `.mini`, `.calendar button`, and `.palette button` to `36px` without changing layout structure.

### 7. [High] No "Skip to main content" link for keyboard users
- **Criterion:** WCAG 2.4.1 Bypass Blocks (Level A)
- **Files:** `apps/web/src/App.tsx`, `apps/web/src/styles/global.css`
- **Issue:** Desktop keyboard users had to Tab through the icon rail, search pill, all boards, and preferences (15-30+ stops) before reaching `<main>`.
- **Fix:** Added a visually-hidden-until-focused `<a href="#main-content" className="skip-link">Skip to main content</a>` and `id="main-content" tabIndex={-1}` on `<main>`.

### 8. [Medium] Filter menu options lacked `aria-pressed` state
- **Criterion:** WCAG 4.1.2 Name, Role, Value (Level A)
- **Files:** `apps/web/src/board/FilterMenu.tsx`
- **Issue:** All label, member, and due-date filter toggle buttons conveyed selection only visually via `data-selected` and a `<Check />` icon.
- **Fix:** Added `aria-pressed` to every filter toggle button.

### 9. [Medium] Double-negated `aria-pressed` toggle labels and missing card context in Table view
- **Criterion:** WCAG 4.1.2 Name, Role, Value (Level A)
- **Files:** `apps/web/src/App.tsx`, `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/board/BoardViews.tsx`, `apps/web/src/card/Sections.tsx`
- **Issue:** Toggle buttons with `aria-pressed` also inverted their `aria-label` (e.g., `"Unstar board"` with `aria-pressed="true"`, `"Mark incomplete"` with `aria-pressed="true"`, `"Remove cover"` with `aria-pressed="true"`), causing double-negative screen reader announcements. `BoardTableView` check buttons also omitted the card title.
- **Fix:** Stabilized toggle labels (`"Star board"`, `` `Star ${item.title}` ``, `` `Mark ${card.title} complete` ``, `` `Use ${file.filename} as cover` ``) paired with `aria-pressed`, and added `aria-pressed={hideChecked}` to `ChecklistBlock`'s "Hide checked" toggle.

### 10. [Medium] `/agents` heading collision, missing progressbar semantics, and repeated button/link names
- **Criterion:** WCAG 1.3.1 Info and Relationships (Level A), 2.4.4 Link Purpose (Level A), 4.1.2 Name, Role, Value (Level A)
- **Files:** `apps/web/src/Agents.tsx`, `apps/web/src/Agents.module.css`
- **Issue:** Queue columns and task cards inside them both used `<h3>`; quota bars were plain `<div>`s without ARIA progressbar attributes; runner/column `<section>` landmarks lacked `aria-label`; `"Approve"` buttons and `"View PR ↗"` links repeated identically without task context or new-tab notice; loading/offline notices lacked `role="status"`.
- **Fix:** Changed task headings to `<h4>` (matching visual styling in `Agents.module.css`), added `role="progressbar"` with `aria-label`/`aria-valuenow`/`aria-valuemin`/`aria-valuemax`/`aria-valuetext`, named runner and column `<section>`s, added contextual `aria-label`s (`Approve ${t.title}`, `View PR for ${t.title} (opens in new tab)`), and added `role="status"` to loading/offline status messages.

### 11. [Medium] ARIA role mismatches, unlabeled spinners, raw hex swatch names, and missing `type="button"`
- **Criterion:** WCAG 4.1.2 Name, Role, Value (Level A), 1.3.1 Info and Relationships (Level A)
- **Files:** `apps/web/src/components/Controls.tsx`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/ArchiveDrawer.tsx`, `apps/web/src/components/Share.tsx`, `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/card/CardDialog.tsx`, `apps/web/src/card/Sections.tsx`, `apps/web/src/card/Picker.tsx`, `apps/web/src/card/Dates.tsx`
- **Issue:**
  - `Controls.tsx` `Actions` and `BoardCanvas.tsx` `ListMenu` set `aria-haspopup="menu"`, mismatching `SmokedMenu`'s `role="dialog"`.
  - Mobile menu trigger lacked `aria-expanded` and `aria-controls="workspace-nav"`.
  - `Sidebar.tsx` rail links lacked `aria-current="page"`, `/agents` used `<Link>` instead of `<NavLink>`, and starred `<Star>` icon lacked `role="img"`.
  - `<LoaderCircle>` spinners lacked `role="status"`, and `CardDialog`'s initial spinner had no `aria-label`.
  - `CardDialog` non-error notices ("Card copied.") used `role="alert"` instead of `role="status"`.
  - `ArchiveDrawer` tablist lacked `aria-label`; `CardDialog` picker triggers lacked `aria-haspopup="dialog"` / `aria-expanded`; decorative `sheetCoverBar` lacked `aria-hidden="true"`.
  - `Sections.tsx` `<progress>` used the same label across multiple checklists, Delete checklist button lacked checklist name, and comments `<aside>` lacked `aria-label="Comments"`.
  - `Picker.tsx` announced raw hex codes (`"Color #baf3db"`, `"Cover #355e4b"`).
  - Calendar month headings in `BoardViews.tsx` and `Dates.tsx` did not announce month changes (`aria-live="polite"`).
  - Multiple non-submit `<button>` elements omitted `type="button"`.
- **Fix:** Aligned `aria-haspopup="dialog"`, added `aria-expanded`/`aria-controls`/`aria-current="page"`/`role="status"`/`role="img"`/`aria-live="polite"`, added `tone?: 'error' | 'status'` to `Toast`, added human-readable color names in `Picker.tsx`, contextualized checklist progress and delete labels, labeled `<aside aria-label="Comments">` and archive tablist, and added `type="button"` on non-submit buttons.

### 12. [Medium] Overly verbose `aria-live="polite"` on search results list
- **Criterion:** WCAG 4.1.3 Status Messages (Level AA)
- **Files:** `apps/web/src/components/Search.tsx`
- **Issue:** Putting `aria-live="polite"` on the entire `.results` container caused screen readers to read every matching card link aloud on every debounced keystroke. Additionally, `aria-label="Card title"` did not reflect that search matches descriptions too.
- **Fix:** Scoped `role="status" aria-live="polite"` to the empty-state message and `role="status"` to the spinner, and updated input `aria-label` to `"Search cards"`.

---

## Needs Jakub's Design Call

### 1. [Critical] Nested interactive controls on Board cards (`<button>` inside `role="button"`)
- **Criterion:** WCAG 4.1.2 Name, Role, Value (Level A)
- **File:** `apps/web/src/board/BoardCanvas.tsx` (`Task` and `CardFace`)
- **Issue:** `Task` renders `<div role="button" tabIndex={0} aria-label={card.title}>` with a nested `<button className={s.quickCheck}>` inside it. VoiceOver and other screen readers flatten children of `role="button"` as presentational, breaking access to quick-complete, and `aria-label={card.title}` hides due date, overdue status, labels, and checklist counts from screen readers on the board.
- **Recommended fix:** Refactor `Task` into a non-interactive container (`<article>` or `<div>`) containing a primary card-open `<button>` (using a stretched click overlay) and a sibling quick-complete `<button>`, plus `aria-describedby` pointing to badge metadata while preserving full-card `@dnd-kit` dragging.

### 2. [High] Keyboard & single-pointer drag-and-drop alternatives (WCAG 2.5.7 & cross-list focus loss)
- **Criterion:** WCAG 2.1.1 Keyboard (Level A), 2.5.7 Dragging Movements (Level AA)
- **Files:** `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/card/CardDialog.tsx`
- **Issue:**
  - Moving a card to another list has a single-pointer dropdown in `CardDialog`, **but reordering a card within a list** and **reordering lists left/right** have no single-pointer / menu alternative (only drag or `Alt + Arrow`).
  - Moving a card across lists via `Alt + ArrowLeft/Right` unmounts `<Task>` from the source `<Lane>` and mounts a new one in the target `<Lane>`, **dropping keyboard focus to `<body>`**.
  - No `aria-live` announcement confirms keyboard card/list moves.
  - `Alt + ArrowLeft/Right` is not surfaced in the UI and overlaps with browser Back/Forward conventions on Windows/Linux.
- **Recommended fix:** Add single-pointer actions ("Move left" / "Move right" in `ListMenu`, and a "Move" position selector in `CardDialog` / card actions), restore focus to `[data-card="..."]` after cross-list keyboard moves, and announce moves via an `aria-live="polite"` region (or wire `@dnd-kit/core`'s `KeyboardSensor`).

### 3. [High] Hover-only quick-complete toggle is hidden on mobile Safari
- **Criterion:** Mobile Safari touch usability / WCAG 2.1.1
- **File:** `apps/web/src/board/BoardCanvas.module.css` (`.quickCheck`)
- **Issue:** `.quickCheck` defaults to `width: 0; opacity: 0` unless hovered, focused, or already completed. On touchscreens (`@media (hover: none)`), incomplete cards never reveal the quick-complete button.
- **Recommended fix:** Decide whether to show `.quickCheck` persistently on `@media (hover: none)` (slight card density change) or keep board-level quick-complete desktop-only and rely on opening the card on mobile.

### 4. [High] Apple HIG 44x44 px touch targets across dense mobile toolbars
- **Criterion:** WCAG 2.5.5 Target Size (Enhanced) (Level AAA) / Apple HIG
- **Files:** `apps/web/src/styles/global.css`, `apps/web/src/App.module.css`, `apps/web/src/card/Card.module.css`, `apps/web/src/board/BoardViews.module.css`
- **Issue:** This PR eliminates all `< 24px` WCAG 2.5.8 failures and lifts mobile icon/pill buttons to `36-38px`. Reaching full Apple HIG `44x44px` on the top header (`56px`), `CardDialog` top bar, list headers, calendar day grid, and swatch grid requires layout/spacing trade-offs on 375-390px iPhone viewports.
- **Recommended fix:** Decide which mobile chrome controls should step up to `44x44px` (e.g., expanding header height to `60px` or collapsing secondary header controls into the actions menu on narrow screens).

### 5. [High] Clear glass mode (`data-glass="clear"`) contrast over bright photo regions
- **Criterion:** WCAG 1.4.3 Contrast (Minimum) (Level AA)
- **Files:** `apps/web/src/styles/tokens.css`, `apps/web/src/components/Sidebar.module.css`
- **Issue:** In Clear glass mode (`--glass-sidebar-bg: rgba(16, 20, 16, 0.12)`, `blur(8px)`, `brightness(1.04)`), text sits over the bright upper sky/peaks of `/backdrop.jpg`. Raising text opacity and adding a subtle text-shadow in this PR improves readability, but contrast against the brightest background pixels still depends on viewport ratio.
- **Recommended fix:** Decide whether to deepen `--glass-scrim` in Clear glass mode slightly or add `@media (prefers-contrast: more)` / `@media (prefers-reduced-transparency: reduce)` solid-surface overrides while preserving Clear glass as an aesthetic opt-in.

### 6. [Medium] Focus management on mobile drawer, Composer cancel, modal view swaps, and `SmokedMenu` Tab trapping
- **Criterion:** WCAG 2.4.3 Focus Order (Level A)
- **Files:** `apps/web/src/App.tsx`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/components/Controls.tsx`, `apps/web/src/components/SmokedMenu.tsx`, `apps/web/src/components/Share.tsx`, `apps/web/src/components/ArchiveDrawer.tsx`
- **Issue:**
  - Opening the mobile drawer does not move focus into `<Sidebar>`, and closing it does not return focus to the "Open menu" button.
  - Canceling `Composer` (add card/list) drops focus to `<body>` instead of returning to the trigger button.
  - `Modal` only focuses an `<input>` on initial mount; opening confirmation/input-less modals focuses the top-right `X` Close button, and switching views inside `Share`/`ArchiveDrawer` does not move focus to the confirmation heading or button.
  - `SmokedMenu` portals to `document.body` without trapping `Tab` inside the dialog.
- **Recommended fix:** Add focus-return refs for mobile drawer and `Composer`, focus the heading or primary safe button when `Modal` has no `<input>` or swaps sub-views, and close or wrap `SmokedMenu` on `Tab` out.

### 7. [Medium] Duplicate navigation controls in Sidebar (icon rail + wide sidebar)
- **Criterion:** WCAG 2.4.3 Focus Order (Level A)
- **File:** `apps/web/src/components/Sidebar.tsx`
- **Issue:** Overview, Agents, Create board, Search, and Board members appear twice inside `<aside>` (once in the 54px icon rail and again in the wide sidebar, including inside the mobile drawer), creating 5 redundant tab stops and VoiceOver swipes.
- **Recommended fix:** Decide whether to hide the icon rail on mobile (`<= 760px`), remove duplicate links from one column, or keep the rail strictly for actions not repeated in the sidebar.

### 8. [Medium] Full WAI-ARIA Tabs keyboard pattern vs. toggle group
- **Criterion:** WAI-ARIA Authoring Practices (Tabs Pattern)
- **Files:** `apps/web/src/App.tsx`, `apps/web/src/components/ArchiveDrawer.tsx`
- **Issue:** The Board/Table/Calendar switcher and ArchiveDrawer Cards/Lists switcher use `role="tablist"` / `role="tab"`, but lack `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation, roving `tabIndex`, and `aria-controls` / `role="tabpanel"` wiring.
- **Recommended fix:** Either wire roving `tabIndex`, arrow keys, and `role="tabpanel"` on both, or switch the Board/Table/Calendar view switcher to a `role="group"` of `aria-pressed` buttons.

### 9. [Medium] Placeholder-only inputs and unassociated form error toasts
- **Criterion:** WCAG 3.3.1 Error Identification (Level A), 3.3.2 Labels or Instructions (Level A)
- **Files:** `apps/web/src/components/Editor.tsx`, `apps/web/src/components/Share.tsx`, `apps/web/src/components/Search.tsx`, `apps/web/src/board/FilterMenu.tsx`, `apps/web/src/card/Sections.tsx`
- **Issue:** All form fields have `aria-label` or `<label>`, but `Editor` (board/list title & description), `Share` (invite email), `Search`, `FilterMenu`, and `Comments` rely on placeholder text as the only visible label (disappears once typing starts). API validation errors render in a bottom `<Toast>` rather than linking to the input via `aria-invalid` / `aria-describedby`.
- **Recommended fix:** Decide whether to add compact persistent `<label>`s above modal fields in `Editor` and `Share` (like `Picker` and `Dates` already do) and wire `aria-invalid` on mutation error.

### 10. [Medium] Native `window.confirm()` on `/agents` task approval
- **Criterion:** Consistency / Mobile Safari focus & VoiceOver UX
- **File:** `apps/web/src/Agents.tsx`
- **Issue:** Approving a queued task calls browser-native `confirm(...)`, which blocks the main thread and breaks visual and focus-management consistency with Tact's `<Modal>`.
- **Recommended fix:** Replace `confirm(...)` with Tact's `<Modal>` component.

### 11. [Low] Board list names lack `<h2>` heading semantics & `CardBadges` rely on `title` tooltips
- **Criterion:** WCAG 1.3.1 Info and Relationships (Level A)
- **Files:** `apps/web/src/board/BoardCanvas.tsx`, `apps/web/src/card/Badges.tsx`
- **Issue:** Board lanes expose list titles inside `<button className={s.handle}>` with no `<h2>` heading (so screen reader heading navigation jumps past all lists). `CardBadges` relies on `title="Comments"` / `"Attachments"` / `"Checklist"`, which do not surface on mobile Safari and are inconsistently announced by screen readers.
- **Recommended fix:** Separate the list `<h2>` heading from the drag-handle button (invalid to nest `<h2>` inside `<button>`), and add `.sr-only` labels to numeric badges (e.g., `"3 comments"`, `"2 of 4 checklist items"`).

### 12. [Low] Support for `prefers-reduced-transparency` and `prefers-contrast: more`
- **Criterion:** User preference media queries
- **Files:** `apps/web/src/styles/tokens.css`
- **Issue:** Tact honors `prefers-reduced-motion: reduce`, but does not yet provide opaque/higher-contrast token overrides for `@media (prefers-reduced-transparency: reduce)` or `@media (prefers-contrast: more)`.
- **Recommended fix:** Add media-query token overrides in `tokens.css` that boost `--glass-*-bg` alpha and `--border-hairline` contrast when users enable Reduce Transparency or Increase Contrast in iOS/macOS settings.
