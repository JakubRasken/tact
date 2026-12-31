# Tact Documentation Freshness Audit

Evidence-based freshness audit of `README.md`, `AGENTS.md`, `docs/`, and tracked config/example files against the current repository checkout. Every verdict cites concrete file paths and line ranges read in this checkout; claims that depend on runtime execution, external URLs, or live Cloudflare state are marked `unverifiable`.

---

## 1. Documentation Surface Inventory

| Surface | Path | Lines | Role | Freshness Summary |
| --- | --- | ---: | --- | --- |
| Primary README | `README.md` | 221 | Product overview, local setup, usage, `/agents`, checks, troubleshooting, deploy, backups | Mostly current; 6 concrete gaps/inaccuracies (archived-card delete, archived-board export, 100-attachment cap, `/agents` staleness rules & hardcoded hub host, loopback list, `verify:export`) |
| Agent shipping rules | `AGENTS.md` | 22 | Pre-ship verification, git push, remote D1 migrate, production deploy | Stale on safe D1 migration sequence (omits `d1 migrations list` and D1 backup) |
| HTTP API reference | `docs/api-reference.md` | 1,125 | Full `/api` route, header, error, schema, and limit reference | Stale — missing `GET /api/boards/:id/export`, `offset`/`X-Next-Offset` pagination on 5 endpoints, 128 KiB JSON / 100-item array caps, 100-attachment cap, and 2 MiB overview cap |
| Roles & permissions | `docs/roles-and-permissions.md` | 192 | Role definitions, endpoint RBAC matrix, UI-vs-API gaps | Stale on board JSON export (still says client-side via `GET /api/boards/:id`; misses archived-board export) |
| Data model reference | `docs/data-model.md` | 528 | D1 schema, migrations, triggers, invariants, discrepancies | 4 stale/wrong entries (`PATCH`/`DELETE /comments/:id` TOCTOU, `nextCardTimestamp` location & `archive-cards`, broken `README.md` heading ref, inverted `quota_stale: false` precedence) |
| Deployment runbook | `docs/deployment.md` | 150 | Worker/SPA packaging, deploy sequence, D1 migrations `0001`–`0007`, bindings, rollback | Current on §1, §2, §4–§6; minor staleness in §3 gap table and omits `verify:export` / `.env.example` |
| Keyboard shortcuts | `docs/keyboard-shortcuts.md` | 110 | Context-grouped web keyboard shortcuts and conflicts | **Fully current** against `apps/web/src/` and `tests/shortcuts.test.ts` |
| Testing guide | `docs/testing.md` | 186 | Test commands, TZ notes, suite map, shims, ranked coverage gaps | Heavily stale — file count (14 vs ≥16), case counts, shared helper claim, and 5 of 9 ranked gaps already partially/fully closed |
| Local Worker vars example | `.dev.vars.example` | 8 | Template for gitignored `.dev.vars` | Current |
| Local Node/Vite env example | `.env.example` | 4 | Template for `.env` (`APP_ENV=`, `DEV_USER_EMAIL=`) | **Stale / unused** — nothing in the repo reads `.env` |
| Dev Wrangler config | `wrangler.jsonc` | 33 | Local dev Worker config (`APP_ENV=development`, local D1/R2) | Current |
| Prod Wrangler example | `wrangler.local.jsonc.example` | 41 | Template for gitignored production `wrangler.local.jsonc` | Stale — omits optional `HELICON_OWNER_EMAIL` var and `HELICON_TOKEN` secret note |
| Drizzle config | `apps/api/drizzle.config.ts` | 7 | Drizzle Kit SQLite schema/migrations pointer | Current (note: no `drizzle-kit` scripts; migrations are hand-authored SQL, as documented in `docs/deployment.md` L65) |
| Static asset headers | `apps/web/public/_headers` | 5 | Cloudflare Workers Static Assets security headers | Current |
| License | `LICENSE` | 21 | MIT license | Current |

Absent standard files checked directly: `CONTRIBUTING.md`, `CLAUDE.md`, `SECURITY.md`, `CHANGELOG.md`, `docs/README.md` do not exist.

> **Scope note:** Under the file-tools-only constraint (no directory listing or shell commands), this inventory covers every file linked from `README.md`, `docs/`, `package.json`, `wrangler.*`, and source/test imports, plus direct probes of common names. Whether additional unreferenced files exist under `docs/` or `tests/` is `unverifiable`.

---

## 2. Claim-by-Claim Verification

### 2.1 Fully Current Sections (No Edits Needed)

