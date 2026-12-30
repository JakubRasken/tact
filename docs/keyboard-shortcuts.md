# Keyboard shortcuts

This reference lists the keyboard shortcuts implemented in Tact's web app, grouped by context. Source paths are relative to [apps/web/src](../apps/web/src/).

## Platform notes

- **Search (`Cmd/Ctrl + K`)**: The handler checks `metaKey || ctrlKey` with `key.toLowerCase() === 'k'`, so either **Cmd** (`⌘`) or **Ctrl** works on macOS, Windows, and Linux. The sidebar button and tooltip always display `⌘K`.
- **Reordering (`Alt + Arrow` keys)**: The handler checks `altKey`, which is **Option** (`⌥`) on macOS and **Alt** on Windows and Linux.

## Global (Workspace)

The window listener in `components/Sidebar.tsx` calls `App.tsx` onOpenSearch. The drawer uses a separate window listener in `App.tsx`.

Active on Overview (`/`), board routes (`/boards/:boardId`), and card routes (`/boards/:boardId/cards/:cardId`) where the workspace sidebar is mounted. Not active on `/agents`.

| Keys | Context | Action |
| --- | --- | --- |
| `Cmd + K` / `Ctrl + K` | Anywhere in Workspace (including inside inputs and open dialogs) | Open **Search cards** |
| `Escape` | Mobile navigation drawer open (`<= 760px` viewport) | Close the navigation drawer |

## Board view

In `board/BoardCanvas.tsx`, Lane handles list keys and Task handles card activation. Both delegate movement to keyMove. Composer handles Escape and native form submission. The view tablist in `App.tsx` handles Left / Right to cycle views and Home / End to select the first / last view.

Active in the **Board** tab on a board. **Table** and **Calendar** views do not define custom keyboard shortcuts.

| Keys | Context | Action |
| --- | --- | --- |
| `N` | List header handle focused, without modifiers, repeat or IME composition | Open Add card in that list and focus the title |
| `Alt + ArrowLeft` / `Alt + ArrowRight` | List header handle focused | Move the list one column left or right |
| `Alt + ArrowUp` / `Alt + ArrowDown` | Card focused | Move the card up or down one position within its list |
| `Alt + ArrowLeft` / `Alt + ArrowRight` | Card focused | Move the card to the adjacent visible list on the left or right |
| `Enter` or `Space` | Card tile focused (not its inner complete button) | Open the card details dialog |
| `Enter` | Inline **Add card** or **Add list** input | Create the card or list |
| `Escape` | Inline **Add card** or **Add list** composer | Cancel and close the composer |

- On macOS, use **Option** (`⌥`) for `Alt`.
- `Alt + ArrowUp` and `Alt + ArrowDown` do not move lists.
- Keyboard reordering is blocked while another move request is in progress.

## Search dialog

The Modal effect in `components/Controls.tsx` focuses and selects the first input. The input onKeyDown in `components/Search.tsx` targets the first matching link.

| Keys | Context | Action |
| --- | --- | --- |
| `ArrowDown` | Search input (when results are shown; ignored during IME composition) | Move focus to the first search result |
| `Enter` | Search input (when results are shown; ignored during IME composition) | Open the first search result and close search |
| `Escape` | Search dialog | Close the search dialog |

## Popover menus

In `components/SmokedMenu.tsx`, onKeyDown captures Escape and handleKeyDown handles navigation. Tab and Shift+Tab wrap at the panel boundaries.

Applies to board actions, list actions, the **Filter** menu, and card popovers (**Add**, **Labels**, **Dates**, **Checklist**, **Members**, **Cover**, **Attachment**, and **Card actions**).

| Keys | Context | Action |
| --- | --- | --- |
| `ArrowDown` | Top-level menu rows | Move focus to the next enabled row (wraps to first) |
| `ArrowUp` | Top-level menu rows | Move focus to the previous enabled row (wraps to last) |
| `Home` | Top-level menu rows | Move focus to the first enabled row |
| `End` | Top-level menu rows | Move focus to the last enabled row |
| `Escape` | Anywhere while menu is open | Close the menu and return focus to its trigger button |

- `ArrowDown`, `ArrowUp`, `Home`, and `End` are ignored when focus is inside an input, textarea, or expanded submenu body.
- `Escape` is handled in the capture phase and stops propagation, so closing a popover inside a card dialog leaves the card dialog open.

## Modal dialogs

Modal in `components/Controls.tsx` routes native dialog cancellation to close. In `components/ArchiveDrawer.tsx`, the tablist also handles Left / Right to switch tabs, Home for cards and End for lists.

Applies to **Search cards**, **Create/Edit board**, **Rename/Archive list**, **Share board / Board members**, **Archived items**, **Archived boards**, and confirmation prompts.

| Keys | Context | Action |
| --- | --- | --- |
| `Escape` | Open modal dialog | Close the modal (ignored while a save/action is pending in board/list editor, share/members, or archived items) |
| `Enter` | Single-line form input (e.g. board/list title, member email) | Submit the form |

- In **Archived items**, pressing `Escape` during the permanent-delete confirmation step returns to the archived items list instead of closing the modal.

## Card dialog

In `card/CardDialog.tsx`, native dialog onCancel calls exit and the title textarea handles Enter and Escape directly. ChecklistBlock in `card/Sections.tsx` handles checklist title cancellation and form submission.

| Keys | Context | Action |
| --- | --- | --- |
| `Escape` | Card dialog | Close the topmost layer: confirmation prompt → open card popover → card dialog (ignored while a mutation is pending) |
| `Enter` | Editing card title (ignored during IME composition) | Save the card title and exit edit mode |
| `Escape` | Editing card title | Discard unsaved title edits and exit edit mode |
| `Enter` | Editing checklist title or other single-line inline forms (add/edit checklist item, add checklist, create/edit label, copy card) | Submit the form |
| `Escape` | Editing checklist title | Discard unsaved checklist title edits and exit edit mode |

## Notes and limitations

- **Multi-line text fields** (card description, new comment, edit comment, and board description) insert newlines on `Enter` and do not have a `Cmd/Ctrl + Enter` submit shortcut.
- **Inline editors without field-level `Escape`**: Card description, comments, edit checklist item, and add checklist item do not intercept `Escape`, so pressing `Escape` inside them triggers the card dialog's close handler.
- **Agents overview (`/agents`)**: No keyboard shortcuts are implemented on this page, including `Cmd/Ctrl + K`.

**Existing conflicts.** The window search listener also runs in editors and can override browser search. Alt+Left / Right can overlap browser history navigation on focused cards and handles. The movement handler checks for Alt even with extra modifiers. Avoid extending these bindings globally.

## Remaining gaps, in priority order

These actions already have clickable controls. No extra keys are reserved.

1. **Labels and Members in card detail.** Direct access would save repeated tabbing during triage. Reuse the panel buttons in `card/CardDialog.tsx` and preserve their focus return. Leave title, comment and other editors alone.
2. **Search result navigation.** Down only works from the input. The result links in `components/Search.tsx` have no Up / Down traversal or Up back to the query. Tab and Shift+Tab work today.
3. **Archive the open card.** The Archive row in `card/Picker.tsx` asks for confirmation. A shortcut should open the same confirmation, never remove immediately.
4. **Rename or archive a list.** Both live in `board/BoardCanvas.tsx` ListMenu. Keep archive behind its existing review step and scope any future binding to the focused handle.

The focused quick-add and cancellation behavior is covered in [tests/shortcuts.test.ts](../tests/shortcuts.test.ts).
