# Keyboard shortcuts

This reference lists the keyboard shortcuts implemented in Tact's web app, grouped by context.

## Platform notes

- **Search (`Cmd/Ctrl + K`)**: The handler checks `metaKey || ctrlKey` with `key.toLowerCase() === 'k'`, so either **Cmd** (`⌘`) or **Ctrl** works on macOS, Windows, and Linux. The sidebar button and tooltip always display `⌘K`.
- **Reordering (`Alt + Arrow` keys)**: The handler checks `altKey`, which is **Option** (`⌥`) on macOS and **Alt** on Windows and Linux.

## Global (Workspace)

Active on Overview (`/`), board routes (`/boards/:boardId`), and card routes (`/boards/:boardId/cards/:cardId`) where the workspace sidebar is mounted. Not active on `/agents`.

| Keys | Context | Action |
| --- | --- | --- |
| `Cmd + K` / `Ctrl + K` | Anywhere in Workspace (including inside inputs and open dialogs) | Open **Search cards** |
| `Escape` | Mobile navigation drawer open (`<= 760px` viewport) | Close the navigation drawer |

## Board view

Active in the **Board** tab on a board. **Table** and **Calendar** views do not define custom keyboard shortcuts.

| Keys | Context | Action |
| --- | --- | --- |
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

| Keys | Context | Action |
| --- | --- | --- |
| `ArrowDown` | Search input (when results are shown; ignored during IME composition) | Move focus to the first search result |
| `Enter` | Search input (when results are shown; ignored during IME composition) | Open the first search result and close search |
| `Escape` | Search dialog | Close the search dialog |

## Popover menus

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

Applies to **Search cards**, **Create/Edit board**, **Rename/Archive list**, **Share board / Board members**, **Archived items**, **Archived boards**, and confirmation prompts.

| Keys | Context | Action |
| --- | --- | --- |
| `Escape` | Open modal dialog | Close the modal (ignored while a save/action is pending in board/list editor, share/members, or archived items) |
| `Enter` | Single-line form input (e.g. board/list title, member email) | Submit the form |

- In **Archived items**, pressing `Escape` during the permanent-delete confirmation step returns to the archived items list instead of closing the modal.

## Card dialog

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
