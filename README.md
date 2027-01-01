# Tact

A personal Kanban board built with React, Vite, Hono, Cloudflare D1 and R2.
One Worker serves the frontend and the API.

## Structure

- `apps/web` — Vite + React SPA (built to `apps/web/dist`), dev server on `5173` proxying `/api` to `127.0.0.1:8787`.
- `apps/api` — Worker entry (`src/index.ts`) serving the authenticated REST API under `/api` (see [docs/api-reference.md](docs/api-reference.md) for the HTTP API reference and [docs/roles-and-permissions.md](docs/roles-and-permissions.md) for the board roles and permissions matrix). D1 migrations live in `apps/api/migrations` (see [docs/data-model.md](docs/data-model.md) for the schema and invariants reference). Session and local identity handling live in `src/session.ts` and `src/auth.ts`.
- `packages/shared` — Zod schemas, TypeScript types and fractional ordering helpers.
- `tests` — Vitest suite covering the Worker API, shared helpers, and web logic (see [docs/testing.md](docs/testing.md) for the testing guide and suite map).
- `wrangler.jsonc` — local/dev Worker config (Static Assets SPA, `run_worker_first` for `/api`, `APP_ENV=development`). Production uses gitignored `wrangler.local.jsonc` (see [docs/deployment.md](docs/deployment.md) for the deployment and D1 migration runbook).

## Prerequisites

- Node.js 22.19+ on the 22.x line, Node.js 24 LTS or Node.js 26, with npm.
- `npx wrangler login` for remote D1/R2 access and deploys.
- A Cloudflare account with D1 and R2 for production deploys.

## Local setup

1. From the repository root, install the dependencies.

   ```bash
   npm ci --include=dev
   ```

2. Create the local Worker settings.

   ```bash
   cp .dev.vars.example .dev.vars
   ```

   Set `DEV_USER_EMAIL` to any valid email (for example `you@example.invalid`).

3. Apply the migrations to local D1.

   ```bash
   npm run db:migrate:local
   ```

4. Start the API and web dev servers.

   ```bash
   npm run dev
   ```

5. Open http://localhost:5173.

`npm run dev` builds the SPA first (`predev`) so the Worker's static assets exist, then runs `wrangler dev` (port `8787`) and Vite (port `5173`) together. Wrangler emulates D1 and R2 locally under `.wrangler/state`, so you can test uploads without creating a Cloudflare bucket or signing in.

Locally `APP_ENV=development` comes from `wrangler.jsonc` vars, and the Worker falls back to `DEV_USER_EMAIL` from `.dev.vars` for the current user only when `APP_ENV=development` and the request host is loopback (`localhost`, `127.0.0.1` or `::1`). Client-supplied identity headers are ignored locally. In every other environment the Worker requires an owner session. Access headers cannot sign in. Never put real credentials or secrets in tracked files. `.dev.vars` and `wrangler.local.jsonc` are gitignored.

## Using Tact

Tact organizes work into **boards**, **lists**, and **cards**. From **Overview**, select **Create board** (or **New board**) to add a board with a title and optional description. Starred boards sort to the top of Overview and the sidebar.

On a board, switch between **Board**, **Table**, and **Calendar** views, or open the board actions menu to rename/edit the board, view **Archived items**, or **Export JSON**. Add a list, then use **+** in its header to add cards. Each list's menu lets you rename or copy the list, sort its cards (by due date, title, newest, or oldest), move all cards to another list, archive all cards, or archive the list.

Click a card to edit its title and Markdown description, apply board labels, set start and due dates, assign one or more board members, add one or more named checklists (with progress bars and a **Hide checked** toggle), set a color or image cover, or leave comments (authors can edit and delete their own comments). You can mark a card complete from the board, table, or card dialog to clear its overdue warning, and copy a card or its link from the card actions menu.

Use the paperclip or drop a file on the card details to attach up to 10 MiB per file. Select the filename to download it; verified image attachments (PNG, JPEG, WebP, GIF, AVIF) also show inline previews and can be used as card covers.

Drag list headers or cards to reorder them. On touchscreens, press and hold before dragging. With a card or list header focused, use **Alt/Option + arrow keys**. The server verifies the destination and stores a decimal position between the neighbors. A rejected move rolls back and shows an error.

