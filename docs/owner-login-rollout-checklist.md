# PR #109 Owner Login Production Rollout & Rollback Checklist

Operator runbook for deploying Tact PR #109 (single-owner password login replacing Cloudflare Access JWT verification) together with pending D1 migrations including `0008_owner_login.sql`.

> **Why rollout order is strict:** PR #109 removes Cloudflare Access JWT verification from the Worker (`apps/api/src/auth.ts:22-58`) and requires `OWNER_EMAIL`, `OWNER_PASSWORD_HASH`, and the `owner_sessions` / `login_limits` tables from `apps/api/migrations/0008_owner_login.sql`. You **must** apply migrations, configure owner credentials, deploy the Worker, and verify sign-in/sign-out **while Cloudflare Access still gates the hostname**. Only add an Access Bypass policy after verification succeeds. On rollback, **restore the Access gate before rolling back the Worker**.

> **Operational caveats from the implementation:**
> - **Never commit or paste secrets** (plaintext owner password, `OWNER_PASSWORD_HASH`, `HELICON_TOKEN`, or `__Host-tact` cookie values) into tracked files, shell history, tickets, or chat logs.
> - **5-attempt login budget per IP per 15 minutes includes successful logins:** `POST /api/auth/login` calls `reserve(db, 'ip:' + ip, 5, time)` and `reserve(db, 'owner', 30, time)` *before* verifying the password (`apps/api/src/session.ts:61-68`). Plan your behind-Access + private-window verification sign-ins so you stay within 5 total login POSTs per IP per 15 minutes (or see [Section 4.2](#42-targeted-recovery-without-full-rollback) if you trip `429 RATE_LIMITED`).
> - **`__Host-tact` requires HTTPS:** The session cookie uses the `__Host-` prefix with `Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200` (12 hours; `apps/api/src/session.ts:8-10, 83`). All production verification must use `https://`.

---

## 1. Pre-Deploy Checks

Complete every item before touching production D1, secrets, or Worker deployments.

- [ ] **Confirm target revision includes PR #109 files:**
  - `apps/api/migrations/0008_owner_login.sql` (`owner_sessions`, `login_limits`)
  - `apps/api/src/session.ts` (`limitLogin`, `login`, `logout`, `sessionEmail`)
  - `apps/api/src/auth.ts` (delegates non-dev requests to `sessionEmail`)
  - `apps/api/src/index.ts` (mounts `POST /api/auth/login` before `authMiddleware`, `POST /api/auth/logout` after `authMiddleware`)
  - `apps/web/src/Login.tsx` (`Login`, `Logout`) and `apps/web/src/App.tsx` (`tact:unauthorized` listener)
  - `scripts/owner-password.py` (local PBKDF2 + HMAC-SHA256 verifier generator)
- [ ] **Run local verification gates** (`package.json:15-16, 22`):
  ```bash
  npm test && npm run typecheck && npm run build
  ```
- [ ] **Confirm Wrangler is authenticated to the target Cloudflare account:**
  ```bash
  npx wrangler whoami
  ```
- [ ] **Inspect live production `users` email(s) before setting `OWNER_EMAIL`:**
  ```bash
  npx wrangler d1 execute DB --remote --config wrangler.local.jsonc \
    --command "SELECT id, email, created_at FROM users ORDER BY created_at ASC;"
  ```
  - **Why this matters:** `authMiddleware` normalizes `OWNER_EMAIL` with `.trim().toLowerCase()` (`apps/api/src/auth.ts:52`, `apps/api/src/session.ts:18`) and passes it to `getOrCreateUser(db, email)` (`apps/api/src/db/users.ts:10-39`). If `OWNER_EMAIL` does not match your existing row in `users.email`, Tact will silently create a new empty user row and show 0 boards.
- [ ] **Verify gitignored `wrangler.local.jsonc` settings** (never deploy dev `wrangler.jsonc`, which sets `APP_ENV=development` and a placeholder `database_id`; `wrangler.jsonc:12-27`):
  - `routes[].pattern` is the dedicated production Tact hostname with `"custom_domain": true`.
  - `"workers_dev": false` and `"preview_urls": false`.
  - `assets`: `"directory": "apps/web/dist"`, `"not_found_handling": "single-page-application"`, `"run_worker_first": ["/api", "/api/*"]`.
  - `d1_databases[0]`: `"binding": "DB"`, `"migrations_dir": "apps/api/migrations"`, production `database_name` and `database_id`.
  - `r2_buckets[0]`: `"binding": "ATTACHMENTS"`, private production `bucket_name`.
  - `vars.APP_ENV`: `"production"` (must **not** be `"development"`, though `apps/api/src/auth.ts:23` also restricts dev bypass to loopback hosts).
  - `vars.OWNER_EMAIL`: exact existing owner email from the D1 `users` query above, **trimmed and lowercase**. (Keep casing/whitespace stable: `digest()` in `apps/api/src/session.ts:25-28` hashes raw `env.OWNER_EMAIL`, so editing its casing or whitespace invalidates active sessions.)
  - `vars.HELICON_OWNER_EMAIL` *(if `/agents` is enabled)*: must match `OWNER_EMAIL` (compared case-insensitively after trim at `apps/api/src/routes/agents.ts:11-21`). A mismatch causes `403 FORBIDDEN` on `/api/agents/*`.
  - **Rollback safeguard — keep `vars.ACCESS_TEAM_DOMAIN` and `vars.ACCESS_AUD` in `wrangler.local.jsonc` for now:** PR #109 code ignores them (`apps/api/src/auth.ts`), so leaving them in place is harmless, and keeping them ensures a git-checkout redeploy rollback to the pre-PR-#109 Worker will still have valid Access JWT verification settings. Remove them only after rollout is permanently stable.
  - Confirm `OWNER_PASSWORD_HASH` and `HELICON_TOKEN` are **not** in `wrangler.local.jsonc` (they must be encrypted Worker secrets).
- [ ] **Dry-run the production bundle against `wrangler.local.jsonc`:**
  ```bash
  npm run build && npx wrangler deploy --dry-run --config wrangler.local.jsonc
  ```
  *(Do **not** rely on `npm run deploy:dry-run` from `package.json:19` — it omits `--config wrangler.local.jsonc` and validates dev `wrangler.jsonc` instead.)*
- [ ] **Record the current production Worker deployment version ID** (for instant rollback):
  ```bash
  npx wrangler deployments list --config wrangler.local.jsonc
  ```
- [ ] **Confirm Cloudflare Access is still enforcing Allow on the Tact hostname:**
  - Verify no Bypass policy exists yet on the Tact Access application.
  - From an unauthenticated terminal, `curl -I https://<tact-host>/api/me` should return a `302` redirect to `https://<team>.cloudflareaccess.com/...` (Access gate active).
- [ ] **Inspect pending remote D1 migrations:**
  ```bash
  npx wrangler d1 migrations list DB --remote --config wrangler.local.jsonc
  ```
  - Confirm which migrations are pending (e.g., `0006_checklist_completed.sql`, `0007_read_order.sql`, `0008_owner_login.sql`).
- [ ] **Take a remote D1 backup outside the repository and note the current UTC timestamp** (for D1 Time Travel; `README.md:210-220`):
  ```bash
  umask 077
  mkdir -p ../tact-backups
  backup="../tact-backups/tact-$(date -u +%Y%m%d-%H%M%S).sql"
  npx wrangler d1 export DB --remote --config wrangler.local.jsonc --output "$backup"
  test -s "$backup" && sqlite3 :memory: ".read $backup" 'PRAGMA integrity_check;'
  ```
  - Expected output: `ok`.

---

## 2. Step-by-Step Rollout Sequence

Execute Phases 2.1 through 2.4 strictly in order. Do not advance past a phase until every verification check in that phase passes.

### Phase 2.1 — Apply Pending Remote D1 Migrations (Before Secret/Deploy)

**Why safe before deploy:** `apps/api/migrations/0008_owner_login.sql` only creates two new tables (`owner_sessions` and `login_limits`). Any pending `0006_checklist_completed.sql` or `0007_read_order.sql` only adds/recreates indexes. None of these break the currently live pre-PR-#109 Worker.

1. Apply pending migrations (`package.json:18`):
   ```bash
   npm run db:migrate:remote
   ```
   *(Runs `wrangler d1 migrations apply DB --remote --config wrangler.local.jsonc`.)*

**Verify after Phase 2.1:**
- [ ] `npx wrangler d1 migrations list DB --remote --config wrangler.local.jsonc` reports **no pending migrations**, with `0008_owner_login.sql` applied.
- [ ] Confirm both tables exist in production D1:
  ```bash
  npx wrangler d1 execute DB --remote --config wrangler.local.jsonc \
    --command "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('owner_sessions','login_limits') ORDER BY name;"
  ```
  Expected rows: `login_limits`, `owner_sessions`.
- [ ] Existing live Tact (still pre-PR-#109 behind Access) still loads boards normally.

---

### Phase 2.2 — Generate Verifier & Set Worker Secrets (Before Deploy)

**Why before deploy:** `owner(env)` (`apps/api/src/session.ts:17-22`) requires both a valid `OWNER_EMAIL` and an `OWNER_PASSWORD_HASH` matching `/^v1:([a-f0-9]{32}):([a-f0-9]{64})$/`. If the PR #109 Worker is deployed before `OWNER_PASSWORD_HASH` is stored, `POST /api/auth/login` immediately returns `503` (`"Login unavailable."`, `apps/api/src/session.ts:51`) and all other `/api/*` routes return `401`. Setting the secret while the old Worker is still running is harmless because the old Worker ignores it.

1. Generate a unique owner password in your password manager (at least **20 characters** and at most **512 UTF-8 bytes**; enforced by `scripts/owner-password.py:9-11` and `apps/api/src/session.ts:58`).
2. In a private terminal, run the local verifier generator (`scripts/owner-password.py:1-17`):
   ```bash
   python3 scripts/owner-password.py
   ```
   - Enter the password twice (hidden input via `getpass`; aborts if echo cannot be disabled).
   - Confirm stdout prints a single line matching `v1:<32-lowercase-hex>:<64-lowercase-hex>`.
3. Upload **only the printed verifier** as the encrypted Worker secret:
   ```bash
   npx wrangler secret put OWNER_PASSWORD_HASH --config wrangler.local.jsonc
   ```
   - Paste the `v1:...` string interactively at the prompt. Clear your clipboard afterward.
4. *(If enabling or rotating `/agents`)* Confirm `HELICON_TOKEN` is already set as a Worker secret (or set it now with `npx wrangler secret put HELICON_TOKEN --config wrangler.local.jsonc`).

**Verify after Phase 2.2:**
- [ ] List secret names (names only — never values):
  ```bash
  npx wrangler secret list --config wrangler.local.jsonc
  ```
  Confirm `OWNER_PASSWORD_HASH` is listed (and `HELICON_TOKEN` if `/agents` is enabled).
- [ ] Confirm `git status` shows no secret or local config files staged or untracked (`wrangler.local.jsonc` and `.dev.vars` are gitignored in `.gitignore:10-16`).

---

### Phase 2.3 — Deploy PR #109 Worker & Static Assets (Keep Access Enforced)

**Why Access stays on here:** While verifying the new login flow, Cloudflare Access continues protecting the hostname from external traffic. Even though Access injects `Cf-Access-Jwt-Assertion` / `Cf-Access-Authenticated-User-Email`, the new Worker ignores Access headers completely (`apps/api/src/auth.ts:22-58`), so you can test Tact's own login end-to-end safely behind Access.

1. Build `apps/web/dist` and publish the production Worker + Static Assets atomically (`package.json:20`):
   ```bash
   npm run deploy
   ```
   *(Runs `npm run build && wrangler deploy --config wrangler.local.jsonc`.)*

**Verify after Phase 2.3 (BEHIND Cloudflare Access — do NOT add Access Bypass yet):**
- [ ] **Deployment live:** `npx wrangler deployments list --config wrangler.local.jsonc` shows the new deployment version at the top.
- [ ] **Unauthenticated `/api/me` returns `401` (with Access passed, no `__Host-tact` cookie):**
  - Open `https://<tact-host>/` in a browser where you have authenticated through Cloudflare Access (valid `CF_Authorization` cookie) and have **no** `__Host-tact` cookie.
  - Open DevTools → Network tab and confirm:
    - `GET /` returns `200 OK` (SPA shell from Workers Static Assets with `_headers` security headers).
    - `GET /api/me` returns **`401 Unauthorized`** with JSON body `{"error":{"code":"UNAUTHORIZED","message":"Authentication required."}}` and response header `Cache-Control: private, no-store` (`apps/api/src/auth.ts:48`, `apps/api/src/index.ts:18-21, 36`).
    - Confirm Cloudflare Access headers did **not** auto-authenticate you.
    - Confirm the SPA catches `401` (`tact:unauthorized` at `apps/web/src/lib/api.ts:116` → `apps/web/src/App.tsx:715-718`) and renders the Tact **Sign in** screen (`apps/web/src/Login.tsx:22-58`).
- [ ] **Sign-in succeeds (`204`), sets `__Host-tact`, and preserves existing owner identity & boards:**
  - Submit the owner password in the Tact Sign in form *(uses 1 of 5 IP login attempts per 15 min)*.
  - In DevTools → Network tab, confirm `POST /api/auth/login` returns **`204 No Content`** with:
    - `Set-Cookie: __Host-tact=<64-hex>; Max-Age=43200; Path=/; HttpOnly; Secure; SameSite=Strict` (`apps/api/src/session.ts:8-10, 83-84`)
    - `Cache-Control: private, no-store`
  - Confirm the page reloads (`apps/web/src/Login.tsx:37`) and:
    - `GET /api/me` returns **`200 OK`** with your **existing** owner `id` and `email` (verify `id` matches the pre-deploy D1 `users` query — not a newly created empty user).
    - `GET /api/boards` returns **`200 OK`** and your existing boards appear.
    - Open a board, inspect a card, and confirm attachment download/preview still works if attachments exist.
  - Optional D1 confirmation:
    ```bash
    npx wrangler d1 execute DB --remote --config wrangler.local.jsonc \
      --command "SELECT count(*) AS active_sessions FROM owner_sessions;"
    ```
    Expected: `active_sessions >= 1`.
- [ ] **Agents page behind Access** *(if `/agents` is configured)*:
  - Navigate to `https://<tact-host>/agents` and confirm `GET /api/agents/overview` returns `200 OK` (full procedure in [Section 3](#3-confirming-the-agents-page-reaches-tact-in-production)).
- [ ] **Sign-out succeeds (`204`), clears cookie, and revokes the D1 session:**
  - Click **Sign out** in the sidebar footer (`apps/web/src/App.tsx:346`, `apps/web/src/Login.tsx:6-20`).
  - Confirm `POST /api/auth/logout` returns **`204 No Content`** with `Set-Cookie: __Host-tact=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict` (`apps/api/src/session.ts:87-96`).
  - Confirm the browser redirects to `/`, `GET /api/me` returns **`401 Unauthorized`**, and the **Sign in** screen appears.
  - Confirm `owner_sessions` count dropped back to `0` (if no other sessions exist) — proving server-side revocation, not just client cookie deletion.

> **STOP GATE:** If any check in Phase 2.3 fails, **do not add the Access Bypass policy**. Diagnose using the failure table below, or roll back the Worker while Access is still enforced:
> - `POST /api/auth/login` → **`503`** (`"Login unavailable."`, UI: `"Sign-in unavailable. Try again later."`): `OWNER_EMAIL` missing/invalid in `wrangler.local.jsonc` or `OWNER_PASSWORD_HASH` missing or not matching `v1:<32-hex>:<64-hex>` (`apps/api/src/session.ts:17-22, 50-51`).
> - `POST /api/auth/login` → **`500`** (`"Something went wrong."`, UI: `"Sign-in unavailable. Try again later."`): `0008_owner_login.sql` was not applied (`login_limits` / `owner_sessions` missing) or `DB` binding error (`apps/api/src/session.ts:63`, `apps/api/src/index.ts:68-71`).
> - `POST /api/auth/login` → **`401`** (`"Invalid password."`, UI: `"Incorrect password."`): password does not match `OWNER_PASSWORD_HASH` (note: counts toward the 5/15 min IP limit).
> - `POST /api/auth/login` → **`403`** (`"Invalid request."`): `Origin` header mismatch or `Content-Type` not `application/json` (`apps/api/src/session.ts:52-55`).
> - `GET /api/me` returns `200` but **0 boards appear**: `OWNER_EMAIL` did not match the existing `users.email` row in D1.

---

### Phase 2.4 — Add Scoped Cloudflare Access Bypass Policy & Re-Verify Directly

Proceed **only** after every checkbox in Phase 2.3 passed.

1. In **Cloudflare Zero Trust → Access controls → Applications**, open the Tact self-hosted application:
   - Add a **Bypass** policy scoped strictly to the **dedicated Tact hostname only** (do not use a wildcard hostname or affect other apps).
   - **Keep the existing Allow policy intact** (ordered below Bypass or temporarily disabled) so restoring the Access gate during rollback is a single reversible action.

**Verify after Phase 2.4 (outside Access — CLI + fresh Private/Incognito window):**

- [ ] **Direct unauthenticated CLI checks** (confirm requests reach the Tact Worker, not an Access redirect):
  ```bash
  # 1. /api/me returns 401 JSON directly from Tact (NOT a 302 to *.cloudflareaccess.com)
  curl -i "https://<tact-host>/api/me"

  # 2. Root SPA shell returns 200 HTML with static security headers
  curl -I "https://<tact-host>/"

  # 3. Spoofed Access headers are ignored and still return 401
  curl -i \
    -H "Cf-Access-Authenticated-User-Email: <owner-email>" \
    -H "Cf-Access-Jwt-Assertion: forged-token" \
    "https://<tact-host>/api/me"

  # 4. Cross-origin login POST is rejected with 403 before rate-limit reservation
  curl -i -X POST \
    -H "Origin: https://invalid.example" \
    -H "Content-Type: application/json" \
    -d '{"password":"unused"}' \
    "https://<tact-host>/api/auth/login"
  ```
  Verify each response:
  - `#1` and `#3`: HTTP **`401`**, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, body `{"error":{"code":"UNAUTHORIZED","message":"Authentication required."}}`, **no** `Set-Cookie` header.
  - `#2`: HTTP **`200`**, static security headers from `apps/web/public/_headers` (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Content-Security-Policy`).
  - `#4`: HTTP **`403`**, body `{"error":{"code":"FORBIDDEN","message":"Invalid request."}}` (`apps/api/src/session.ts:52-55`; does not consume a `login_limits` attempt).
- [ ] **Full browser flow in a brand-new Private/Incognito window** (no Access login prompt):
  1. Open `https://<tact-host>/` → confirm no Cloudflare Access prompt appears, `/api/me` returns `401`, and Tact's **Sign in** screen renders.
  2. Sign in with the owner password *(uses attempt 2 of 5 in the 15-min IP window)* → `POST /api/auth/login` returns `204` with `__Host-tact` cookie, page reloads, `/api/me` returns `200` with expected owner email, existing boards load.
  3. Confirm `/agents` reaches Tact and loads Helicon data (Section 3 below).
  4. Click **Sign out** → `POST /api/auth/logout` returns `204` (`Max-Age=0`), redirects to `/`, `/api/me` returns `401`, and the **Sign in** screen renders.
  5. Reload `/` while signed out → confirm you remain signed out (`401` on `/api/me`).
  6. Sign in once more for normal use *(attempt 3 of 5)*.

---

## 3. Confirming the Agents Page Reaches Tact in Production

### How `/agents` Routes Through Tact

1. Browser requests `https://<tact-host>/agents` → Workers Static Assets serves the SPA (`not_found_handling: "single-page-application"`, `wrangler.local.jsonc.example:9`), mounting `<Agents />` (`apps/web/src/App.tsx:724-731`, `apps/web/src/Agents.tsx`).
2. `<Agents />` calls `GET /api/agents/overview` (`apps/web/src/Agents.tsx:66-71`) → `run_worker_first: ["/api", "/api/*"]` invokes the Worker (`apps/api/src/index.ts:38, 51`).
3. `authMiddleware` (`apps/api/src/auth.ts:41-58`) → `sessionEmail()` (`apps/api/src/session.ts:30-38`) validates `__Host-tact` against `owner_sessions` in D1 and resolves `c.get('email')` = normalized `OWNER_EMAIL`.
4. `agents` middleware (`apps/api/src/routes/agents.ts:10-23`) checks that `HELICON_TOKEN` and `HELICON_OWNER_EMAIL` are non-blank (else `503`) and that `c.get('email') === HELICON_OWNER_EMAIL.trim().toLowerCase()` (else `403`).
5. Handler fetches `GET https://helicon.jakubrasken.com/overview` with `Authorization: Bearer <HELICON_TOKEN>`, `redirect: 'error'`, 10 s timeout, and 2 MiB max payload, then strips/validates the response through `OverviewSchema` (`apps/api/src/routes/agents.ts:25-66`, `packages/shared/src/agents.ts:1-58`).

### Verification Steps

- [ ] **Step A — Unauthenticated `/api/agents/overview` reaches Tact Worker and fails closed:**
  ```bash
  curl -i "https://<tact-host>/api/agents/overview"
  ```
  - Must return HTTP **`401`**, `Cache-Control: private, no-store`, Tact security headers, and `{"error":{"code":"UNAUTHORIZED","message":"Authentication required."}}` (not a `302` Access redirect or HTML page).
- [ ] **Step B — Unauthenticated browser visit to `/agents` prompts Tact Sign in:**
  - In a Private window with no `__Host-tact` cookie, open `https://<tact-host>/agents`.
  - Confirm `GET /api/agents/overview` returns `401`, dispatches `tact:unauthorized` (`apps/web/src/lib/api.ts:116`), and shows `<Login />`.
  - *(Note: signing in from `/agents` runs `window.location.reload()` at `apps/web/src/Login.tsx:37`, landing directly back on `/agents`.)*
- [ ] **Step C — Authenticated `/agents` reaches Tact and proxies Helicon end-to-end:**
  - While signed into Tact, navigate to `https://<tact-host>/agents` (via URL or the **Agents** sidebar link) with DevTools → Network tab open.
  - Confirm `GET /api/agents/overview` returns **`200 OK`** with `Cache-Control: private, no-store` and a JSON payload containing `generated_at`, `runners`, and `tasks`.
  - Confirm the page renders **Task board** (`Todo`, `Working`, `Ready-Approve`, `Shipped`) and **Crew** (`Reset times in Prague`) without an error alert or the `"Showing last snapshot · ... old"` banner (which appears on fetch error or snapshots older than 90 s; `apps/web/src/Agents.tsx:89, 113-118`).
  - Click **Refresh** (`apps/web/src/Agents.tsx:99-107`) and confirm a new `GET /api/agents/overview` request completes with **`200 OK`**.
  - **Do not click Approve** on a real `queued` task during smoke verification unless you intend to approve it (`POST /api/agents/tasks/:id/approve` forwards immediately after browser `confirm()`).

### Diagnosing `/agents` Responses (Tact vs. Access vs. Helicon)

> **UI masking warning:** `apps/web/src/lib/api.ts:24-39` (`publicMessages`) allows `'Agents access is restricted.'` (`403`) through to the UI, but **omits** `'Helicon is not configured.'` (`503`) and `'Cannot load Helicon overview.'` (`502`). In the browser UI, both `503` and `502` display the generic alert **`"Unable to reach Tact."`**. Always inspect the DevTools Network HTTP status and JSON body to distinguish Tact config errors from upstream Helicon errors.

| Observed Response on `GET /api/agents/overview` | Reached Tact Worker? | Meaning & Fix |
| --- | --- | --- |
| `302` to `*.cloudflareaccess.com` or Access HTML | **No** | Blocked by Cloudflare Access (Bypass not active or mis-scoped). |
| `401` `UNAUTHORIZED` (`"Authentication required."`) | **Yes** | Missing/expired `__Host-tact` cookie, or `OWNER_EMAIL` / `OWNER_PASSWORD_HASH` / `owner_sessions` misconfigured (`apps/api/src/auth.ts:48`, `apps/api/src/session.ts:30-38`). |
| `403` `FORBIDDEN` (`"Agents access is restricted."`) | **Yes** | Session valid, but `OWNER_EMAIL` does not match `HELICON_OWNER_EMAIL` (`apps/api/src/routes/agents.ts:19-21`). Align `HELICON_OWNER_EMAIL` with `OWNER_EMAIL` in `wrangler.local.jsonc` and redeploy. |
| `503` `INTERNAL_ERROR` (`"Helicon is not configured."`; UI shows `"Unable to reach Tact."`) | **Yes** | Session valid, but `HELICON_TOKEN` secret or `HELICON_OWNER_EMAIL` var is missing or blank (`apps/api/src/routes/agents.ts:11-17`). |
| `502` `INTERNAL_ERROR` (`"Cannot load Helicon overview."`; UI shows `"Unable to reach Tact."`) | **Yes** | Session valid and bindings present, but upstream `https://helicon.jakubrasken.com/overview` returned non-2xx, timed out (>10 s), exceeded 2 MiB, or failed `OverviewSchema` (`apps/api/src/routes/agents.ts:25-65`). Check `HELICON_TOKEN` validity and Helicon hub health. |
| `200` `{ generated_at, runners, tasks }` | **Yes** | End-to-end Tact auth + Helicon proxy healthy. |

---

## 4. Rollback Procedure

> **CRITICAL RULE:** **Restore the Cloudflare Access gate BEFORE rolling back the Worker.**
> Rolling back to the pre-PR-#109 Worker while Access Bypass is still active exposes the static SPA bundle publicly AND causes every `/api/*` call to return `401` (because the pre-PR-#109 Worker requires `Cf-Access-Jwt-Assertion`, which Cloudflare only injects when Access enforces an Allow policy).

### 4.1 Full Rollback to Pre-PR-#109 (Cloudflare Access Auth)

1. **Step R1 — Restore the Cloudflare Access gate FIRST:**
   - In **Cloudflare Zero Trust → Access controls → Applications → Tact**, remove or disable the **Bypass** policy so the original **Allow** policy (authorized email + One-time PIN) is enforced again on the Tact hostname.
   - **Verify R1 before touching the Worker:**
     ```bash
     curl -I "https://<tact-host>/api/me"
     curl -I "https://<tact-host>/"
     ```
     Both must return a **`302` redirect** to `https://<team>.cloudflareaccess.com/...` (NOT `200` SPA HTML or `401` Tact JSON).

2. **Step R2 — Roll back the Worker + Static Assets atomically:**
   - **Preferred (instant version rollback):**
     ```bash
     npx wrangler deployments list --config wrangler.local.jsonc
     npx wrangler rollback <pre-PR-109-version-id> --config wrangler.local.jsonc
     ```
     *(Atomically restores the previous Worker script, paired `apps/web/dist` Static Assets, and that version's `vars` including `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.)*
   - **Alternative (git checkout + redeploy):** Check out the last known-good pre-PR-#109 commit, confirm `wrangler.local.jsonc` still has `APP_ENV="production"`, `ACCESS_TEAM_DOMAIN`, and `ACCESS_AUD`, and run `npm run deploy`.

   - **Verify R2:**
     - Open `https://<tact-host>/` in a Private window → confirm Cloudflare Access prompts for One-time PIN.
     - Complete Access sign-in → confirm `GET /api/me` returns `200 OK` with your owner email, existing boards load, and `/agents` loads (if configured).

3. **Step R3 — Leave D1 schema intact (do NOT drop tables or restore backup for a code rollback):**
   - Wrangler D1 has no automatic down-migration, and **`0008_owner_login.sql` is purely additive** (`owner_sessions` and `login_limits` are untouched by the pre-PR-#109 Worker). Restoring the pre-deploy SQL backup or using D1 Time Travel would discard any board/card edits made since the backup.
   - Optional non-destructive cleanup of session/rate-limit rows:
     ```bash
     npx wrangler d1 execute DB --remote --config wrangler.local.jsonc \
       --command "DELETE FROM owner_sessions; DELETE FROM login_limits;"
     ```
   - `OWNER_PASSWORD_HASH` may remain safely unused as a Worker secret until you retry the rollout (or delete it with `npx wrangler secret delete OWNER_PASSWORD_HASH --config wrangler.local.jsonc`).

### 4.2 Targeted Recovery Without Full Rollback

- **Tripped `429 RATE_LIMITED` during rollout testing** (`Retry-After: 900`, UI: `"Too many attempts. Try again in 15 minutes."`; `apps/api/src/session.ts:64-68`):
  - Wait 15 minutes, **or** clear rate-limit counters in D1:
    ```bash
    npx wrangler d1 execute DB --remote --config wrangler.local.jsonc \
      --command "DELETE FROM login_limits;"
    ```
- **Rotate owner password or force-invalidate all active sessions:**
  - Generate a new verifier with `python3 scripts/owner-password.py` and run `npx wrangler secret put OWNER_PASSWORD_HASH --config wrangler.local.jsonc`. Because `digest()` hashes `[OWNER_EMAIL, OWNER_PASSWORD_HASH, token]` (`apps/api/src/session.ts:25-28`), rotating `OWNER_PASSWORD_HASH` immediately invalidates every existing row in `owner_sessions`.
  - To revoke sessions without rotating the password:
    ```bash
    npx wrangler d1 execute DB --remote --config wrangler.local.jsonc \
      --command "DELETE FROM owner_sessions;"
    ```

---

## 5. Post-Stabilization Cleanup (Optional, After Rollout Is Proven)

Only after PR #109 has run stably in production and rolling back to Cloudflare Access JWT auth is no longer needed:

- [ ] Remove unused `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` from `wrangler.local.jsonc` and redeploy.
- [ ] Keep `wrangler.local.jsonc` and backups private and gitignored.

---

## 6. Audit: Code vs. Existing Documentation & Config Mismatches

Verified directly against the current repository files (file-read audit only):

| File & Lines | What Docs / Config Currently Say | What Current Code Actually Does | Operational Impact |
| --- | --- | --- | --- |
| `docs/deployment.md:19, 36, 57, 67-93, 97-110, 128, 134` | Still describes production auth as Cloudflare Access JWT (`verifyAccessJwt()` using required `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`), stops migration inventory at `0001`–`0007`, omits `OWNER_EMAIL` / `OWNER_PASSWORD_HASH`, says `/api/agents/*` *"does not use `DB`"*, and omits restoring the Access gate before rollback. | `apps/api/src/auth.ts:22-58` and `apps/api/src/session.ts:17-38` use single-owner D1 sessions (`OWNER_EMAIL`, `OWNER_PASSWORD_HASH`, `0008_owner_login.sql`). `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are unread. In production, **every** `/api/*` route including `/api/agents/*` queries `owner_sessions` in `DB` via `sessionEmail()`. | Following `docs/deployment.md` alone would omit `OWNER_EMAIL`/`OWNER_PASSWORD_HASH` and cause a lockout or unsafe rollback. |
| `wrangler.local.jsonc.example:31-35` | Lists `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` under `vars`; omits `OWNER_EMAIL`, `HELICON_OWNER_EMAIL`, and notes for secrets `OWNER_PASSWORD_HASH` and `HELICON_TOKEN`. | `apps/api/src/session.ts:17-22` requires `OWNER_EMAIL` (var) and `OWNER_PASSWORD_HASH` (secret); `apps/api/src/routes/agents.ts:11-12` reads `HELICON_OWNER_EMAIL` and `HELICON_TOKEN`. `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are unused in `apps/api/src/`. | New setups copying `wrangler.local.jsonc.example` verbatim will miss `OWNER_EMAIL` and fail login with `503`. |
| `README.md:18, 178-206` | Step 3 still instructs setting `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, omits the exact `wrangler secret put OWNER_PASSWORD_HASH --config wrangler.local.jsonc` command, and Step 5 refers to an *"anonymous app request to `/api/me`"* behind Access without clarifying that the caller must pass Access (no `__Host-tact` cookie). | `apps/api/src/auth.ts` ignores `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` (only needed if rolling back to pre-PR-#109). Without an Access session behind Access, `curl /api/me` gets `302` from Access rather than `401` from Tact. | Can confuse operators testing `401` behind Access or configuring secrets. |
| `docs/api-reference.md:64-73, 88, 155, 166` | Error code table omits `RATE_LIMITED` (`429`); Route Overview table omits `POST /api/auth/login` and `POST /api/auth/logout`; §2 omits `503` (unconfigured login), `403` (`Origin`/`Content-Type`), `401` on unauthenticated logout, and that successful logins count toward the 5/15 min limit; claims `/api/agents/*` *"does not query D1"*. | `apps/api/src/index.ts:37-39` mounts `logout` after `authMiddleware`; `apps/api/src/session.ts:50-96` emits `503`, `403`, `400`, `429` (`RATE_LIMITED` + `Retry-After: 900`), `401`, `204` and queries `owner_sessions` in D1 on every non-dev `/api/*` call including `/api/agents/*`. | Operators need exact status codes (`503` vs `500` vs `403` vs `429`) to diagnose rollout issues. |
| `docs/data-model.md:9, 39-64, 394` | Lists 13 tables and migrations `0001`–`0007`; describes `authMiddleware` as Cloudflare Access RS256 JWT verification. | `apps/api/migrations/0008_owner_login.sql` and `apps/api/src/db/schema.ts:222-231` add tables `owner_sessions` and `login_limits` (15 tables total); `apps/api/src/auth.ts` uses `sessionEmail()`. | Outdated schema inventory for operators checking production tables. |
| `docs/roles-and-permissions.md:13, 21, 174` | Still describes `authMiddleware` as Cloudflare Access RS256 JWT verification and claims `/api/agents/*` does not query D1. | `apps/api/src/auth.ts` + `apps/api/src/session.ts` enforce single-owner D1 sessions across all non-dev `/api/*` routes (including `/api/agents/*`). | Stale auth architecture description. |
| `docs/testing.md:172` | Ranked Coverage Gap #1 still references Cloudflare Access RS256 JWKS verification in `apps/api/src/auth.ts`. | Access JWT verification was removed; owner session tests now live in `tests/api.test.ts:482-531`. | Stale test gap note. |
| `AGENTS.md:5-22` | Generic ship sequence (`npm test && npm run typecheck && npm run build` → `npm run db:migrate:remote` → `npm run deploy`) without secret setup or Access Bypass / rollback ordering. | PR #109 requires `0008_owner_login.sql` + `OWNER_EMAIL` + `OWNER_PASSWORD_HASH` before deploy, behind-Access verification before Bypass, and restoring Access before rollback. | Generic ship flow is insufficient for this auth cutover. |
| `apps/api/src/env.ts:6-7` | Still declares `ACCESS_TEAM_DOMAIN?: string` and `ACCESS_AUD?: string` on `AuthEnv`. | Never read anywhere in `apps/api/src/`. | Benign dead type fields; keep values in `wrangler.local.jsonc` only until rollback window closes. |
| `apps/web/src/lib/api.ts:24-39` vs `apps/api/src/routes/agents.ts:14-16, 62-65` | `publicMessages` allowlists `'Agents access is restricted.'` (`403`) but omits `'Helicon is not configured.'` (`503`) and `'Cannot load Helicon overview.'` (`502`). | Browser UI on `/agents` displays `"Unable to reach Tact."` for both `503` (missing bindings) and `502` (upstream Helicon error). | Operators must inspect DevTools Network status/JSON (or `curl`) to distinguish Tact config vs. Helicon hub failures. |
| `apps/api/src/session.ts:61-68` vs `README.md:206` | `README.md` does not warn that successful logins consume the rate-limit window. | `reserve()` increments `ip:<ip>` (limit `5`) and `owner` (limit `30`) per 900 s **before** checking the password. | Repeated sign-in/sign-out verification (>5 times from one IP in 15 min) triggers `429 RATE_LIMITED` even with the right password. |
| `package.json:19` | `"deploy:dry-run"` runs `npm run build && wrangler deploy --dry-run` (without `--config wrangler.local.jsonc`). | Validates dev `wrangler.jsonc`, not production `wrangler.local.jsonc`. | Use `npm run build && npx wrangler deploy --dry-run --config wrangler.local.jsonc` for pre-deploy validation. |