- **`README.md` §Structure (`L7-L13`), §Local setup steps (`L22-L51`), §Search and board filters (`L69-L94`), §Sharing (`L104-L112`), §Troubleshooting (`L155-L162`), §Backups (`L196-L207`), §Future implementation notes (`L209-L217`), §License (`L219-L221`)** — all checked claims match `package.json`, `wrangler.jsonc`, `apps/api/src/`, and `apps/web/src/` (except minor omissions noted below).
- **`docs/keyboard-shortcuts.md` (`L1-L110`)** — fully current across `Sidebar.tsx`, `App.tsx`, `BoardCanvas.tsx`, `Search.tsx`, `SmokedMenu.tsx`, `Controls.tsx`, `ArchiveDrawer.tsx`, `CardDialog.tsx`, `Sections.tsx`, and `tests/shortcuts.test.ts`.
- **`docs/deployment.md` §1 (`L9-L25`), §2 (`L27-L42`), §4 (`L70-L106`), §5 (`L108-L124`), §6 (`L126-L150`)** — fully current against `wrangler.jsonc`, `wrangler.local.jsonc.example`, `apps/api/migrations/0001`–`0007`, `apps/api/src/env.ts`, `apps/api/src/auth.ts`, and `apps/api/src/routes/*.ts`.

### 2.2 Load-Bearing Claims Audit