On phones, drag toward either edge to reveal the next list. Move back toward the center before dragging to another edge. Tap the comments icon to jump to the discussion.

### Sign in and sign out

In production, Tact's static SPA assets (`/`, `/boards/*`, `/agents`) are served publicly by Workers Static Assets, while every `/api/*` route except `POST /api/auth/login` requires an authenticated owner session (unauthenticated requests, including `GET /api/me`, return `401`). Cloudflare Access is not used to protect Tact.

- **Sign in** — When an API request returns `401`, Tact displays the **Sign in** screen for the single configured owner (`OWNER_EMAIL`). Enter the owner password to post to `POST /api/auth/login`. A valid login sets a 12-hour `HttpOnly`, `Secure`, `SameSite=Strict` cookie (`__Host-tact`) backed by D1 (`owner_sessions`) and reloads the workspace. Failed logins are rate-limited to 5 attempts per IP and 30 attempts total per 15 minutes (`429`).
- **Session expiry** — Sessions expire after a fixed 12 hours (no sliding renewal) and are immediately invalidated if `OWNER_EMAIL` or `OWNER_PASSWORD_HASH` changes. When a session expires, the next API request returns `401` and shows the **Sign in** screen.
- **Sign out** — Select **Sign out** in the sidebar below **Preferences**. Tact calls `POST /api/auth/logout`, revokes the session in D1, expires the cookie, clears the client cache, and returns to the sign-in screen.

### Search and board filters

Use **Search** in the sidebar or press **Cmd/Ctrl + K** to find cards across all active boards where you’re an owner or member. Search covers every active list, skips archived cards, and ignores the current board’s filters. Enter up to 200 characters. Select a result to open the card or choose **Show more** for the next 50 results.

Both **Search** and the board **Keyword** filter look for the whole phrase anywhere in a card’s **title or description**. They skip comments, checklist items, labels, and board and list names. Surrounding spaces are ignored. Internal spaces and punctuation such as `%` and `_` are literal.

Czech letter case is ignored, but accents matter. For a card titled **PŘÍLIŠ žlutý** with an empty description, `příliš` and `ŽLUTÝ` match. Typing `prilis` or `zluty` won’t find it.

#### Filter the current board

Open **Filter** in the board header. Filters apply across all active lists in Board, Table, and Calendar views. In Board view, lists stay visible even when no cards match. Switching boards resets the filters. Choose **Clear filters** to reset them yourself.

A card must match **every active group (AND)**. Within Labels or Members, **any selected option (OR)** is enough. For example, selecting **Bug** and **Design** under Labels and **Unassigned** under Members shows unassigned cards with either label or both.

| Group | Which cards match |
| --- | --- |
| Keyword | Matches the text as described above, even beyond 200 characters. A blank keyword leaves other groups active. |
| Labels | Cards with any selected label. Add **No labels** to include unlabeled cards too. |
| Members | Cards assigned to at least one selected member. Add **Unassigned** to include cards with no assignees too. |
| Due date | Choose one option below. Select it again to remove it. |

Dates use your local calendar. **Overdue** means unfinished and due before today. **Due within 7 days** includes unfinished cards due today through seven days from today, inclusive (for example, June 1 through June 8). **No due date** includes cards with only a start date and completed cards without a due date. **Completed** includes all finished cards regardless of date.

### Archive

Archiving hides items without deleting their attachments:

- **Cards and lists** — Open **Archived items** from the board actions menu to restore archived cards or lists (restoring a card inside an archived list restores both) or permanently delete an archived card. You can also permanently delete a card from its actions menu, which removes its comments, checklists, and files from R2. If R2 is unavailable, the next upload or deletion retries cleanup.
- **Boards** — Owners can archive a board from its actions menu. Open **Archived** on the Overview header to view archived boards; owners can restore them.

### Sharing

