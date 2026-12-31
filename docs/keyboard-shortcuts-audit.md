# Keyboard Shortcuts & Help Copy Audit

This audit inventories every keyboard shortcut implemented in Tact's web SPA, maps every in-app UI hint, ARIA shortcut attribute, and documentation reference, and flags every mismatch in both directions. It was produced strictly by reading source code and documentation — **no shell commands, tests, typecheck, or build were executed** in this file-edit-only pass.

For the user-facing shortcut reference updated with the safe copy/docs fixes from this audit, see [docs/keyboard-shortcuts.md](keyboard-shortcuts.md).

---

## 1. Scope & Inspected Files

- **Web SPA source (`apps/web/src/`):** `main.tsx`, `App.tsx`, `Login.tsx`, `Agents.tsx`, `Recovery.tsx`, `components/Sidebar.tsx`, `components/Controls.tsx`, `components/SmokedMenu.tsx`, `components/Search.tsx`, `components/Editor.tsx`, `components/Share.tsx`, `components/ArchiveDrawer.tsx`, `components/Preferences.tsx`, `board/BoardCanvas.tsx`, `board/BoardViews.tsx`, `board/FilterMenu.tsx`, `board/move.ts`, `board/drag.ts`, `card/CardDialog.tsx`, `card/Sections.tsx`, `card/Picker.tsx`, `card/Dates.tsx`, `card/Badges.tsx`, `card/model.ts`.
- **Documentation & tests:** `README.md`, `docs/keyboard-shortcuts.md`, `docs/testing.md`, `tests/shortcuts.test.ts`, `tests/accessibility.test.ts`, `tests/mobile-card.test.ts`, `tests/recovery.test.ts`, `tests/drag.test.ts`.
- **No in-app shortcuts help modal exists:** There is no `?` shortcut, help overlay, or dedicated in-app shortcuts sheet anywhere in `apps/web/src/`.

---

## 2. Complete Implemented Shortcut Inventory

Line numbers reflect the codebase after applying the safe copy fixes noted in Section 5 (handler line numbers are unaffected except where noted).

### 2.1 Global (`Workspace` shell)

Mounted on `/`, `/boards/:boardId`, and `/boards/:boardId/cards/:cardId`. **Not mounted** on `/agents` (`apps/web/src/App.tsx:725-734`) or on the unauthenticated `<Login />` screen (`apps/web/src/App.tsx:720`).

| # | Keys | Scope & Condition | Handler (`file:line`) | Exact Check & Guards | macOS vs. Windows/Linux Modifiers |
| --- | --- | --- | --- | --- | --- |
| 1 | `Cmd + K` / `Ctrl + K` | **Global** (anywhere inside `Workspace`, including focused inputs, textareas, popovers, and open modals) | `apps/web/src/components/Sidebar.tsx:63-72` → `onOpenSearch` in `apps/web/src/App.tsx` | `window` bubble `keydown`: `(e.metaKey \|\| e.ctrlKey) && e.key.toLowerCase() === 'k'` (`Sidebar.tsx:65`) → `e.preventDefault(); onOpenSearch()`. Does **not** exclude `shiftKey`, `altKey`, `repeat`, or `isComposing`. Does not close the mobile drawer or toggle Search closed if already open; replaces other `dialog` states (`share`, `archive`, `archivedBoards`), and stacks over `CardDialog`/`Editor`. | Checks `metaKey \|\| ctrlKey`: on macOS both **Cmd (`⌘`) + K** and **Ctrl + K** work; on Windows/Linux **Ctrl + K** (and **Win/Meta + K** if not intercepted by OS) works. Extra modifiers (`Shift`, `Alt`) also match when `key.toLowerCase() === 'k'`. |
| 2 | `Escape` | **Global** (when mobile navigation drawer is open, `<= 760px` viewport) | `apps/web/src/App.tsx:204-217` | `window` bubble `keydown` (registered only while `drawer === true`): `if (e.key === 'Escape') setDrawer(false)` (`App.tsx:207`). No `preventDefault()`, no `stopPropagation()`, no modifier or `isComposing` check. | Identical on macOS and Windows/Linux (no modifier check). |

