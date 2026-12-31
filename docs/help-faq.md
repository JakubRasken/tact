# Tact Help & FAQ

Plain-language answers to common questions about using Tact today.

---

## 1. How do I sign in and join a shared board?

In production, you sign in through **Cloudflare Access** with your email address (for example, via a one-time PIN).

To join someone else's board, two things must happen:

1. The site admin must allow your email address in Cloudflare Access so you can sign in.
2. A board **Owner** must open **Share board** on that board and add your sign-in email.

Tact does **not** send invite emails. Once you have been added, open Tact, sign in, and the shared board appears on **Overview** and in the sidebar. Click the star icon on any board to pin it to the top of your own list.

*Note:* The **Agents** link in the sidebar is an owner-only integration; regular board members will see an access-restricted message if they open it.

---

## 2. What is the difference between a board Owner and a Member?

Each board has two roles: **Owner** and **Member**.

- **Members** can do all day-to-day work on the board: add, edit, move, copy, sort, archive, restore, and permanently delete cards; add, rename, copy, reorder, archive, and restore lists; create, edit, and delete board labels; manage checklists and attachments (including deleting files uploaded by others); star the board for themselves; export the board as JSON; view the member list (**Members**); post comments and edit/delete their own comments; and leave an active board.
- **Owners** can do everything Members can do, plus edit the board's title and description, archive or restore the board, add or remove people, and change roles between Owner and Member.

Two rules apply to everyone:

- **Comments are author-only:** even a board Owner cannot edit or delete someone else's comment.
- **Every board needs at least one Owner:** the last remaining Owner cannot be demoted or leave until they promote someone else to Owner.

Removing someone (or leaving) revokes access immediately and clears their card assignments on that board, while keeping their past comments and uploaded attachments. Members cannot leave an archived board until an Owner restores it.

---

## 3. How do I create and organize boards, lists, and cards?

- **Boards:** From **Overview**, select **Create board** or **New board** (or **+** in the sidebar), enter a title, and optionally add a description. Inside a board, switch between **Board**, **Table**, and **Calendar** views in the top-right switcher.
- **Lists:** Select **Add list** at the right end of a board. Use a list's **⋮** menu to **Rename**, **Copy list**, **Sort by** (due date, title A–Z, newest, or oldest), **Move all cards** to another list on the same board, **Archive all cards**, or **Archive list**.
- **Cards:** Select **+** in a list header to add a card. Click a card to edit its title and **Markdown** description (with an **Edit / Preview** toggle; raw HTML and Markdown images are not rendered), mark it complete, set a solid-color or image **Cover**, or post plain-text comments. Use the card's **⋯** menu to **Copy card** (to any list on the same board) or **Copy link**.
- **Reordering:** Drag list headers or cards to move them. On touchscreens, press and hold first; on phones, drag a card toward the left or right screen edge to slide to the next list. You can also move an open card using the list dropdown in its top-left corner.

Moving or copying cards or lists across *different* boards is **not possible yet**. Copying a card or list skips comments, attachments, and image covers (and copying a card resets its completed state).

---

## 4. How do checklists, labels, and due dates work?

Open any card to manage these from the top toolbar (or **Add**):