Open **Share board** on a board you own and add a person's sign-in email. The single-owner login only signs in the configured owner. Membership records and permissions remain intact, but other members cannot sign in independently. Tact sends no email. Members can work on lists and cards, view board members (**Members**), and leave. Owners can also edit the board's title and description, archive or restore the board, and manage membership. Use the role menu to promote another owner before leaving. Removing someone clears their assignments on that board and preserves their comments. See [docs/roles-and-permissions.md](docs/roles-and-permissions.md) for the complete code-verified permissions matrix and UI-vs-API notes.

To try a second identity locally, run `npm run build` and start this command in a second terminal alongside `npm run dev`. Add the same test email in **Share board** and open http://localhost:8794 to test member access.

```bash
npx wrangler dev --local --port 8794 --inspector-port 9294 --var DEV_USER_EMAIL:member@example.invalid
```

### Keyboard shortcuts

See [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md) for the complete reference covering global search (`Cmd/Ctrl + K`), board reordering (`Alt`/`Option` + arrow keys), quick-adding cards (`N`), opening cards, search and menu navigation, and card dialog/modal keys.

## Agents overview

`/agents` (also linked as **Agents** in the sidebar) displays a read-mostly overview of Helicon tasks and runners proxied through `/api/agents/*`. It polls `/api/agents/overview` every 30 seconds with a manual **Refresh** button and flags the snapshot offline/stale if a fetch fails or the last update is older than 90 seconds:

- **Task board** — Tasks grouped into **Todo** (`approved`, failed/blocked, and other statuses), **Working** (`running`), **Ready-Approve** (`queued`), and **Shipped** (`done`) columns with repo, agent/profile, status, risk level, elapsed duration, optional diff counts (`+`/`−`), and `https://` PR links. The proxy strips all other fields (such as prompts, result summaries, logs, and upstream metadata) before returning data to the browser.
- **Crew** — Each registered runner's heartbeat status (flagged stale when reported stale or 10 minutes or older), current task or idle state, and quota freshness (flagged stale when missing, 10 minutes or older, or when the snapshot is offline).
- **Quota bars** — Remaining percentage per `provider / group · window` with color thresholds (green above 50%, amber 20–50%, red below 20%, muted when stale or offline) and reset times in `Europe/Prague` with live countdowns (or `awaiting update` once past due; omitted when `reset_at` is `null`).

### Configuration and access

Set two Worker environment bindings to enable `/agents` (set them in `.dev.vars` locally; in production store the token as a Worker secret with `npx wrangler secret put HELICON_TOKEN --config wrangler.local.jsonc` and never put secrets in tracked files):

- `HELICON_TOKEN` — Bearer token sent to the Helicon hub.
- `HELICON_OWNER_EMAIL` — The single authenticated email address allowed to access `/api/agents/*`.

The proxy fails closed:

- If either `HELICON_TOKEN` or `HELICON_OWNER_EMAIL` is missing or blank, `/api/agents/*` returns `503` without contacting Helicon.
- If the signed-in user's email does not match `HELICON_OWNER_EMAIL` (case-insensitive), `/api/agents/*` returns `403`.
- Only the owner can approve `queued` tasks in **Ready-Approve** (`POST /api/agents/tasks/:id/approve`), after an in-browser confirmation prompt. Approvals are disabled while a snapshot is offline or stale (>90 s), require an `application/json` content type and a validated task ID, never retry automatically on ambiguous upstream errors, and refresh the overview afterward.

## Checks and tests

```bash
npm run typecheck        # typecheck every workspace and tests/
npm test                 # Vitest suite against in-memory SQLite
npm run build            # build the SPA to apps/web/dist
npm run deploy:dry-run   # build + bundle check with the dev config (no deploy)
npm audit --omit=dev     # audit production dependencies
```

`npm test` runs Vitest with an in-memory SQLite database, so the suite does not depend on local Wrangler state, a Cloudflare account or remote resources. Tests must not use real credentials or network access.

See [docs/testing.md](docs/testing.md) for the complete test suite inventory, single-file and timezone-specific commands, in-memory shims/conventions, and ranked coverage gaps.

## Troubleshooting

