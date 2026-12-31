# Tact Deployment & D1 Migration Runbook

This runbook documents Tact's production deployment pipeline, Cloudflare Workers Static Assets packaging, D1 migration inventory and dependencies, Worker environment bindings, and rollback procedures as verified against `package.json`, `wrangler.jsonc`, `wrangler.local.jsonc.example`, `apps/api/migrations/`, `apps/api/src/`, and `apps/web/`.

For first-time Cloudflare resource provisioning (D1, R2) and SQL backup/export commands, see [README.md](../README.md#deploy-production) and [README.md#backups](../README.md#backups). For full table schemas and invariants, see [docs/data-model.md](data-model.md). For HTTP routes and error codes, see [docs/api-reference.md](api-reference.md).

---

## 1. Deployment Architecture & Web Assets

Tact deploys as a **single Cloudflare Worker** (`name: "tact"`, `main: "apps/api/src/index.ts"`, `compatibility_date: "2025-09-01"`) serving both the Hono REST API and the built React + Vite SPA:

- **Web asset build:** `npm run build` runs `vite build` in `@tact/web` (`apps/web/package.json`), emitting the SPA bundle plus everything in `apps/web/public/` (`_headers`, `tact.svg`, `backdrop.jpg`) into `apps/web/dist`. There are no frontend build-time environment variables; the SPA calls same-origin `/api/*` (`apps/web/src/lib/api.ts`).
- **Static Assets binding (`wrangler.jsonc` & `wrangler.local.jsonc.example`):**
  - `assets.directory`: `"apps/web/dist"` — uploaded with the Worker during `wrangler deploy`.
  - `assets.not_found_handling`: `"single-page-application"` — unknown non-API paths fall back to `index.html`.
  - `assets.run_worker_first`: `["/api", "/api/*"]` — `/api` and `/api/*` always invoke the Hono Worker first; all other paths are served from Workers Static Assets.
- **Security headers split:**
  - Static asset responses receive `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and `Content-Security-Policy: frame-ancestors 'none'` via `apps/web/public/_headers` (copied into `apps/web/dist/_headers`).
  - Worker `/api/*` responses receive those headers plus `Cache-Control: private, no-store` from `apps/api/src/index.ts` (with stricter CSP headers on attachment downloads/previews in `apps/api/src/routes/attachments.ts`).
- **Exposure & routing:** Both `wrangler.jsonc` and `wrangler.local.jsonc.example` set `workers_dev: false` and `preview_urls: false`. Production traffic enters exclusively through the custom domain route (`routes[].custom_domain: true`) in the gitignored `wrangler.local.jsonc`. Static SPA assets (`/`, `/boards/*`, `/agents`) are served publicly by Workers Static Assets, while every `/api/*` route except `POST /api/auth/login` requires an authenticated single-owner D1 session (`__Host-tact` cookie). Cloudflare Access does not protect Tact.

> **Never deploy `wrangler.jsonc`.** Base `wrangler.jsonc` sets `APP_ENV=development` and uses a placeholder `database_id` (`00000000-0000-0000-0000-000000000000`). Every production migration and deploy command must pass `--config wrangler.local.jsonc`.

---

## 2. Exact Production Deploy Sequence

Run from the repository root after confirming `wrangler.local.jsonc` exists and `npx wrangler whoami` is authenticated to the target Cloudflare account.

| Step | Command | Source / Purpose |
| --- | --- | --- |
| 1. Test gate | `npm test` | `package.json` (`vitest run`). Runs against in-memory Node SQLite applying all `apps/api/migrations/*.sql` in sorted order; requires no Cloudflare credentials or local Wrangler state. |
| 2. Typecheck gate | `npm run typecheck` | `package.json` (`npm run typecheck --workspaces --if-present && tsc -p tests/tsconfig.json`). Typechecks `@tact/api`, `@tact/web`, `@tact/shared`, and `tests/`. |
| 3. Build & dry-run check *(recommended)* | `npm run build && npx wrangler deploy --dry-run --config wrangler.local.jsonc` | Builds `apps/web/dist` and validates the production Worker bundle, static assets, and `wrangler.local.jsonc` bindings without uploading. *(Note: `npm run deploy:dry-run` in `package.json` validates dev `wrangler.jsonc`, not `wrangler.local.jsonc`.)* |
| 4. Check live D1 migration state | `npx wrangler d1 migrations list DB --remote --config wrangler.local.jsonc` | **Required before migrating or deploying.** Live applied-vs-pending status cannot be inferred from git; inspect pending migrations first (see [Section 4](#4-d1-migrations-reference)). |
| 5. Back up D1 *(when any migration is pending)* | See [docs/d1-backup-restore.md](d1-backup-restore.md) (`npm run backup:d1 -- backup --remote --output ../tact-backups/...`) | Captures and verifies a restorable SQL snapshot outside the repo before mutating production D1. Also note the current UTC timestamp for D1 Time Travel. |
| 6. Apply pending remote D1 migrations | `npm run db:migrate:remote` | `package.json` (`wrangler d1 migrations apply DB --remote --config wrangler.local.jsonc`). Applies pending SQL files from `apps/api/migrations/` (configured via `migrations_dir`) in filename order. |
| 7. Build SPA & deploy Worker + assets | `npm run deploy` | `package.json` (`npm run build && wrangler deploy --config wrangler.local.jsonc`). Rebuilds `apps/web/dist`, bundles `apps/api/src/index.ts`, and publishes Worker + Static Assets atomically as a new Worker version. |
| 8. Post-deploy smoke verification | Manual checks in a private browser window | Verify an unauthenticated request to `/api/me` returns `401` and `/` renders the **Sign in** screen; sign in with the owner password and confirm `/api/me` returns `OWNER_EMAIL`; load a board, open/edit a card, upload/download an attachment; click **Sign out** in the sidebar and confirm `/api/me` returns `401` again; if `/agents` is enabled, verify `/agents` loads when `OWNER_EMAIL` matches `HELICON_OWNER_EMAIL` (and returns `403` otherwise). |

---

## 3. Config vs. Documentation Discrepancies & Gaps

Findings from auditing `package.json`, `wrangler.jsonc`, `wrangler.local.jsonc.example`, `apps/api/drizzle.config.ts`, `apps/web/public/_headers`, `AGENTS.md`, `README.md`, and `docs/data-model.md`:

| Area | What exists in config / repo | What docs / scripts disagreed on or omitted |
| --- | --- | --- |
| `deploy:dry-run` config target | `package.json` defines `"deploy:dry-run": "npm run build && wrangler deploy --dry-run"` (no `--config`), so it checks dev `wrangler.jsonc`. | Does **not** validate `wrangler.local.jsonc` routes, bindings, or vars. Use `npm run build && npx wrangler deploy --dry-run --config wrangler.local.jsonc` to dry-run production config. |
| Pre-deploy gates | `AGENTS.md` requires `npm test && npm run typecheck && npm run build` before shipping, and `npm run deploy` runs `npm run build` again. | `README.md` `## Deploy (production)` previously omitted test/typecheck gates before migrating and deploying. |
| Live migration inspection | Wrangler supports `wrangler d1 migrations list DB --remote --config wrangler.local.jsonc`. | `package.json` has `db:migrate:local` and `db:migrate:remote` (both `apply`), with **no** `list` script; neither `README.md` nor `AGENTS.md` previously documented checking pending migrations before `apply`. |
| Optional `/agents` bindings | `apps/api/src/env.ts` and `apps/api/src/routes/agents.ts` read `HELICON_TOKEN` and `HELICON_OWNER_EMAIL`. | `wrangler.local.jsonc.example` omits `HELICON_OWNER_EMAIL` (and any comment noting `HELICON_TOKEN` as a Worker secret); `README.md` documented them only under `## Agents overview`, not `## Deploy (production)`. |
| D1 `database_name` vs. binding `DB` | `wrangler.jsonc` sets `database_name: "tact"`; `wrangler.local.jsonc.example` sets `"CHANGE_ME_D1_DATABASE_NAME"`; both use `binding: "DB"`. | `README.md` step 1 creates `tact-db`. Wrangler's `d1 migrations` and `d1 export` commands accept the binding name `DB` (matching `package.json`), regardless of the remote `database_name`. |
| Drizzle config vs. Wrangler migrations | `apps/api/drizzle.config.ts` and `drizzle-kit` (`apps/api/package.json`) exist in the repo, but there are no `drizzle-kit` npm scripts and no `apps/api/migrations/meta/_journal.json`. | D1 migrations (`0003`–`0008`) are hand-authored SQL files applied directly by Wrangler via `migrations_dir: "apps/api/migrations"`. Do not assume `drizzle-kit migrate` is used. |
| Owner login bindings in example config | `apps/api/src/session.ts` requires `OWNER_EMAIL` (var) and `OWNER_PASSWORD_HASH` (secret); `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `apps/api/src/env.ts` are no longer read at runtime. | `wrangler.local.jsonc.example` still lists unused `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` placeholders and omits `OWNER_EMAIL`. Set `OWNER_EMAIL` in `wrangler.local.jsonc` and store `OWNER_PASSWORD_HASH` as a Worker secret. |
| Static asset headers file | `apps/web/public/_headers` is copied by Vite into `apps/web/dist/_headers` and served by Workers Static Assets. | Previously undocumented in deploy instructions; confirms why static asset security headers deploy automatically with `apps/web/dist`. |
| Migration `0007_read_order.sql` in data-model docs | `apps/api/migrations/0007_read_order.sql` and `apps/api/src/db/schema.ts` add `id` tie-breakers to `lists_board_id_idx`, `cards_list_id_idx`, and `comments_card_idx`. | `docs/data-model.md` previously stopped at `0006_checklist_completed.sql` (updated alongside this runbook). |

---

## 4. D1 Migrations Reference

All migrations live in `apps/api/migrations/` and are tracked by Cloudflare D1's `d1_migrations` table when applied through Wrangler (`migrations_dir: "apps/api/migrations"`).

> **Live status cannot be determined from the repository.** Git only shows which `.sql` files exist on `main`, never which ones have been applied to production D1. Before deploying, always run:
>
> ```bash
> npx wrangler d1 migrations list DB --remote --config wrangler.local.jsonc
> ```

### Verify migrations locally

Use a fresh directory for each verification and reuse it for both runs.

```bash
state=$(mktemp -d)
npm run db:migrate:local -- --persist-to "$state"
npm run db:migrate:local -- --persist-to "$state"
```

The first run applies all eight files in order (`0001` through `0008`). The second reports
`No migrations to apply!` because Wrangler skips filenames recorded in the local
`d1_migrations` table. Replaying the SQL directly can fail on existing tables or columns.
This check leaves production status unknown. If any migrations are pending there,
follow the deployment sequence above. The API requires `0001` through `0005` for
board/card runtime queries and `0008` for production owner login and sessions. Both `0006` and `0007` change indexes only.

### Complete Migration Inventory

| # | File | Purpose / SQL Changes | `main` Dependency | Evidence in Code |
| --- | --- | --- | --- | --- |
| `0001` | `0001_users.sql` | Creates `users` table and `UNIQUE INDEX users_email_unique(email)`. | **Required — breaks without it** | `getOrCreateUser()` (`apps/api/src/db/users.ts`) is called by `/api/me` and every non-`/api/agents/*` route; relies on `users_email_unique` for `ON CONFLICT DO NOTHING`. |
| `0002` | `0002_board_collab.sql` | Creates `boards`, `board_members` (with partial unique index `board_members_single_owner_idx`), `lists`, `cards`, and base indexes (`boards_archived_at_idx`, `board_members_user_id_idx`, `lists_board_id_idx`, `cards_list_id_idx`). | **Required — breaks without it** | Core tables read/written by `apps/api/src/db/access.ts` and `apps/api/src/routes/{boards,lists,cards,members,search}.ts`. |
| `0003` | `0003_card_details.sql` | Adds `due_date`, `completed`, `assignee_id` to `cards`; creates `labels`, `card_labels`, `checklist_items`, `comments`, `attachments`, `pending_file_deletes` + indexes; adds triggers `queue_attachment_cleanup` and `clear_assignments`. | **Required — breaks without it** | `cards` queries unconditionally select `due_date`/`completed`/`assignee_id`; `boardCards()` (`apps/api/src/db/details.ts`) unconditionally queries `checklist_items`, `comments`, `attachments`, `labels`, `card_labels`; `apps/api/src/routes/attachments.ts` uses `attachments` and `pending_file_deletes`. |
| `0004` | `0004_sharing.sql` | Drops `board_members_single_owner_idx`; creates `board_members_role_idx(board_id, role)`; adds `BEFORE DELETE`/`BEFORE UPDATE` last-owner guard triggers (`keep_owner_on_leave`, `keep_owner_on_role_change`). | **Required — sharing & safety invariants break without it** | `apps/api/src/routes/members.ts` supports co-owners (which fails on `board_members_single_owner_idx` if `0004` is missing) and relies on the triggers' `RAISE(IGNORE)` to return `409 CONFLICT` instead of orphaning a board when the last owner leaves or demotes themselves. |
| `0005` | `0005_trello_parity.sql` | Adds `boards.description`, `board_members.starred`, `cards.start_date`, `cards.cover_color`, `cards.cover_attachment_id`, `comments.updated_at`; creates `card_members` (+ backfill from `cards.assignee_id` + `clear_card_members` trigger); creates `checklists`; adds `checklist_items.checklist_id` (+ index). | **Required — breaks immediately without it** | `GET /api/boards` (`apps/api/src/routes/boards.ts`) and `visibleBoard()` (`apps/api/src/db/access.ts`) unconditionally select `boards.description` and `board_members.starred`; `boardCards()` and `cardDetail()` (`apps/api/src/db/details.ts`) unconditionally select the new `cards`/`comments`/`checklist_items` columns and query `card_members` and `checklists`. |
| `0006` | `0006_checklist_completed.sql` | Adds covering index `checklist_completed_idx(card_id, completed)` on `checklist_items`. | **Benefits only (index-only)** | Accelerates the completed-item count subquery in `boardCards()` (`apps/api/src/db/details.ts`; `EXPLAIN QUERY PLAN` verified in `tests/api.test.ts`). Queries succeed identically without it via `checklist_order_idx` + table lookup. |
| `0007` | `0007_read_order.sql` | Drops and recreates `lists_board_id_idx(board_id, archived_at, position, id)`, `cards_list_id_idx(list_id, archived_at, position, id)`, and `comments_card_idx(card_id, created_at, id)`. | **Benefits only (index-only)** | Eliminates `TEMP B-TREE` tie-breaker sorts for deterministic paginated reads (`apps/api/src/routes/boards.ts`, `apps/api/src/db/details.ts`, `apps/api/src/lib/page.ts`; `EXPLAIN QUERY PLAN` verified in `tests/api.test.ts`). Queries return identical deterministic results without it, using extra sorting. |
| `0008` | `0008_owner_login.sql` | Creates `owner_sessions(digest, expires)` and `login_limits(bucket, attempts, expires)` tables. | **Required for production auth — breaks login & sessions without it** | `apps/api/src/session.ts` queries `owner_sessions` on every non-loopback `/api/*` request and writes/deletes rows on `POST /api/auth/login` and `POST /api/auth/logout`; `POST /api/auth/login` enforces rate limits in `login_limits`. |

---

## 5. Worker Environment & Bindings

Every runtime binding declared in `apps/api/src/env.ts` (names only — never commit real values or secrets to tracked files):

| Binding / Variable | Kind | Where Configured | Prod Required? | Local Dev Required? | What Breaks When Missing (Code Evidence) |
| --- | --- | --- | --- | --- | --- |
| `DB` | D1 database binding | `wrangler.local.jsonc` (`d1_databases[].binding`) | **Required** | **Required** (`wrangler.jsonc`) | `GET /api/me` catches the error and returns `500` `INTERNAL_ERROR` (`"Unable to load account."`, `apps/api/src/index.ts`). All other board/list/card/member/detail/attachment/search routes fail via `app.onError` with `500` `INTERNAL_ERROR` (`"Something went wrong."`). `/api/agents/*` does not use `DB`. |
| `ATTACHMENTS` | R2 bucket binding | `wrangler.local.jsonc` (`r2_buckets[].binding`) | **Required for attachments** | **Required for attachments** (`wrangler.jsonc` emulates locally) | `POST /api/cards/:id/attachments`, `GET /api/attachments/:id/download`, and `GET /api/attachments/:id/preview` explicitly check `!c.env.ATTACHMENTS` and return `503` `STORAGE_ERROR` (`"File storage is unavailable."`, `apps/api/src/routes/attachments.ts`). `DELETE /api/attachments/:id` and `DELETE /api/cards/:id` still return `204`, leaving deleted R2 keys queued in `pending_file_deletes` until `ATTACHMENTS` is bound and a later upload/delete drains cleanup. Core board/card features continue working. |
| `APP_ENV` | Plain Worker var | `wrangler.local.jsonc` (`vars`) / `wrangler.jsonc` (`vars`) | **Recommended** (`"production"`; fails closed if omitted) | **Required** (`"development"` in `wrangler.jsonc`) | `apps/api/src/auth.ts` only enables `DEV_USER_EMAIL` fallback when `env.APP_ENV === 'development'` **and** the request host is loopback (`localhost`, `127.0.0.1`, `::1`, `0:0:0:0:0:0:0:1`). If omitted in production, auth still fails closed to owner session verification (`sessionEmail()`). If omitted locally, local `/api/*` requests bypass dev fallback and return `401` `UNAUTHORIZED`. |
| `OWNER_EMAIL` | Plain Worker var | `wrangler.local.jsonc` (`vars`) | **Required** | Unused on loopback dev | Single-owner email (trimmed, lowercased, validated with `UserSchema.shape.email`). If missing or invalid, `POST /api/auth/login` returns `503` `INTERNAL_ERROR` (`"Login unavailable."`) and `sessionEmail()` rejects all non-loopback `/api/*` requests with `401` `UNAUTHORIZED` (`apps/api/src/session.ts`). Changing it invalidates all existing sessions. |
| `OWNER_PASSWORD_HASH` | Worker secret | `npx wrangler secret put OWNER_PASSWORD_HASH --config wrangler.local.jsonc` (generated locally with `python3 scripts/owner-password.py`) | **Required** | Unused on loopback dev | Verifier formatted `v1:<32-hex-salt>:<64-hex-verifier>` (PBKDF2-SHA256 100k iterations + HMAC-SHA256 over `"tact-owner-v1"`). If missing or malformed, `POST /api/auth/login` returns `503` `INTERNAL_ERROR` (`"Login unavailable."`) and `sessionEmail()` rejects all non-loopback `/api/*` requests with `401` `UNAUTHORIZED` (`apps/api/src/session.ts`). Rotating it immediately invalidates all existing sessions. |
| `ACCESS_TEAM_DOMAIN` | Legacy plain Worker var | `wrangler.local.jsonc.example` (`vars`) | **Unused** *(only needed if rolling back to a pre-#109 Worker)* | Unused | Declared optionally in `apps/api/src/env.ts` but ignored by `apps/api/src/auth.ts` and `apps/api/src/session.ts`. Cloudflare Access headers cannot sign in. |
| `ACCESS_AUD` | Legacy plain Worker var | `wrangler.local.jsonc.example` (`vars`) | **Unused** *(only needed if rolling back to a pre-#109 Worker)* | Unused | Declared optionally in `apps/api/src/env.ts` but ignored by `apps/api/src/auth.ts` and `apps/api/src/session.ts`. |
| `DEV_USER_EMAIL` | Local-only var | `.dev.vars` (gitignored) or `wrangler dev --var` | **Do not set** (ignored when `APP_ENV !== "development"` or non-loopback) | **Required** | Locally (with `APP_ENV=development` on loopback), missing or invalid email fails `resolveIdentityEmail()` / `UserSchema.shape.email` and returns `401` `UNAUTHORIZED` on all `/api/*` routes (`apps/api/src/auth.ts`). Ignored in production. |
| `HELICON_TOKEN` | Worker secret (prod) / `.dev.vars` (local) | `npx wrangler secret put HELICON_TOKEN --config wrangler.local.jsonc` | **Optional** (only for `/agents`) | **Optional** | `/api/agents/*` fails closed in middleware without contacting Helicon, returning `503` `INTERNAL_ERROR` (`"Helicon is not configured."`, `apps/api/src/routes/agents.ts`). All other Tact routes work normally. *(If present but rejected by Helicon, `/api/agents/*` returns `502`.)* |
| `HELICON_OWNER_EMAIL` | Worker var or secret | `wrangler.local.jsonc` (`vars`) or `wrangler secret put` / `.dev.vars` | **Optional** (only for `/agents`) | **Optional** | Missing/blank returns `503` `INTERNAL_ERROR` (`"Helicon is not configured."`) on `/api/agents/*` without contacting Helicon (`apps/api/src/routes/agents.ts`). If set to a different email than the signed-in user (`OWNER_EMAIL` in production, or `DEV_USER_EMAIL` locally), `/api/agents/*` returns `403` `FORBIDDEN` (`"Agents access is restricted."`). All other Tact routes work normally. |

*Wrangler-managed asset binding:* The `assets` block (`directory: "apps/web/dist"`) in `wrangler.local.jsonc` is bound by the Workers runtime rather than `c.env`. If `apps/web/dist` is missing, `wrangler deploy` fails; if built from an older commit, the Worker serves a stale SPA bundle (prevented by `npm run deploy`, which runs `npm run build` first).

---

## 6. Rollback & Safe Order of Operations

> **WARNING — Rolling back to a pre-#109 Worker:** Pre-#109 Workers relied on Cloudflare Access at the edge rather than Tact's own app login. **Restore the Cloudflare Access gate on the Tact hostname (and ensure `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are configured in `wrangler.local.jsonc`) *before* rolling back to any pre-#109 Worker version** — otherwise the API would be exposed without an active Access gate.

### What Can Be Rolled Back

- **Worker code + Static Assets (atomic per version):** Each `npm run deploy` publishes one Worker version bundling both `apps/api/src/index.ts` and `apps/web/dist`. To roll back immediately to a previous deployment:
  ```bash
  npx wrangler deployments list --config wrangler.local.jsonc
  npx wrangler rollback [version-id] --config wrangler.local.jsonc
  ```
  Rolling back restores both the Worker script and its paired Static Assets manifest together. You can also check out a known-good git commit and re-run `npm run deploy`. (If the target version predates PR #109, restore the Cloudflare Access gate first as warned above.)
- **Secrets and `vars`:** Can be updated independently via `npx wrangler secret put` / `secret delete` (with `--config wrangler.local.jsonc`) or by editing `wrangler.local.jsonc` and redeploying. Rotating `OWNER_PASSWORD_HASH` or changing `OWNER_EMAIL` immediately invalidates all active D1 sessions (`apps/api/src/session.ts`).

### What Cannot Be Rolled Back Automatically

- **Applied D1 migrations:** Wrangler D1 has **no automatic down-migration**. Once `npm run db:migrate:remote` commits a migration and records it in `d1_migrations`, running `wrangler rollback` reverts only the Worker — **not** the D1 schema or any data backfill.
- **Recovering from a faulty migration requires one of:**
  1. **Forward-fix migration (preferred when data must be preserved):** Author and apply a new numbered SQL file (e.g. `0009_*.sql`) to correct or reverse the change.
  2. **D1 Time Travel or SQL backup restore (data-loss trade-off):** Restore D1 to a pre-migration bookmark/timestamp via `wrangler d1 time-travel restore` or restore from the pre-deploy `wrangler d1 export` SQL file. **Any board/card writes made after the restore point are lost.**
- **R2 objects (`ATTACHMENTS`):** Object uploads and deletes are outside D1 transactions. Restoring D1 to an earlier point in time does not restore already-deleted R2 objects or remove newly uploaded ones (orphaned objects remain in R2; missing objects return `404` on download/preview).

### Safe Order of Operations (Deploy + Migration Together)

1. **Additive schema changes and index migrations (all current migrations `0001`–`0008`):**
   - **Order:** `wrangler d1 migrations list` → D1 backup (if schema/data changes are pending) → **`npm run db:migrate:remote`** → **`npm run deploy`**.
   - **Why:** Additive tables/columns (nullable or with `DEFAULT`), new triggers, and superset indexes (`0006`, `0007`) do not break the currently running Worker, whereas deploying new Worker code before applying required schema migrations (such as `0005`) breaks live API requests immediately. If the newly deployed Worker misbehaves, `wrangler rollback` remains safe because the previous Worker tolerates the additive/index schema.
   - **Special note for `0006` and `0007`:** Both are index-only (`0007` runs `DROP INDEX` + `CREATE INDEX` for three existing indexes inside one D1 migration file). `main` works functionally with or without them, so either order is safe, but running `npm run db:migrate:remote` before `npm run deploy` keeps one consistent procedure and avoids unindexed `TEMP B-TREE` sorts after deploy.
2. **Future breaking / destructive schema changes (dropping or renaming columns/tables, tightening constraints):**
   - **Never ship in one step.** Split into **expand-and-contract**:
     1. *Release 1 (expand):* Apply additive migration, deploy Worker that reads/writes the new schema while tolerating the old state. (Tact already followed this pattern when introducing `card_members` in `0005` while retaining and dual-writing `cards.assignee_id` from `0003`.)
     2. *Release 2 (contract):* Only after Release 1 is verified stable and rollback to the prior Worker is no longer needed, deploy code that stops referencing the old schema and then apply the destructive cleanup migration.