| Area | Doc Claim & Anchor | Verdict | Code / Repo Evidence |
| --- | --- | --- | --- |
| App summary & stack | `README.md` L3–L4: Personal Kanban board with React, Vite, Hono, Cloudflare D1 and R2; one Worker serves frontend and API | `current` | `apps/web/package.json` L12–L28 (`react`, `vite`), `apps/api/package.json` L10–L14 (`hono`, `drizzle-orm`, `jose`), `wrangler.jsonc` L3–L27 (`assets`, `DB`, `ATTACHMENTS`) |
| Node.js versions | `README.md` L17 & `docs/testing.md` L47: Node.js 22.19+, 24 LTS, or 26 | `unverifiable` | No `engines` field in `package.json` (L1–L42). `@types/node` is `^22.20.8` (`package.json` L27) and `tests/api.test.ts` L3 imports `node:sqlite`, confirming Node 22+, but exact 22.19+/24/26 matrix is unverified without executing tests |
| Local setup & dev proxy | `README.md` L9, L24–L51: `npm ci --include=dev`, `.dev.vars`, `db:migrate:local`, `npm run dev` (`predev` builds SPA, API on `8787`, Vite on `5173` proxying `/api`) | `current` | `package.json` L9–L15, `.dev.vars.example` L1–L8, `wrangler.jsonc` L28–L32, `apps/web/vite.config.ts` L6–L15 |
| Loopback host list | `README.md` L53: local dev fallback active on `localhost`, `127.0.0.1` or `::1` | `stale` | `apps/api/src/auth.ts` L8 (`LOOPBACK_HOSTS`) also allows `'0:0:0:0:0:0:0:1'` (already listed in `docs/api-reference.md` L143, `docs/roles-and-permissions.md` L13, `docs/deployment.md` L117) |
| `.env.example` purpose | `.env.example` L1–L4: `# Local tooling environment for node/vite. Copy to .env (gitignored).` with `APP_ENV=`, `DEV_USER_EMAIL=` | `wrong` | Neither `apps/web/vite.config.ts`, `apps/web/src/*`, `packages/shared/scripts/verify-export.mjs`, nor `package.json` reads `.env`, `APP_ENV`, or `DEV_USER_EMAIL`; Wrangler reads `.dev.vars` (`.dev.vars.example` L1–L4) and sets `APP_ENV=development` in `wrangler.jsonc` L28–L30 |
| Attachments limits | `README.md` L63: attach up to 10 MiB per file; verified images (PNG, JPEG, WebP, GIF, AVIF) preview & cover | `stale` | `packages/shared/src/constants.ts` L1 (`10 * 1024 * 1024`) and `apps/api/src/routes/attachments.ts` L29–L35 match, but `attachments.ts` L21–L23, L121–L150 also enforces a **100 attachments per card** cap (`400 VALIDATION_ERROR`: `"Cards may have at most 100 attachments."`), omitted from `README.md`, `docs/api-reference.md`, and `docs/data-model.md` |
| Permanent delete of archived cards | `README.md` L100: open **Archived items** to permanently delete an archived card | `wrong` | `GET /api/boards/:id/archived` (`apps/api/src/routes/boards.ts` L297–L302) returns archived cards even in archived lists and `ArchiveDrawer.tsx` L184–L192 shows Delete for all of them, but `DELETE /api/cards/:id` (`apps/api/src/routes/attachments.ts` L270–L285) requires `isNull(lists.archivedAt)` and returns `404` until the parent list is restored |
| Archived boards modal actions | `README.md` L101: open **Archived** on Overview to view archived boards; owners can restore them | `stale` | `apps/web/src/components/ArchiveDrawer.tsx` L306–L315 also lets any member (owner or member) click **Export JSON** on an archived board via `GET /api/boards/:id/export` |
| Board JSON export mechanism & scope | `docs/roles-and-permissions.md` L57: `Export active board JSON \| Client-side only (uses GET /api/boards/:id)` | `wrong` | `apps/web/src/App.tsx` L72–L73 calls dedicated server endpoint `GET /api/boards/:id/export` (`apps/api/src/routes/boards.ts` L93–L99 → `boardExport()` in `apps/api/src/db/details.ts` L237–L323), which works for both **active and archived** boards and exports archived lists/cards plus comments, checklists, and attachments |
| Agents crew heartbeat & quota staleness | `README.md` L123: heartbeat & quota flagged stale when *"10 minutes or older"*; quota flagged stale *"when missing, 10 minutes or older, or when the snapshot is offline"* | `wrong` | `apps/web/src/agentsOverview.ts` L60–L68 (`runnerFreshness`) uses strict **`> 600_000` ms** (over 10 minutes, not `>=`, verified in `tests/agentsOverview.test.ts` L286–L295) and honors hub `r.quota_stale` (`offline \|\| !Number.isFinite(age) \|\| (r.quota_stale ?? age > 600_000)`): `quota_stale: true` marks fresh-timestamp quota stale, and `quota_stale: false` keeps >10 min quota fresh while online with a valid `quota_checked_at` |
| `quota_stale: false` vs `offline` | `docs/data-model.md` L527: *"an explicit hub-provided `quota_stale: false` takes precedence over both `age > 600_000` and `offline`."* | `wrong` | `apps/web/src/agentsOverview.ts` L66 evaluates `offline \|\| !Number.isFinite(age)` **before** `r.quota_stale ?? age > 600_000`; `offline` and missing `quota_checked_at` always override `quota_stale: false` (verified in `tests/agentsOverview.test.ts` L323–L325, L396–L411) |
| Agents upstream URL & config | `README.md` L128–L140: set `HELICON_TOKEN` and `HELICON_OWNER_EMAIL` to enable `/agents`; fail-closed `503`/`403` | `current` (incomplete) | `apps/api/src/routes/agents.ts` L10–L23 matches `503`/`403` behavior, but `README.md` omits that `agents.ts` L26 hardcodes `https://helicon.jakubrasken.com` and caps overview payloads at `2 MiB` (`agents.ts` L43) |
| Worker env bindings | `docs/deployment.md` L112–L122: lists all 8 bindings (`DB`, `ATTACHMENTS`, `APP_ENV`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `DEV_USER_EMAIL`, `HELICON_TOKEN`, `HELICON_OWNER_EMAIL`) | `current` | Matches `apps/api/src/env.ts` L1–L13 and all call sites in `apps/api/src/` |
| Production Wrangler template | `README.md` L181: copy `wrangler.local.jsonc.example` and set `HELICON_OWNER_EMAIL` for `/agents` | `stale` | `wrangler.local.jsonc.example` L32–L36 defines `APP_ENV`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, but omits `HELICON_OWNER_EMAIL` (and any comment for `HELICON_TOKEN` secret) |
| API route inventory | `docs/api-reference.md` L78–L131 & §3: complete list of `/api` routes | `stale` | Omits `GET /api/boards/:id/export` (`apps/api/src/routes/boards.ts` L93–L99) |
| API pagination (`offset` & `X-Next-Offset`) | `docs/api-reference.md` §1, §3, §5: documents `offset` only on `GET /api/search` (`L659`) | `stale` | `GET /api/boards` (`boards.ts` L22), `GET /api/boards/:id` (`boards.ts` L102, page size `250`), `GET /api/boards/:id/archived` (`boards.ts` L282), `GET /api/boards/:boardId/members` (`members.ts` L23), and `GET /api/cards/:id` (`cards.ts` L88) all call `readPage()` (`apps/api/src/lib/page.ts` L3–L17), accept `?offset=`, emit `X-Next-Offset`, and return `400 VALIDATION_ERROR` (`"Invalid offset."`). `GET /api/search` also rejects `offset > Number.MAX_SAFE_INTEGER - 50` with `400` (`search.ts` L16–L17). `GET /api/boards` also tie-breaks with `asc(boards.id)` (`boards.ts` L42) |
| API JSON body & array caps | `docs/api-reference.md` L31–L37, L63, §8: lists `415`/`400` for JSON and `VALIDATION_ERROR` statuses `400, 415` | `stale` | `readJson()` (`apps/api/src/lib/http.ts` L18–L73) enforces a **128 KiB** UTF-8 JSON body limit returning **`413` `VALIDATION_ERROR`** (`"JSON body exceeds 128 KiB."`) and a **100-item max array length** returning **`400` `VALIDATION_ERROR`** (`"Arrays may contain at most 100 items."`). `validationError()` (`http.ts` L88) also redacts `unrecognized_keys` to `"Unexpected field."` |
| API `OverviewSchema` & 2 MiB cap | `docs/api-reference.md` L1001–L1044 & §8: `quota_stale` described as optional boolean; no overview size cap | `stale` | `packages/shared/src/agents.ts` L12–L26 defines `quota_stale` as `.nullish()`, `quota` as `.nullable().default([])`, and `group`/`window` as `.nullable().default('')`. `apps/api/src/routes/agents.ts` L43 enforces a `2 MiB` response cap (returning `502`) |
| Comment edit/delete TOCTOU | `docs/data-model.md` L358: lists `PATCH/DELETE /api/comments/:id` under *"Pre-checked via separate `SELECT` only"* | `wrong` | `apps/api/src/routes/details.ts` L210–L231 re-verifies `exists(visibleCardQuery(db, comment.cardId, user.id))` atomically inside both `DELETE` and `UPDATE` `WHERE` clauses (verified in `tests/card-features.test.ts` L892–L938) |
| `nextCardTimestamp` location & callers | `docs/data-model.md` L394, L402: locates `nextCardTimestamp` in `apps/api/src/routes/cards.ts` and claims `POST /api/lists/:id/archive-cards` sets plain `updated_at = now` | `wrong` | `nextCardTimestamp` lives in `apps/api/src/db/cardVersion.ts` L5–L7, and `POST /api/lists/:id/archive-cards` (`apps/api/src/routes/lists.ts` L656) calls `nextCardTimestamp(now)` (verified in `tests/api.test.ts` L1611–L1635) |
| Broken cross-reference in data-model doc | `docs/data-model.md` L514: cites `README.md` (`### Filters and archive`) | `stale` | `README.md` has `### Search and board filters` (L69) and `### Archive` (L96); no `### Filters and archive` heading exists |
| Database migrations `0001`–`0007` | `docs/deployment.md` §4 & `docs/data-model.md` §2: 7 migrations `0001_users.sql` through `0007_read_order.sql` | `current` | All 7 SQL files verified in `apps/api/migrations/` (and live prod migration status is `unverifiable` from the checkout, as `docs/deployment.md` L74 states) |
| Pre-ship & deploy commands | `README.md` L144–L148, L183–L192; `AGENTS.md` L7–L20; `docs/deployment.md` §2 | `current` (with gaps) | `package.json` L13–L20 matches all named scripts (`test`, `typecheck`, `build`, `db:migrate:local`, `db:migrate:remote`, `deploy:dry-run`, `deploy`). `README.md` and `docs/testing.md` omit `npm run verify:export`; `AGENTS.md` omits `d1 migrations list` and D1 backup before `db:migrate:remote`. Live Cloudflare deploy/URL state is `unverifiable` |
| External docs URLs | `README.md` L165, L171, L174, L181, L198 (`developers.cloudflare.com/*`) | `unverifiable` | Cannot verify external HTTP reachability under file-tools-only constraint |
| Test suite file count & case counts | `docs/testing.md` L70, L78–L110: *"All **14 test files** live directly under `tests/*.test.ts` (~142 `it` / `it.each` declarations expanding to ~237 test cases)"* | `wrong` | At least **16** test files exist: `tests/shortcuts.test.ts` (1 case) and `tests/verify-export.test.ts` (12 expanded cases) are missing. Existing suites also grew substantially (`tests/api.test.ts` adds 65×4=260+ mutation-permission cases; `tests/drag.test.ts` grew to 1,152 lines; `tests/card-features.test.ts` grew to 1,913 lines; `tests/filters.test.ts` grew to 873 lines; `tests/agentsOverview.test.ts` grew to 587 lines) |
| Shared test helpers | `docs/testing.md` L116: *"There is currently no shared `tests/helpers.ts` or `tests/fixtures/` module."* | `stale` | `tests/run-export-verifier.ts` exists and is shared by `tests/verify-export.test.ts` (L2) and `tests/card-features.test.ts` (L20) |
| Ranked test coverage gaps | `docs/testing.md` L175–L186: Ranks 2, 4, 7, 8, 9 claim zero/missing tests for `failDelete` outbox retry, `detectColumn`/`targetFor`/list `projectMove`, Agents SSR, secondary `DELETE` CRUD & co-owner/leave, and `displayDate` across years | `wrong` | All five are now tested: `tests/card-features.test.ts` L459–L527 (`failDelete`, D1 ack retry, 81-file cascade), `tests/drag.test.ts` L265–L800+ (`detectColumn`, `targetFor`, list `projectMove`), `tests/agentsOverview.test.ts` L297–L567 (5+ SSR tests), `tests/api.test.ts` L325–L485 & L945–L967 (all `DELETE` routes, co-owner demotion, member self-leave), `tests/filters.test.ts` L599–L639 (`displayDate` across years & 5 timezones). Ranks 1 (`auth.ts` RS256 JWKS), 3 (`CardDialog` DOM), 5 (`SmokedMenu`/`Search` DOM), and 6 (`X-Next-Offset` error guards) remain accurate |