- **Local requests return `401`** — Check that `.dev.vars` defines a valid `DEV_USER_EMAIL`, `APP_ENV=development` comes from `wrangler.jsonc`, and you are using a loopback host (`localhost` or `127.0.0.1`). Non-loopback hosts require a session.
- **Worker serves a missing or stale SPA** — Run `npm run build` or start with `npm run dev`, whose `predev` builds `apps/web/dist`.
- **Local database has no tables** — Run `npm run db:migrate:local`. Migrations live in `apps/api/migrations`. If local data is disposable, clear `.wrangler/state` to reset emulated D1/R2 state.
- **Ports already in use** — Default ports are `8787` (API), `5173` (Vite), and `8794`/`9294` for the second identity. Stop conflicting processes or change the ports.
- **Uploads or downloads fail** — Locally, confirm `.wrangler/state` is writable. Remotely, confirm the bucket is private, bound as `ATTACHMENTS`, and R2 is activated. Failed cleanup retries on the next upload or deletion.
- **Production `401`** — Sign in again. Check the owner bindings, migration 0008 and HTTPS cookie delivery.

## Deploy (production)

For the full verified deploy sequence, D1 migration inventory and dependency matrix, Worker binding failure modes, and rollback procedure, see [docs/deployment.md](docs/deployment.md).