### 2.2 Board Scope (`App.tsx` & `BoardCanvas.tsx`)

Note: `BoardCanvas.tsx:114-119` registers only `@dnd-kit/core` `MouseSensor` and `TouchSensor` (no `KeyboardSensor`). All keyboard movement is handled by custom `keyMove`.

| # | Keys | Scope & Condition | Handler (`file:line`) | Exact Check & Guards | macOS vs. Windows/Linux Modifiers |
| --- | --- | --- | --- | --- | --- |
| 3 | `ArrowLeft` / `ArrowRight` / `Home` / `End` | **Board** (all three views — Board, Table, Calendar — when a view switcher tab button has focus) | `apps/web/src/App.tsx:460-486` | `onKeyDown` on `<div role="tablist" aria-label="Board view">`: checks `['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)` → `e.preventDefault()`, cycles `['board', 'table', 'calendar']` with wrap-around or jumps to first/last, and focuses the newly active tab. No modifier guard. | Identical on macOS and Windows/Linux (no modifier check). |
| 4 | `N` | **Board** (Board view, list header drag handle focused) | `apps/web/src/board/BoardCanvas.tsx:541-553` | `onKeyDown` on `Lane` handle `<button>`: `e.key.toLowerCase() === 'n' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.repeat && !e.nativeEvent.isComposing` → `e.preventDefault(); add();` (opens inline Add card composer in that list and focuses the input). | Identical on macOS and Windows/Linux. Rejects all modifiers (`Shift+N` does **not** trigger; unshifted `n`, or CapsLock `N` with `shiftKey === false`, triggers). |
| 5 | `Alt + ArrowLeft` / `Alt + ArrowRight` | **Board** (Board view, list header drag handle focused) | `apps/web/src/board/BoardCanvas.tsx:144-171` (called from `Lane` at `BoardCanvas.tsx:552`) | `keyMove`: `!e.altKey \|\| !e.key.startsWith('Arrow')` (`BoardCanvas.tsx:150`) → returns; otherwise `e.preventDefault()`, computes `dx`/`dy`, returns early on `(item.kind === 'list' && !dx)` (so `Alt + ArrowUp/Down` still calls `preventDefault()` as a no-op). Blocked while a move mutation is in flight (`apps/web/src/board/move.ts:14-16`). Does **not** reject extra modifiers (`ctrlKey`, `metaKey`, `shiftKey`), `repeat`, or `isComposing`. | `e.altKey` maps to **Option (`⌥`) + Left/Right** on macOS and **Alt + Left/Right** on Windows/Linux. |
| 6 | `Alt + ArrowUp` / `Alt + ArrowDown` / `Alt + ArrowLeft` / `Alt + ArrowRight` | **Board** (Board view, card tile `div[role="button"]` **or its inner quick-complete button** focused) | `apps/web/src/board/BoardCanvas.tsx:144-171` (called from `Task` at `BoardCanvas.tsx:579, 647`) | Same `keyMove` handler as #5. Note: `Task` calls `onKey(e)` unconditionally after the `Enter`/`Space` branch, without checking `e.target === e.currentTarget`, so `Alt + Arrow` also fires when focus is on the inner quick-complete `<button>`. Moving left/right places the card at the same visible index (clamped to list length) in the adjacent visible list (`apps/web/src/board/drag.ts:75-78`). Blocked while a move mutation is in flight (`move.ts:14-16`). | `e.altKey` maps to **Option (`⌥`) + Arrow** on macOS and **Alt + Arrow** on Windows/Linux. Extra modifiers (`Ctrl`, `Meta`, `Shift`) are not excluded. |
| 7 | `Enter` or `Space` | **Board** (Board view, card tile itself focused — **not** its inner quick-complete button) | `apps/web/src/board/BoardCanvas.tsx:639-646` | `onKeyDown` on `Task`: `(e.key === 'Enter' \|\| e.key === ' ')` and `e.target === e.currentTarget` → `e.preventDefault(); onOpen();`. No modifier or `isComposing` guard. (Table view `BoardViews.tsx:86-94` and Calendar view `BoardViews.tsx:236-247` use native `<button>` activation.) | Identical on macOS and Windows/Linux (no modifier check). |
| 8 | `Escape` | **Board** (Board view, inline **Add card** or **Add list** composer focused) | `apps/web/src/board/BoardCanvas.tsx:741-743` | `onKeyDown` on `Composer` `<form>`: `if (e.key === 'Escape') cancel();`. Restores focus to the list's `+` button or **Add list** button. Does **not** call `preventDefault()`/`stopPropagation()`, does not check `isComposing`, and is **not** blocked while `change.isPending`. | Identical on macOS and Windows/Linux. |
| 9 | `Enter` | **Board** (Board view, inline **Add card** or **Add list** input) | `apps/web/src/board/BoardCanvas.tsx:744-757` | Native HTML `<form onSubmit>` with single `<input>`. Blocked while `!title.trim() \|\| change.isPending`. | Identical on macOS and Windows/Linux (native browser form submit). |