---

## 3. Missing Documentation

### 3.1 Environment Variables & Config Files
- **Worker env vars:** No undocumented runtime bindings exist (`apps/api/src/env.ts` matches `docs/deployment.md` §5; no `import.meta.env` or `process.env` reads exist in `apps/web/src/` or `apps/api/src/`).
- **Orphaned `.env.example`:** Exists at repo root (`APP_ENV=`, `DEV_USER_EMAIL=`) with no doc reference and no runtime consumer; should either be removed in a follow-up PR or explicitly documented as unused (see §5).
- **`wrangler.local.jsonc.example`:** Missing optional `HELICON_OWNER_EMAIL` entry/comment and `HELICON_TOKEN` secret note referenced by `README.md` L181.

### 3.2 Undocumented Scripts in `package.json`
- **`npm run verify:export -- <board.json>`** (`package.json` L19 → `packages/shared/scripts/verify-export.mjs`): Validates an exported board JSON file's schema, archive-flag consistency, ID uniqueness, cross-entity references, badge counts, and attachment download URLs, printing entity counts on success or exiting `1` on error. Absent from `README.md`, `docs/testing.md`, and `docs/deployment.md`.
- **Sub-scripts** (low priority): `dev:api`, `dev:web` (`package.json` L11–L12) and `preview` (`apps/web/package.json` L10).