1. Use an active Cloudflare zone and sign in with `npx wrangler login`. In **Storage & databases → R2 → Overview**, complete checkout. [R2 Standard pricing](https://developers.cloudflare.com/r2/pricing/) includes monthly free usage and bills for overages. Create the resources once and save the D1 database ID.

   ```bash
   npx wrangler r2 bucket create tact-attachments
   npx wrangler d1 create tact-db
   ```

   Keep the R2 bucket private and bind it as `ATTACHMENTS` in the production config. Downloads go through the Worker so it can check board membership. Note that the D1 database is bound as `DB` in both `wrangler.jsonc` (local `database_name`: `tact`) and `wrangler.local.jsonc` (production `database_name`: `tact-db`), so Wrangler migration and export commands target `DB`.

2. Create the gitignored production config from the example. Skip the copy if you already have this file.

   ```bash
   cp wrangler.local.jsonc.example wrangler.local.jsonc
   ```

   Fill in `routes[].pattern` (the custom domain), the production D1 `database_id`/`database_name` (`tact-db`), the R2 bucket name, and the production variables. Keep `APP_ENV=production` and set `OWNER_EMAIL` to the exact owner email address (`ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in the example file are unused by the current Worker and are only needed if rolling back to a pre-#109 Worker). Leave `custom_domain` enabled and both `workers_dev` and `preview_urls` disabled. Cloudflare provisions the [custom domain's DNS record and certificate](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). To enable `/agents` in production, also set `HELICON_OWNER_EMAIL` and store `HELICON_TOKEN` as a Worker secret (see [Configuration and access](#configuration-and-access)).

   In a private terminal run `python3 scripts/owner-password.py` and enter a unique password generated by a password manager twice (at least 20 characters and at most 512 UTF-8 bytes). Input is hidden. Store only the printed verifier as the encrypted Worker secret `OWNER_PASSWORD_HASH`:

   ```bash
   npx wrangler secret put OWNER_PASSWORD_HASH --config wrangler.local.jsonc
   ```

   Rotating `OWNER_PASSWORD_HASH` or changing `OWNER_EMAIL` immediately invalidates existing sessions.

3. Run the local verification gates, inspect live pending D1 migrations, apply any pending migrations (including `0008_owner_login.sql`), and deploy using `wrangler.local.jsonc`:

   ```bash
   npm test && npm run typecheck
   npx wrangler d1 migrations list DB --remote --config wrangler.local.jsonc
   npm run db:migrate:remote
   npm run deploy
   ```

   Live applied-vs-pending migration status cannot be determined from the repository; always inspect `d1 migrations list` (and take a D1 backup before applying schema/data migrations). `npm run deploy` runs `npm run build` (writing `apps/web/dist`) and deploys using `wrangler.local.jsonc`. The base `wrangler.jsonc` is for local development only — never deploy it. See [docs/deployment.md](docs/deployment.md) for rollback steps and safe migration ordering.

4. Verify in a private browser window:

   - An unauthenticated request to `/api/me` returns `401`, and opening `/` displays the **Sign in** screen.
   - Sign in with the owner password and confirm the existing boards and owner email load.
   - Select **Sign out** in the sidebar and confirm `/api/me` returns `401` again.

   **Rollback warning:** Pre-#109 Workers relied on Cloudflare Access at the edge instead of Tact's own app login. Before rolling back to a pre-#109 Worker, restore the Cloudflare Access gate on the Tact hostname (and ensure `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are configured in `wrangler.local.jsonc`) first — otherwise the API would be exposed.

## Backups

[Export D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/) outside the repository and verify the dump before relying on it. Treat the SQL file as private. Use the guarded backup CLI (`scripts/backup-d1.mjs`, which refuses dev `wrangler.jsonc` on `--remote`, refuses writing inside the repo, sets `0600` permissions, and runs an in-memory SQLite restore + integrity/FK check automatically) or see [docs/d1-backup-restore.md](docs/d1-backup-restore.md) for the full backup and scratch-recovery runbook:

```bash
backup="../tact-backups/tact-$(date +%Y%m%d-%H%M%S).sql"
npm run backup:d1 -- backup --remote --output "$backup"
```

Back up the private R2 bucket separately with your chosen object-storage backup tooling, so D1 data and attachment objects can be restored independently. `scripts/backup-d1.mjs` does not run on a schedule, does not back up R2 blobs, and does not perform remote restores. Keep both backups private and test restores periodically.

## Import a Trello board

On the boards overview, select **Import from Trello** and choose a single board JSON export (up to 8 MiB). The signed-in account owns the new board. Repeating an import for the same Trello board ID returns the existing board without syncing changes.

- **Imported:** board title, description, `starred` state, and archived (`closed`) state; lists and cards in Trello `pos` order (normalized to Tact's `1024`-step spacing, keeping closed lists and cards archived in their relative slots); labels (name + color, preserving duplicate label names; shades map to base colors, unrecognized/colorless labels use `#6b778c`); checklists and checklist items with order and completion state; start dates, due dates (UTC calendar day), and `dueComplete`; card cover colors; `http(s)` URL attachments (`isUpload: false`, appended to card descriptions as Markdown links within the 20,000-character limit); and `commentCard` actions from `actions` (saved under the importing account with the Trello author name prefixed, preserving UTC timestamps and edit timestamps, capped at 5,000 characters).
- **Omitted (explicitly reported in `summary.omitted` and `warnings`):** Trello board members and card/checklist assignees (Trello exports omit email addresses), uploaded file attachments and cover images (Trello JSON exports do not embed file bytes), non-`http(s)` or overflowing URL attachments, custom field definitions and card values, checklist item due dates, comments on deleted cards, and non-comment activity history. Exports with 1,000+ actions also include a warning about Trello's 1,000-action export cap.

The authenticated endpoint is `POST /api/imports/trello` with an `application/json` body. It returns `{ id, created: true, archived, summary, warnings }` with HTTP `201` on creation, or `{ id, created: false, archived }` with HTTP `200` on repeat. Use names up to 200 characters, label names up to 64 and descriptions up to 20,000.

## Future implementation notes

- **Automation** — Store board-scoped triggers and actions in D1 and evaluate them in the Worker on card create, move and update events. Prefer a constrained action model over arbitrary code, enforce permissions of the acting user, make side effects idempotent, and record runs for auditing.
- **Power-Ups** — Integrate external services per board through a manifest with declared capabilities. Keep third-party tokens in Worker secrets or encrypted storage, proxy requests server-side, scope access to board membership and clean up remote state when a Power-Up is removed.
- **Email** — Send notifications through a transactional email provider from an async Worker path with per-user preferences, rate limits and unsubscribe handling. Avoid leaking board content in messages. Any inbound email-to-card path needs sender verification, allowlisting and attachment size checks.
- **WebSockets** — Use Durable Objects for board-level fan-out after authenticating the session and board membership during the upgrade. Broadcast only after D1 commits, include a version for reconnect/resync, fall back to polling, and never rely on the socket for authorization.
- **Native mobile** — Reuse the REST API and `packages/shared` schemas, with an explicit token or OIDC authentication flow for installed apps. Store tokens in platform secure storage, cache boards offline with conflict handling, and keep fractional ordering semantics consistent.

## License

MIT. See `LICENSE`.
