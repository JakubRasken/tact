# Tact

A personal Kanban board built with React, Vite, Hono, Cloudflare D1 and R2.
One Worker serves the frontend and the API.

## Structure

- `apps/web` — Vite + React SPA (built to `apps/web/dist`), dev server on `5173` proxying `/api` to `127.0.0.1:8787`.
- `apps/api` — Worker entry (`src/index.ts`) serving the authenticated REST API under `/api`. D1 migrations live in `apps/api/migrations`.
- `packages/shared` — Zod schemas, TypeScript types and fractional ordering helpers.
- `wrangler.jsonc` — local/dev Worker config (Static Assets SPA, `run_worker_first` for `/api`, `APP_ENV=development`).

## Prerequisites

- Node.js >= 22.19.0 (required by Wrangler 4) and npm.
- `npx wrangler login` for remote D1/R2 access and deploys.

## Local setup

```bash
npm ci --include=dev
cp .dev.vars.example .dev.vars   # set DEV_USER_EMAIL to any valid email
npm run db:migrate:local         # apply migrations to local D1
npm run dev                      # api on :8787, web on :5173
```

Open http://localhost:5173. `npm run dev` builds the SPA first (`predev`) so the
Worker's static assets exist, then runs `wrangler dev` (port `8787`) and Vite (port
`5173`) together. Wrangler emulates D1 and R2 locally under `.wrangler/state`.
You can test uploads without creating a Cloudflare bucket or signing in.

Locally `APP_ENV=development` comes from `wrangler.jsonc` vars, and the Worker falls
back to `DEV_USER_EMAIL` from `.dev.vars` for the current user. In every other
environment it requires a valid Cloudflare Access JWT. Never put real credentials in
tracked files.

## Using Tact

Select **Create board**, add a list, then use **+** in its header to add cards.
Click a card to edit its title and Markdown description, apply board labels,
choose a due date, assign a board member, add checklist items or leave comments.
Mark a card complete to clear its overdue warning.

Use the paperclip or drop a file on the card details to attach up to 10 MiB
per file. Select the filename to download it. Archiving a card hides it and
preserves its files. Permanently deleting the card also deletes its files
from R2. If R2 is unavailable, the next upload or deletion retries cleanup.

Drag list headers or cards to reorder them. On touchscreens, press and hold
before dragging. With a card or list header focused, use **Alt + arrow keys**.
The server verifies the destination and stores a decimal position between the
neighbors. A rejected move rolls back and shows an error.

On phones, drag toward either edge to reveal the next list. Move back toward
the center before dragging to another edge. Tap the comments icon to jump
to the discussion.

### Sharing and search

Open **Share** on a board you own and add a person's sign-in email. They
also need permission to sign in through Cloudflare Access. Tact sends no email.
Members can work on lists and cards, view board members and leave. Owners can
also rename or archive the board and manage membership. Use the role menu to
promote another owner before leaving. Removing someone clears their assignments
on that board and preserves their comments.

**Search** finds card titles across your active boards. Select a result to
open the card. Search treats `%` and `_` literally and skips archived items.

To try a second identity locally, run `npm run build` and start this command
in a second terminal alongside `npm run dev`. Add the same test email in
**Share** and open http://localhost:8794 to test member access.

```bash
npx wrangler dev --local --port 8794 --inspector-port 9294 --var DEV_USER_EMAIL:member@example.invalid
```

## Checks

```bash
npm run typecheck        # typecheck every workspace
npm run build            # build the SPA to apps/web/dist
npm run deploy:dry-run   # build + bundle check with the dev config (no deploy)
npm audit --omit=dev     # audit production dependencies
```

## Deploy (production)

1. Create the backing resources (once), then note their names/IDs:

   ```bash
   npx wrangler d1 create tact-db
   npx wrangler r2 bucket create tact-attachments
   ```

   Keep the R2 bucket private and bind it as `ATTACHMENTS` in the production
   config. Downloads go through the Worker so it can check board membership.

2. In Cloudflare Access, create an application for the Worker's custom domain and add
   an **allowlist policy for the people who may sign in**. Do this before deploying so
   the site is never reachable without Access in front of it.

3. Create the gitignored production config from the example:

   ```bash
   cp wrangler.local.jsonc.example wrangler.local.jsonc
   ```

   Fill in `routes[].pattern`, the production D1 `database_id`/`database_name`
   (`tact-db`), and the non-secret Access vars: `APP_ENV=production`,
   `ACCESS_TEAM_DOMAIN` (bare host, e.g. `team.cloudflareaccess.com`), and `ACCESS_AUD`.

4. Migrate and deploy (both use `wrangler.local.jsonc`):

   ```bash
   npm run db:migrate:remote
   npm run deploy
   ```

`npm run deploy` always uses `wrangler.local.jsonc`. The base `wrangler.jsonc` is for
local development only — never deploy it.