### 3.3 Features & Contracts Present in Code but Absent from Docs
1. **Server-side full board export (`GET /api/boards/:id/export`) + CLI verifier (`verify:export`):** `apps/api/src/routes/boards.ts` L93–L99, `apps/api/src/db/details.ts` L237–L323, `packages/shared/scripts/verify-export.mjs`. Works for active and archived boards; includes archived lists/cards, full comments, checklists, labels, members, and attachment metadata with `/api/attachments/:id/download` URLs (never `objectKey` or file bytes).
2. **Archived board export in UI:** `apps/web/src/components/ArchiveDrawer.tsx` L306–L315 exposes **Export JSON** for every archived board (both owners and members).
3. **Sidebar Preferences (`Clear glass` and `Focus mode`):** `apps/web/src/components/Preferences.tsx` and pre-hydration script in `apps/web/index.html` L10–L19 (`localStorage` keys `tact.glass` and `tact.focus`). Absent from `README.md`.
4. **In-memory crash & unhandled-rejection draft recovery:** `apps/web/src/Recovery.tsx`, `CardDialog.tsx` L47, `Sections.tsx` L35, L582, L654 (`useRecoveryDraft` preserves unsaved Title, Description, Comment, and Edited comment text in copyable read-only textareas on render error and shows a dismissible toast inside open `<dialog>` modals). Absent from `README.md`.
5. **Offset pagination contract (`?offset=` + `X-Next-Offset`) and client reassembly:** `apps/api/src/lib/page.ts` (`100` default, `250` slots on `GET /api/boards/:id`) and `apps/web/src/lib/api.ts` L51–L89. Absent from `docs/api-reference.md`.
6. **API abuse/size limits:** 100 attachments per card (`apps/api/src/routes/attachments.ts` L21), 128 KiB JSON request body cap & 100-item JSON array cap (`apps/api/src/lib/http.ts` L18–L73), 2 MiB Helicon overview cap (`apps/api/src/routes/agents.ts` L43). Absent from `docs/api-reference.md` (and 100-attachment cap absent from `README.md` and `docs/data-model.md`).
7. **Hardcoded Helicon hub origin (`https://helicon.jakubrasken.com`):** `apps/api/src/routes/agents.ts` L26. Absent from `README.md`.

---

## 4. Ranked Fix List (Smallest Edits First)

Apply in order; each entry specifies the exact file, anchor, and replacement wording.

### 1. `docs/data-model.md` (L514) — Fix stale `README.md` heading reference
Replace:
```markdown
   - `README.md` (`### Filters and archive`) states users can permanently delete archived cards from **Archived items**,
```
With:
```markdown
   - `README.md` (`### Archive`) states users can permanently delete archived cards from **Archived items**,
```

### 2. `docs/data-model.md` (L524–L527) — Fix inverted `quota_stale: false` vs `offline` precedence
Replace:
```markdown
4. **Agents staleness threshold and `quota_stale` precedence (`README.md` vs `apps/web/src/agentsOverview.ts`):**
   - `README.md` (`## Agents overview`) states heartbeat and quota are flagged stale when *"10 minutes or older"* and quota is flagged stale *"when missing, 10 minutes or older, or when the snapshot is offline"*.
   - In code (`runnerFreshness` in `apps/web/src/agentsOverview.ts`, verified in `tests/agentsOverview.test.ts`), the age check is strictly `> 600_000` ms (over 10 minutes, not `>=`), and an explicit hub-provided `quota_stale: false` takes precedence over both `age > 600_000` and `offline`.
```
With:
```markdown
4. **Agents staleness threshold and `quota_stale` precedence (`README.md` vs `apps/web/src/agentsOverview.ts`):**
   - `README.md` (`## Agents overview`) states heartbeat and quota are flagged stale when *"10 minutes or older"* and omits the hub-provided `quota_stale` flag.
   - In code (`runnerFreshness` in `apps/web/src/agentsOverview.ts`, verified in `tests/agentsOverview.test.ts`), the age check is strictly `> 600_000` ms (over 10 minutes, not `>=`). For quota freshness (`offline || !Number.isFinite(age) || (r.quota_stale ?? age > 600_000)`), `offline` and missing `quota_checked_at` always force stale; otherwise an explicit hub `quota_stale` boolean overrides the 10-minute age check.