- **Checklists:** Add one or more named checklists to a card, check items off, click a checklist or item title to rename it, and use **Hide checked** to focus on remaining items. Each checklist shows a completion percentage and progress bar. Reordering checklist items or giving individual items due dates/assignees is **not possible yet**.
- **Labels:** Toggle existing board labels on the card, click the pencil icon to rename, recolor (20 colors), or delete a label from the whole board, or select **Create label** (which creates the label and attaches it to the open card). Labels are per-board, and in the web UI you need at least one active card on the board to manage them.
- **Dates:** Set a **Start date**, a **Due date**, or both (day-only, using your browser's local calendar). Unfinished cards past their due date show an **Overdue** badge; marking the card complete clears it. **Calendar** view plots cards by their due date (cards with no due date—including start-date-only cards—are counted as unscheduled). Specific due times and reminders are **not possible yet**.

---

## 5. How do I find or filter cards?

Tact has two ways to narrow down cards:

- **Global Search:** Click **Search** in the sidebar or press **Cmd/Ctrl + K**. It searches across all active boards and active lists you belong to, skips archived cards, ignores the current board's filters, and shows 50 results at a time (**Show more** loads the next page).
- **Board Filter:** Click **Filter** in a board's header to filter the current board across Board, Table, and Calendar views. You can combine **Keyword**, **Labels** (including **No labels**), **Members** (including **Unassigned**), and one **Due date** option (**Overdue**, **Due within 7 days**, **No due date**, or **Completed**). Different groups combine with **AND**; multiple choices inside Labels or Members combine with **OR**. Switching boards resets filters, or choose **Clear filters**.

Both Search and the Keyword filter match the whole phrase inside a card's **title or description only**—they do not search comments, checklists, labels, attachments, or board/list names. Letter case is ignored (including Czech letters), but accents matter (for example, `příliš` matches `PŘÍLIŠ`, not `prilis`).

---

## 6. How do I attach files and images to a card?

Open a card and click the paperclip icon (**Attach file**), choose **Add → Attachment**, or drag and drop a file directly onto the card details area.

- **Limits:** Up to **10 MB** per file and **100 attachments** per card, uploaded one file at a time.
- **Downloads and previews:** Click a filename to download it. Verified images (**PNG, JPEG, WebP, GIF, AVIF**) display inline thumbnails and can be set as the card's **Cover** using the image button on the attachment row or the **Cover** picker.
- **Deleting:** Any board member can delete any attachment on an active card. Deletion is permanent after confirmation.

---

## 7. Is there an Undo button or Trash? How do I recover archived or deleted items?

An **Undo** button (`Cmd/Ctrl + Z`) and a **Trash** bin are **not possible yet**. Instead, use **Archive** whenever you might want something back:

- **Restore archived cards or lists:** Open the board's **⋮** menu → **Archived items**, then click **Restore** on the **Cards** or **Lists** tab. Restoring a card whose list is also archived restores both.
- **Restore archived boards:** On **Overview**, click **Archived**. Board **Owners** can click **Restore**.
- **Permanent deletion:** Cards can be permanently deleted (along with their comments, checklists, and files) from the card's **⋯** menu (**Delete**) or from **Archived items → Cards**. Attachments, comments, checklists, checklist items, and board labels are also deleted permanently after confirmation. None of these can be undone. *(If a card is inside an archived list, restore the list first before permanently deleting the card.)*

Boards and lists cannot be permanently deleted—only archived.

---

## 8. Can I export or back up a board, or import from Trello?

- **Export:** Any board member can download a full JSON backup of an active board via the board's **⋮** menu → **Export JSON**, or of an archived board via **Overview → Archived** (download icon). The JSON includes board info, members, labels, active and archived lists and cards, checklists, comments, and attachment metadata with download paths (`/api/attachments/<id>/download`). The attachment files themselves are not embedded in the JSON and must be downloaded separately if needed.
- **Import (JSON or Trello):** **Not possible yet.** There is no board importer in Tact today; boards and cards must be created in Tact directly.

---

## 9. What keyboard shortcuts are available?

Key shortcuts in the workspace:

- **`Cmd + K` / `Ctrl + K`**: Open global **Search cards** (not active on `/agents`).
- **`N`** (with a list header focused): Add a card to that list.
- **`Alt + ArrowLeft / ArrowRight`** (`Option` on macOS): Move a focused list left or right, or move a focused card to the adjacent list.
- **`Alt + ArrowUp / ArrowDown`** (`Option` on macOS): Move a focused card up or down in its list.
- **`Enter` or `Space`** (on a focused card): Open the card dialog.
- **`ArrowDown` / `Enter`** (in Search): Jump to or open the first result.
- **`Escape`**: Close the topmost menu, confirmation, modal, inline composer, or card dialog.

See [docs/keyboard-shortcuts.md](keyboard-shortcuts.md) for the complete reference and edge cases.

---

## 10. Can I install Tact as an app (PWA) or use it offline?

**Not possible yet.** Tact does not currently include a web app manifest, service worker, or offline storage, so it cannot be installed as a full offline-capable Progressive Web App.

- **Workaround:** You can use your browser's **Add to Home Screen** (mobile) or **Create shortcut / Install page as app** (desktop) feature to open Tact in its own window, as long as you have an internet connection.
- **Appearance:** Tact is dark-theme only. Under **Preferences** in the sidebar, you can toggle **Clear glass** and **Focus mode**; both are saved locally in your browser.

---

## Not yet possible

A quick summary of features Tact does not have today, with current workarounds where one exists:

- **Board templates and guided onboarding:** Boards start empty. *Workaround:* keep a reference list or card and use **Copy list** or **Copy card** on the same board.
- **Moving or copying cards or lists to another board:** Lists and cards stay within their board. *Workaround:* recreate the card on the target board.
- **Undo (`Cmd/Ctrl + Z`) and Trash recovery for deletions:** Permanent deletes cannot be reversed. *Workaround:* **Archive** cards and lists instead of deleting them.
- **Permanently deleting boards or lists:** Only cards (and card sub-items/labels) can be permanently deleted. *Workaround:* archive the board or list to hide it.
- **Importing boards (Tact JSON or Trello export):** Export is read-only backup today; no importer exists.
- **Invite emails, `@mentions`, and due-date reminders:** Tact sends no emails or push notifications. *Workaround:* share board URLs or use **Copy link** on a card to notify collaborators yourself.
- **Real-time live updates and presence:** Other people's edits do not stream in automatically. *Workaround:* refocus the tab or reload to see recent changes; Tact will warn you if a card changed before your edit is saved.
- **PWA install and offline mode:** Requires an active connection. *Workaround:* add a browser home-screen shortcut for quick access while online.
- **Reordering checklists/items, or per-item due dates and assignees:** Checklists and items stay in creation order and have only a title and checkbox. *Workaround:* split complex items into separate cards.
- **Searching inside comments, checklists, labels, or attachment filenames:** Search and Keyword filter check card titles and descriptions only. *Workaround:* include key terms in card titles or descriptions.
- **Light mode:** Dark theme only; use **Clear glass** and **Focus mode** in sidebar **Preferences** to adjust backdrop/chrome contrast.
