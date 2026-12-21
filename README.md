# Tact

Phase 1: a Cloudflare Worker API with a Vite + React SPA, backed by D1 and R2.

## Structure

- `apps/web` — Vite + React SPA (built to `apps/web/dist`), dev server on `5173` proxying `/api` to `127.0.0.1:8787`.
- `apps/api` — Worker entry (`src/index.ts`) serving `GET /api/me`; D1 migrations in `apps/api/migrations`.
- `packages/shared` — Zod schemas and types (`UserSchema`, `User`, `ApiErrorSchema`, `ApiError`).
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
`5173`) together.

Locally `APP_ENV=development` comes from `wrangler.jsonc` vars, and the Worker falls
back to `DEV_USER_EMAIL` from `.dev.vars` for the current user. In every other
environment it requires a valid Cloudflare Access JWT. Never put real credentials in
tracked files.

Useful commands:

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

   R2 is not required for production yet. You can skip the R2 bucket and remove the
   `r2_buckets` block from `wrangler.local.jsonc` until attachments are enabled.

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