```

### 3. `docs/data-model.md` (L357–L358, L394–L403) — Fix comment TOCTOU & `nextCardTimestamp` location/callers
In §4.1 (`L357–L358`), move `PATCH/DELETE /api/comments/:id` from the *"Pre-checked via separate `SELECT` only"* bullet to the *"Re-checked inside the write statement (race-safe)"* bullet (citing `apps/api/src/routes/details.ts` `visibleCardQuery`).

In §4.4 (`L394–L403`), replace:
```markdown
- **Monotonic timestamp advancement (`nextCardTimestamp` in `apps/api/src/routes/cards.ts`):**
  - Uses `max(now, strftime('%Y-%m-%dT%H:%M:%fZ', cards.updated_at, '+0.001 seconds'))` so rapid writes within the same millisecond (including under a frozen Worker clock) always produce a strictly newer `updated_at`.
  - **Applied by:** `PATCH /api/cards/:id` (edit & archive), `POST /api/cards/:id/restore`, and the non-rebalance path of `PATCH /api/cards/:id/move`.
  - **Not applied by (uses plain `new Date().toISOString()` or does not touch `cards.updated_at`):**
    - `applyRebalance()` (`apps/api/src/lib/order.ts`) — used by the rebalance path of `PATCH /api/cards/:id/move` and by `POST /api/lists/:id/sort` (sets `updated_at = now`).
    - `PUT`/`DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts`) — sets `updated_at = now`.
    - `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts`) — sets `updated_at = now` only when clearing `cover_attachment_id`.
    - `POST /api/lists/:id/move-cards` and `POST /api/lists/:id/archive-cards` (`apps/api/src/routes/lists.ts`) — sets `updated_at = now`.
```
With:
```markdown
- **Monotonic timestamp advancement (`nextCardTimestamp` in `apps/api/src/db/cardVersion.ts`):**
  - Uses `max(now, strftime('%Y-%m-%dT%H:%M:%fZ', cards.updated_at, '+0.001 seconds'))` so rapid writes within the same millisecond (including under a frozen Worker clock) always produce a strictly newer `updated_at`.
  - **Applied by:** `PATCH /api/cards/:id` (edit & archive), `POST /api/cards/:id/restore`, the non-rebalance path of `PATCH /api/cards/:id/move`, and `POST /api/lists/:id/archive-cards`.
  - **Not applied by (uses plain `new Date().toISOString()` or does not touch `cards.updated_at`):**
    - `applyRebalance()` (`apps/api/src/lib/order.ts`) — used by the rebalance path of `PATCH /api/cards/:id/move` and by `POST /api/lists/:id/sort` (sets `updated_at = now`).
    - `PUT`/`DELETE /api/cards/:cardId/members/:userId` (`apps/api/src/routes/cards.ts`) — sets `updated_at = now`.
    - `DELETE /api/attachments/:id` (`apps/api/src/routes/attachments.ts`) — sets `updated_at = now` only when clearing `cover_attachment_id`.
    - `POST /api/lists/:id/move-cards` (`apps/api/src/routes/lists.ts`) — sets `updated_at = now`.
```

### 4. `AGENTS.md` (L16–L17) — Add pre-migration inspection and backup step
Replace:
```markdown
   - If any new SQL migrations were added under `apps/api/migrations/`, apply them first with `npm run db:migrate:remote`.
```
With:
```markdown
   - Before deploying, inspect live migration state with `npx wrangler d1 migrations list DB --remote --config wrangler.local.jsonc`. If any migrations are pending, take a D1 backup (`README.md#backups`) and apply them first with `npm run db:migrate:remote`.
```

### 5. `wrangler.local.jsonc.example` (L32–L36) — Document optional `/agents` config in template
Replace:
```jsonc
  "vars": {
    "APP_ENV": "production",
    "ACCESS_TEAM_DOMAIN": "CHANGE_ME_TEAM.cloudflareaccess.com",
    "ACCESS_AUD": "CHANGE_ME_ACCESS_AUD"
  },
```
With:
```jsonc
  "vars": {
    "APP_ENV": "production",
    "ACCESS_TEAM_DOMAIN": "CHANGE_ME_TEAM.cloudflareaccess.com",
    "ACCESS_AUD": "CHANGE_ME_ACCESS_AUD"
    // Optional: set HELICON_OWNER_EMAIL here and store HELICON_TOKEN via
    // `npx wrangler secret put HELICON_TOKEN --config wrangler.local.jsonc`
    // "HELICON_OWNER_EMAIL": "CHANGE_ME@example.com"
  },