### 2.3 Modal Scope (`Controls.tsx`, `Search.tsx`, `Editor.tsx`, `Share.tsx`, `ArchiveDrawer.tsx`)

| # | Keys | Scope & Condition | Handler (`file:line`) | Exact Check & Guards | macOS vs. Windows/Linux Modifiers |
| --- | --- | --- | --- | --- | --- |
| 10 | `Escape` | **Modal** (any `<Modal>` rendered via `showModal()` `<dialog>`: Search cards, Create/Edit/Archive board, Rename/Archive list, Share board / Board members, Archived items, Archived boards, Card confirmation prompt, Loading archive fallback) | `apps/web/src/components/Controls.tsx:120-124` (delegates to each caller's `close` prop) | Native `<dialog onCancel>`: `e.preventDefault(); close();`. Pending-mutation guards per caller:<br>• **Search** (`Search.tsx:36`): always closes.<br>• **Editor** (`Editor.tsx:33-36`): ignored while `change.isPending`.<br>• **Share** (`Share.tsx:81-86`): ignored while `pending`; closes the **entire modal** even when a role/remove/leave `confirmation` is shown.<br>• **Archived items** (`ArchiveDrawer.tsx:58-65`): ignored while `action.isPending`; if `confirmDelete` is open, dismisses confirmation back to the list instead of closing the modal.<br>• **Archived boards** (`ArchiveDrawer.tsx:279-281`): ignored while `restore.isPending`.<br>• **Card confirmation** (`CardDialog.tsx:578-581`): always calls `setConfirming(undefined)` (does **not** check `pending`).<br>• **Loading archive fallback** (`App.tsx:648-651`): always closes. | Identical on macOS and Windows/Linux (native browser `<dialog>` `cancel` event). |
| 11 | `ArrowDown` | **Modal** (**Search cards**, search `<input>` focused, at least 1 match rendered) | `apps/web/src/components/Search.tsx:46-57` | `onKeyDown` on `<input type="search">`: `e.key === 'ArrowDown' && matches?.length && !e.nativeEvent.isComposing` → `e.preventDefault()`, focuses the first result `<a>`. No modifier check. | Identical on macOS and Windows/Linux. |
| 12 | `Enter` | **Modal** (**Search cards**, search `<input>` focused, at least 1 match rendered) | `apps/web/src/components/Search.tsx:46-57` | `onKeyDown` on `<input type="search">`: `e.key === 'Enter' && matches?.length && !e.nativeEvent.isComposing` → `e.preventDefault()`, triggers `.click()` on the first result `<a>` (which navigates and closes Search). No modifier check. | Identical on macOS and Windows/Linux. |
| 13 | `ArrowLeft` / `ArrowRight` / `Home` / `End` | **Modal** (**Archived items**, `Cards` or `Lists` tab focused) | `apps/web/src/components/ArchiveDrawer.tsx:106-127` | `onKeyDown` on `<div role="tablist" aria-label="Archived item type">`: `Home` → `'cards'`, `End` → `'lists'`, `ArrowLeft`/`ArrowRight` toggle between `'cards'` and `'lists'`, calls `e.preventDefault()` and focuses the target tab. No modifier guard. | Identical on macOS and Windows/Linux. |
| 14 | `Enter` | **Modal** (single-line form inputs: Create/Edit board title, Rename list title, Share board invite email) | `apps/web/src/components/Editor.tsx:37-62`, `apps/web/src/components/Share.tsx:121-141` | Native HTML `<form onSubmit>`. Note: `Editor.tsx:76-84` Board description is a `<textarea>` (inserts newline on `Enter`, no `Cmd/Ctrl + Enter`). | Identical on macOS and Windows/Linux (native browser form submit). |

### 2.4 Popover Menus Scope (`SmokedMenu.tsx`)

Used by Board actions (`Controls.tsx:39`), List actions (`BoardCanvas.tsx:349`), Filter menu (`FilterMenu.tsx:107`), and all 8 Card popovers (`Picker.tsx:467, 535`: Add / Card options, Labels, Members, Dates, Checklist, Cover, Attachment, Card actions).

| # | Keys | Scope & Condition | Handler (`file:line`) | Exact Check & Guards | macOS vs. Windows/Linux Modifiers |
| --- | --- | --- | --- | --- | --- |
| 15 | `Escape` | **Popover** (anywhere while any `SmokedMenu` is open) | `apps/web/src/components/SmokedMenu.tsx:100-108` | `window` **capture-phase** `keydown`: `if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCloseRef.current(); }`. Closes popover and restores focus to `anchor` (`SmokedMenu.tsx:112-117`). Runs before `<dialog>` `cancel`, so closing a card popover leaves `CardDialog` open. Not blocked by `pending` mutations; no `isComposing` check. Inside the Labels create/edit sub-form (`Picker.tsx:99-165`), closes the entire popover rather than stepping back to the label list. | Identical on macOS and Windows/Linux. |
| 16 | `Tab` / `Shift + Tab` | **Popover** (inside any open `SmokedMenu`) | `apps/web/src/components/SmokedMenu.tsx:122-141` | `handleKeyDown` on `<div role="dialog">`: queries all enabled focusable elements not inside `[aria-hidden="true"]` and wraps focus from last → first (`Tab`) or first/outside → last (`Shift + Tab`). | Checks `e.shiftKey` only; identical on macOS and Windows/Linux. |
| 17 | `ArrowDown` / `ArrowUp` / `Home` / `End` | **Popover** (inside any open `SmokedMenu`, when focus is **not** in an `<input>`, `<textarea>`, or `[data-submenu-body]`) | `apps/web/src/components/SmokedMenu.tsx:142-167` | `handleKeyDown`: ignores `INPUT`, `TEXTAREA`, and elements inside `[data-submenu-body]`; otherwise prevents default and moves focus + gliding highlight across enabled `[data-menu-row]` buttons (wrap-around on Up/Down, first/last on Home/End). No modifier guard. | Identical on macOS and Windows/Linux. |

### 2.5 Card Dialog Scope (`CardDialog.tsx`, `Sections.tsx`, `Picker.tsx`, `Dates.tsx`)

| # | Keys | Scope & Condition | Handler (`file:line`) | Exact Check & Guards | macOS vs. Windows/Linux Modifiers |
| --- | --- | --- | --- | --- | --- |
| 18 | `Escape` | **Card** (card detail `<dialog>`) | `apps/web/src/card/CardDialog.tsx:355-361, 411-416` (plus layered handlers at `CardDialog.tsx:90-94, 578-581`, `Sections.tsx:307-313`, `SmokedMenu.tsx:100-108`) | Native `<dialog onCancel>` checks `e.target === e.currentTarget`, calls `e.preventDefault(); exit();`. `exit()` dismisses `popup` if open, else closes card dialog only if `!pending`. Layer order: inline card/checklist title edit → confirmation `<Modal>` (not blocked by `pending`) → open `SmokedMenu` popover (capture-phase, not blocked by `pending`) → card dialog (blocked while `pending`). Description, comments, and add/edit checklist item editors do **not** intercept `Escape`, so `Escape` inside them reaches `CardDialog`. | Identical on macOS and Windows/Linux. |
| 19 | `Enter` | **Card** (editing card title `<textarea>`) | `apps/web/src/card/CardDialog.tsx:95-99` | `onKeyDown` on `<textarea aria-label="Title">`: `e.key === 'Enter' && !e.nativeEvent.isComposing` → `e.preventDefault(); restoreFocusRef.current = true; e.currentTarget.blur();` (triggers `onBlur={() => void save()}`). Does **not** check `shiftKey` (so `Shift + Enter` also saves instead of inserting a newline). | Identical on macOS and Windows/Linux. |
| 20 | `Escape` | **Card** (editing card title `<textarea>`) | `apps/web/src/card/CardDialog.tsx:90-94` | `onKeyDown` on `<textarea aria-label="Title">`: `if (e.key === 'Escape') { e.preventDefault(); restoreFocusRef.current = true; setDraft(undefined); }`. Discards draft and restores focus to the title button. No `isComposing` check. | Identical on macOS and Windows/Linux. |
| 21 | `Escape` | **Card** (editing named checklist group title `<input>`) | `apps/web/src/card/Sections.tsx:307-313` | `onKeyDown` on `<input aria-label="Checklist title">`: `if (e.key === 'Escape') { e.preventDefault(); restoreTitleFocusRef.current = true; setEditingTitle(undefined); }`. Discards edits and restores focus to checklist heading button. No `isComposing` check. (Blur at line 314 also discards edits.) | Identical on macOS and Windows/Linux. |
| 22 | `Enter` | **Card / Card popovers** (single-line `<form onSubmit>` fields: checklist title, edit checklist item, add checklist item, create/edit label, add checklist, copy card, and dates) | `apps/web/src/card/Sections.tsx:171-189, 281-300, 359-388`; `apps/web/src/card/Picker.tsx:101-116, 242-254, 383-399`; `apps/web/src/card/Dates.tsx:22-27` | Native HTML `<form onSubmit>`. (Dates uses `<input type="date">`, where `Enter` submission depends on browser date-input behavior.) Multi-line `<textarea>` fields — card description (`Sections.tsx:80-87`), edit comment (`Sections.tsx:523-530`), new comment (`Sections.tsx:605-613`) — insert newlines on `Enter` with no `Cmd/Ctrl + Enter` submit shortcut. | Identical on macOS and Windows/Linux (native browser form submit). |

### 2.6 Auth / Login & Agents Routes

| # | Keys | Scope & Condition | Handler (`file:line`) | Exact Check & Guards | macOS vs. Windows/Linux Modifiers |
| --- | --- | --- | --- | --- | --- |
| 23 | `Enter` | **Auth** (unauthenticated **Sign in** screen, password `<input>`) | `apps/web/src/Login.tsx:26-54` | Native HTML `<form onSubmit>` on `<input id="password" type="password">`. No custom `onKeyDown`; no global shortcuts mounted. | Identical on macOS and Windows/Linux. |
| — | *(none)* | **Agents overview** (`/agents`) | `apps/web/src/Agents.tsx:1-279` | Zero custom keyboard handlers (`Sidebar` is not mounted on `/agents`, so `Cmd/Ctrl + K` is inactive). | N/A |

---

## 3. Inventory of Every UI Shortcut Hint & Documentation Reference

### 3.1 In-App UI & Accessibility Hints (`apps/web/src/`)

Every visual badge, tooltip, `aria-keyshortcuts`, and screen-reader instruction found in `apps/web/src/`:

| Location (`file:line`) | Surface Type | Text / Attribute (Before Audit) | Status After Audit |
| --- | --- | --- | --- |
| `apps/web/src/components/Sidebar.tsx:131` | Native tooltip (`title`) on rail Search icon button | `title="Search (⌘K)"` | **Fixed** → `title="Search (⌘K / Ctrl+K)"` |
| `apps/web/src/components/Sidebar.tsx:158-171` | Expanded sidebar Search pill `<kbd>` (`:170`) + button | `<kbd>⌘K</kbd>` (no `title` on button) | **Partially fixed** → added `title="Search (⌘K / Ctrl+K)"` on button (`:166`); kept `<kbd>⌘K</kbd>` compact to avoid layout churn or JS platform sniffing |
| `apps/web/src/board/BoardCanvas.tsx:200` | `@dnd-kit/core` `accessibility.screenReaderInstructions.draggable` | `'Use Alt and arrow keys to move.'` | **Fixed** → `'Use Alt (or Option on macOS) and arrow keys to move.'` |
| `apps/web/src/board/BoardCanvas.tsx:539` | ARIA `aria-keyshortcuts` on list header drag handle | `aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight N"` | **Accurate** (matches WAI-ARIA `Alt` token and `Lane` `onKeyDown`) |
| `apps/web/src/board/BoardCanvas.tsx:627` | ARIA `aria-keyshortcuts` on card tile | `aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"` | **Accurate** (matches WAI-ARIA `Alt` token and `Task` `onKeyDown`; `Enter`/`Space` are standard for `role="button"`) |

*(Note: `data-comments-shortcut` in `apps/web/src/card/Badges.tsx:102` and `apps/web/src/board/selectors.ts:34` is a mobile touch tap-target attribute, not a keyboard shortcut.)*

### 3.2 Repository Documentation

| Location (`file:line`) | Document Section | Summary of Pre-Audit Content | Status After Audit |
| --- | --- | --- | --- |
| `README.md:64` | `## Using Tact` | `With a card or list header focused, use **Alt + arrow keys**.` | **Fixed** → `**Alt/Option + arrow keys**` (consistent with `README.md:118`) |
| `README.md:78` | `### Search and board filters` | `Use **Search** in the sidebar or press **Cmd/Ctrl + K**...` | **Accurate** |
| `README.md:116-118` | `### Keyboard shortcuts` | Summarized `docs/keyboard-shortcuts.md` without mentioning `N` quick-add | **Fixed** → added `quick-adding cards (\`N\`)` |
| `docs/keyboard-shortcuts.md:1-110` | Dedicated shortcut reference | Covered most implemented shortcuts; had several provable omissions and imprecise guard descriptions (listed in Section 4) | **Fixed** to match verified code |
| `docs/testing.md:5, 179-181` | Links & coverage-gap notes | References `docs/keyboard-shortcuts.md` and notes untested `Escape`/`Alt+Arrow`/menu/search shortcuts | Left untouched (test-coverage doc, not shortcut copy) |

---

## 4. Bidirectional Mismatch Analysis

### 4.1 Implemented in Code, Undocumented or Partially Documented

| # | Implemented Shortcut (`file:line`) | Gap Found Before Audit | Resolution |
| --- | --- | --- | --- |
| 1 | **Archived boards `Escape` pending guard** (`ArchiveDrawer.tsx:279-281`) | `docs/keyboard-shortcuts.md` Modal table explicitly enumerated `(ignored while a save/action is pending in board/list editor, share/members, or archived items)`, **omitting `archived boards`**. | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 2 | **Board view tablist `ArrowLeft`/`ArrowRight`/`Home`/`End`** (`App.tsx:460-486`) | Mentioned only in prose; omitted from the Board shortcut table, and prose stated `Active in the **Board** tab on a board`, which understated that the tablist works across Board, Table, and Calendar views. | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 3 | **Popover `Tab` / `Shift + Tab` focus wrap** (`SmokedMenu.tsx:122-141`) | Mentioned only in prose; omitted from the Popover menus shortcut table. | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 4 | **Archived items tablist `ArrowLeft`/`ArrowRight`/`Home`/`End`** (`ArchiveDrawer.tsx:106-127`) | Mentioned only in prose; omitted from the Modal dialogs shortcut table. | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 5 | **Dates popover `Enter` form submit** (`Dates.tsx:22-27`) | Omitted from the parenthetical list of single-line card forms in `docs/keyboard-shortcuts.md`. | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 6 | **Quick-add card (`N`) in `README.md` and list `+` button UI** (`BoardCanvas.tsx:539-551`) | Implemented and tested (`tests/shortcuts.test.ts`), listed in `docs/keyboard-shortcuts.md` and `aria-keyshortcuts`, but omitted from `README.md:118` and not hinted visually in the board UI. | **Fixed in `README.md:118`**. No new visual UI chrome added (keeping copy-only scope). |
| 7 | **Sign in (`Login.tsx:26-54`) native `Enter` submit & no global shortcuts** | Not mentioned in `docs/keyboard-shortcuts.md` (which only noted `/agents` lacked `Cmd/Ctrl + K`). | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 8 | **Share confirmation `Escape` closes whole modal** (`Share.tsx:81-86`) | `docs/keyboard-shortcuts.md` documented that Archived items confirmation returns to the list on `Escape`, leaving Share's opposite behavior undocumented. | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 9 | **Labels create/edit sub-form `Escape` closes entire popover** (`Picker.tsx:99-165`, `SmokedMenu.tsx:100-108`) | Undocumented in `docs/keyboard-shortcuts.md` Notes section. | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 10 | **Card `Alt + Arrow` when inner quick-complete button is focused** (`BoardCanvas.tsx:647`) | Table said `Card focused` without noting `Alt + Arrow` also bubbles from the inner complete button (unlike `Enter`/`Space`). | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 11 | **Inline composer `Escape` not gated by pending mutation** (`BoardCanvas.tsx:741-743`) | Undocumented contrast with modal pending guards. | **Fixed in `docs/keyboard-shortcuts.md`**. |
| 12 | **In-app discoverability gap (UI hints)** | Only `Cmd/Ctrl + K` (sidebar) and `Alt + Arrow` / `N` (ARIA attributes / screen-reader instructions) have in-app hints; all other shortcuts (view tabs, Search `ArrowDown`/`Enter`, Popover arrow/Home/End/Tab/Escape, Card title `Enter`/`Escape`, Checklist title `Escape`) have no visual in-app hints or help dialog. | Documented here; no new UI chrome or help dialog added (out of scope for safe copy fixes). |

### 4.2 Documented or Hinted, Not Implemented

**Result: 0 phantom/unimplemented shortcuts found.**

Every shortcut listed in `docs/keyboard-shortcuts.md`, `README.md`, `Sidebar.tsx`, and `BoardCanvas.tsx` maps to an active handler verified in Section 2 (`Cmd/Ctrl + K`, mobile drawer `Escape`, view tablist arrows/`Home`/`End`, `N`, `Alt + Arrow*`, card `Enter`/`Space`, composer `Enter`/`Escape`, Search `ArrowDown`/`Enter`/`Escape`, Popover arrows/`Home`/`End`/`Tab`/`Escape`, Modal `Escape`/`Enter`, Archived items tablist arrows/`Home`/`End`, Card dialog `Escape`, Card title `Enter`/`Escape`, Checklist title `Enter`/`Escape`, single-line form `Enter`).

### 4.3 Wrong or Misleading Key, Modifier, Scope, or Guard Copy

| # | Location (`file:line`) | Mismatch (Before Audit) | Code Evidence | Action Taken |
| --- | --- | --- | --- | --- |
| 1 | `apps/web/src/components/Sidebar.tsx:131` | Rail Search button tooltip read `Search (⌘K)` — macOS-only symbol, misleading on Windows/Linux. | `Sidebar.tsx:65` checks `(e.metaKey \|\| e.ctrlKey) && e.key.toLowerCase() === 'k'`. | **Fixed** → `title="Search (⌘K / Ctrl+K)"`. |
| 2 | `apps/web/src/components/Sidebar.tsx:158-171` | Expanded Search pill renders `<kbd>⌘K</kbd>` (`:170`) on all OSes with no tooltip showing `Ctrl+K`. | `Sidebar.tsx:65` accepts both `metaKey` and `ctrlKey`. | **Safe copy fix**: added `title="Search (⌘K / Ctrl+K)"` on the button (`:166`). Left `<kbd>⌘K</kbd>` unchanged to avoid narrow-pill wrapping or adding runtime platform-detection logic. |
| 3 | `apps/web/src/board/BoardCanvas.tsx:200` | Screen-reader instruction `'Use Alt and arrow keys to move.'` omitted macOS `Option`. | `BoardCanvas.tsx:150` checks `e.altKey` (`Option` on macOS, `Alt` on Windows/Linux). | **Fixed** → `'Use Alt (or Option on macOS) and arrow keys to move.'`. |
| 4 | `README.md:64` | Said `**Alt + arrow keys**` without `Option`, inconsistent with `README.md:118` (`Alt`/`Option` + arrow keys). | `BoardCanvas.tsx:150` (`e.altKey`). | **Fixed** → `**Alt/Option + arrow keys**`. |
| 5 | `docs/keyboard-shortcuts.md:72` *(pre-audit)* | Stated modal `Escape` is `(ignored while a save/action is pending in board/list editor, share/members, or archived items)`, wrongly omitting **archived boards**. | `ArchiveDrawer.tsx:279-281`: `if (!restore.isPending) close();`. | **Fixed** in `docs/keyboard-shortcuts.md`. |
| 6 | `docs/keyboard-shortcuts.md:81` *(pre-audit)* | Stated `Close the topmost layer: confirmation prompt → open card popover → card dialog (ignored while a mutation is pending)`, ambiguously implying popovers and confirmation prompts also ignore `Escape` while pending and omitting inline title edit as the topmost layer. | `CardDialog.tsx:90-94, 355-361, 578-581`; `Sections.tsx:307-313`; `SmokedMenu.tsx:100-108`. Only closing the card dialog itself checks `if (!pending)`. | **Fixed** in `docs/keyboard-shortcuts.md`. |
| 7 | `docs/keyboard-shortcuts.md:82` *(pre-audit)* | Card title `Enter` row did not note that `Shift + Enter` also saves instead of inserting a newline (despite being a `<textarea>`). | `CardDialog.tsx:95-99` checks `e.key === 'Enter' && !e.nativeEvent.isComposing` without checking `!e.shiftKey`. | **Fixed** in `docs/keyboard-shortcuts.md`. |
| 8 | `docs/keyboard-shortcuts.md:7` *(pre-audit)* | Stated `The sidebar button and tooltip always display ⌘K` and omitted that `Cmd/Ctrl + K` also triggers with extra modifiers (`shiftKey`, `altKey`), `repeat`, or IME composition. | `Sidebar.tsx:65, 131, 166, 170`. | **Fixed** in `docs/keyboard-shortcuts.md`. |

---

## 5. Summary of Changes & Verification Status

### Safe Copy & Documentation Fixes Applied (Zero Behavior Changes)

1. `apps/web/src/components/Sidebar.tsx` — Updated rail Search button tooltip to `Search (⌘K / Ctrl+K)` and added matching `title="Search (⌘K / Ctrl+K)"` to the expanded Search pill button.
2. `apps/web/src/board/BoardCanvas.tsx` — Updated `@dnd-kit/core` `screenReaderInstructions.draggable` to `'Use Alt (or Option on macOS) and arrow keys to move.'`.
3. `README.md` — Aligned line 57 to `**Alt/Option + arrow keys**` and added `quick-adding cards (\`N\`)` to line 127.
4. `docs/keyboard-shortcuts.md` — Corrected every provable inaccuracy/omission identified in Section 4 and linked this audit document.
5. `docs/keyboard-shortcuts-audit.md` — Added this code-verified inventory and mismatch report.

### Intentionally Unchanged

- **Zero shortcut handlers or key bindings were modified.**
- `<kbd>⌘K</kbd>` in `Sidebar.tsx:170` was kept compact (no layout changes or runtime OS sniffing added); its button now carries `title="Search (⌘K / Ctrl+K)"`.
- `aria-keyshortcuts` attributes in `BoardCanvas.tsx:539, 627` were kept using standard WAI-ARIA `Alt` key tokens.

### Verification Status

- **Tests, typecheck, and build were NOT run** in this pass (file-edit-only execution constraint; no shell commands invoked). CI/review should run `npm test && npm run typecheck && npm run build`.