```

### 6. `docs/roles-and-permissions.md` (L57) — Fix board JSON export row
Replace:
```markdown
| Export active board JSON | Client-side only (uses `GET /api/boards/:id`) | `401` | `404` | Allow | Allow | `apps/api/src/routes/boards.ts`, `apps/web/src/App.tsx` (`downloadBoardJson`) |
```
With:
```markdown
| Export active or archived board JSON (includes archived lists/cards, comments, checklists, attachments metadata) | `GET /api/boards/:id/export` | `401` | `404` | Allow (`200`) | Allow (`200`) | `apps/api/src/routes/boards.ts`, `apps/api/src/db/details.ts` (`boardExport`), `apps/web/src/App.tsx` (`downloadBoardJson`), `apps/web/src/components/ArchiveDrawer.tsx` |
```

### 7. `README.md` (L53, L63, L100–L101, L123, L128–L132, L144–L149) — Fix 6 targeted inaccuracies/omissions
- **L53:** Replace `(`localhost`, `127.0.0.1` or `::1`)` with `(`localhost`, `127.0.0.1`, `::1`, or `0:0:0:0:0:0:0:1`)`.
- **L63:** Replace `attach up to 10 MiB per file.` with `attach up to 10 MiB per file (up to 100 attachments per card).`
- **L100–L101:** Replace:
```markdown
- **Cards and lists** — Open **Archived items** from the board actions menu to restore archived cards or lists (restoring a card inside an archived list restores both) or permanently delete an archived card. You can also permanently delete a card from its actions menu, which removes its comments, checklists, and files from R2. If R2 is unavailable, the next upload or deletion retries cleanup.
- **Boards** — Owners can archive a board from its actions menu. Open **Archived** on the Overview header to view archived boards; owners can restore them.
```
With:
```markdown
- **Cards and lists** — Open **Archived items** from the board actions menu to restore archived cards or lists (restoring a card inside an archived list restores both) or permanently delete an archived card (cards inside an archived list must have their list restored before permanent deletion). You can also permanently delete an active card from its actions menu, which removes its comments, checklists, and files from R2. If R2 is unavailable, the next upload or deletion retries cleanup.
- **Boards** — Owners can archive a board from its actions menu. Open **Archived** on the Overview header to view or export archived boards as JSON; owners can restore them.
```
- **L123:** Replace:
```markdown
- **Crew** — Each registered runner's heartbeat status (flagged stale when reported stale or 10 minutes or older), current task or idle state, and quota freshness (flagged stale when missing, 10 minutes or older, or when the snapshot is offline).
```
With:
```markdown
- **Crew** — Each registered runner's heartbeat status (flagged stale when reported stale or older than 10 minutes), current task or idle state, and quota freshness (flagged stale when the snapshot is offline, `quota_checked_at` is missing, or the hub reports `quota_stale: true`, falling back to older than 10 minutes when `quota_stale` is omitted/null).
```
- **L128:** Add a warning sentence to `### Configuration and access`:
```markdown
The proxy targets the hardcoded upstream hub `https://helicon.jakubrasken.com` (`apps/api/src/routes/agents.ts`); do not set a production `HELICON_TOKEN` locally unless you intend to read and approve tasks on that live hub.
```
- **L144–L149:** Add `npm run verify:export -- <board.json>` to the `## Checks and tests` code block:
```bash
npm run verify:export -- <board.json>  # validate a board JSON export file
```
- Optional one-liner under `## Using Tact`: mention sidebar **Preferences** (**Clear glass** and **Focus mode**, stored in `localStorage`) and in-memory draft recovery on render crash.

### 8. `.env.example` — Remove or clarify unused template
Either delete `.env.example` in a follow-up cleanup PR (and remove `!.env.example` from `.gitignore` if desired), or replace its contents with:
```dotenv
# Unused by Tact's runtime. Local Worker variables live in .dev.vars (copy .dev.vars.example).
```

### 9. `docs/api-reference.md` — Add missing endpoint, pagination protocol, and abuse limits
1. **§1 Request Content-Type Rules (after L37):** Add bullets documenting `readJson()` (`apps/api/src/lib/http.ts`) `128 KiB` UTF-8 JSON body limit (`413 VALIDATION_ERROR`: `"JSON body exceeds 128 KiB."`), max `100`-item JSON array limit (`400 VALIDATION_ERROR`: `"Arrays may contain at most 100 items."`), and `validationError()` redacting `unrecognized_keys` to `"Unexpected field."`.
2. **§1 `ApiErrorCode` table (L63):** Update `VALIDATION_ERROR` HTTP statuses from `400`, `415` to `400`, `413`, `415`.
3. **§1 Conventions:** Add a short **Pagination (`offset` & `X-Next-Offset`)** subsection documenting `readPage()` (`apps/api/src/lib/page.ts`): default page size `100` (`250` slots on `GET /api/boards/:id`), `X-Next-Offset` response header when more rows exist, and `400 VALIDATION_ERROR` (`"Invalid offset."`) on negative, non-integer, or overflow offsets; cross-reference on `GET /api/boards` (also add `boards.id ASC` tie-breaker), `GET /api/boards/:id`, `GET /api/boards/:id/archived`, `GET /api/boards/:boardId/members`, `GET /api/cards/:id`, and `GET /api/search` (max-offset `400`).
4. **§1 Route Overview (after L84) & §3 Boards:** Add **`GET /api/boards/:id/export`** (any board member, active or archived board; `200 OK` full board JSON including `archived`, `archivedAt`, `members`, `availableLabels`, all active/archived lists & cards with `checklists`, `checklist`, `comments`, `attachments` containing `url: "/api/attachments/:id/download"`, no `objectKey`; `401`, `404`).
5. **§5 `POST /api/cards/:id/attachments` (L876–L897) & §8 Validation Limits Summary (L1086):** Add the **100 attachments per card** limit (`400 VALIDATION_ERROR`: `"Cards may have at most 100 attachments."`, `apps/api/src/routes/attachments.ts`).
6. **§7 `GET /api/agents/overview` (L1035–L1044) & §8:** Document the **2 MiB** overview response size limit (`502 INTERNAL_ERROR`, `apps/api/src/routes/agents.ts`) and note that `quota_stale` is `boolean | null | undefined`, `quota` defaults to `[]` when null/omitted, and `group`/`window` default to `""` when null/omitted (`packages/shared/src/agents.ts`).

### 10. `docs/testing.md` — Re-sync suite inventory, shared helper, scripts, and ranked gaps
1. **§1 Full verification scripts (L15–L22):** Add `npm run verify:export -- <board.json>` (`node packages/shared/scripts/verify-export.mjs`).
2. **§3 Test Suite Map (L70–L110):**
   - Update count from **14** to **16** test files and refresh expanded counts (or drop exact case counts to avoid constant drift).
   - Add **`tests/shortcuts.test.ts`** (`jsdom` UI test covering `N` quick-add and `Escape` focus return on `BoardCanvas`).
   - Add **`tests/verify-export.test.ts`** (CLI tests for `packages/shared/scripts/verify-export.mjs` via `tests/run-export-verifier.ts`).
   - Update descriptions of `tests/api.test.ts` (mutation permissions matrix, 128 KiB JSON & 100-item array caps, schema-vs-migration parity), `tests/card-features.test.ts` (attachment deletion recovery / `failDelete` / 81-file cascade, 100-attachment race, board export round-trip + verifier, concurrent comment races), `tests/drag.test.ts` (`detectColumn`, `targetFor`, list `projectMove`), `tests/filters.test.ts` (multi-TZ `displayDate`/`localDay`), and `tests/agentsOverview.test.ts` (5+ SSR tests, null `quota`/`quota_stale`).
3. **§4 Fixtures, Helpers & Mocks (L116):** Replace *"There is currently no shared `tests/helpers.ts` or `tests/fixtures/` module"* with a note that `tests/run-export-verifier.ts` is shared by `tests/verify-export.test.ts` and `tests/card-features.test.ts`, while D1/R2 shims remain duplicated inline.
4. **§6 Ranked Coverage Gaps (L175–L186):** Remove or narrow Ranks 2 (keep only `failPut`, DB rollback, non-PNG magic bytes, `customMetadata` streaming, Unicode `Content-Disposition`), 4 (keep only `Alt + Arrow` keyboard moves), 7 (note SSR is covered; interactive `jsdom` polling/approve remains), 8 (keep only `sort` by `newest`/`oldest`/null `dueDate` and multi-member `assigneeId` sync), and 9 (remove `displayDate` across years).

---

## 5. Actively Dangerous or Footgun Items

No tracked doc or example file contains a real or realistic-looking leaked secret (checked `README.md`, `AGENTS.md`, `docs/*.md`, `.dev.vars.example`, `.env.example`, `wrangler.jsonc`, `wrangler.local.jsonc.example`).

The following documented instructions or files are hazardous if followed as written today:

| Severity | File & Anchor | Hazard | Why It Matters |
| --- | --- | --- | --- |
| **High** | `README.md` L128–L132 + `apps/api/src/routes/agents.ts` L26 | Putting a live `HELICON_TOKEN` in local `.dev.vars` (as `README.md` describes without mentioning the hardcoded host) connects local dev directly to `https://helicon.jakubrasken.com` | Local testing can read live production Helicon data and accidentally `POST /tasks/:id/approve` against live queued tasks on the production hub |
| **High** | `AGENTS.md` L17 | Instructs shipping agents to run `npm run db:migrate:remote` directly whenever SQL migrations were added, omitting both `wrangler d1 migrations list` and a D1 export backup | D1 has no automatic down-migration (`docs/deployment.md` §6); blindly applying migrations against unknown production state without a snapshot risks irreversible schema/data damage |
| **Medium** | `package.json` L17 + `README.md` L147 | `npm run deploy:dry-run` checks dev `wrangler.jsonc` (`APP_ENV=development`, all-zero `database_id`), not `wrangler.local.jsonc` | Relying on `npm run deploy:dry-run` before production deploy misses broken routes, bindings, or `ACCESS_*` vars in `wrangler.local.jsonc` (use `npm run build && npx wrangler deploy --dry-run --config wrangler.local.jsonc`) |
| **Medium** | `.env.example` L1–L4 | Instructs copying `.env.example` to `.env` with `APP_ENV=` and `DEV_USER_EMAIL=` for local tooling | Nothing in Tact reads `.env`; contributors who follow it get local `401` errors (missing `.dev.vars`), and `.dev.vars.example` L2 explicitly warns not to set `APP_ENV` locally |
| **Low** | `docs/data-model.md` L527 | Inverts the runtime behavior of `quota_stale: false` vs `offline` | Misleads future maintainers about fail-closed stale-quota handling during offline snapshots |
