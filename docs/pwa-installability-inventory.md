# Tact PWA Installability & Offline Shell Inventory

Code-verified inventory of Tact's Progressive Web App (PWA) installability, static assets, caching/update behaviour, Cloudflare Access interaction, and offline reality across `apps/web/`, `apps/api/`, `wrangler.jsonc`, and `wrangler.local.jsonc.example`.

**Related docs (not repeated here):**
- Frontend loading, empty, error, stale/offline UI states, and mutation feedback: [docs/frontend-states.md](frontend-states.md)
- Responsive layout, viewport/safe-area CSS, iOS Safari quirks, and touch interactions: [docs/mobile-touch-inventory.md](mobile-touch-inventory.md)
- Notifications and Web Push absence: [docs/notifications-inventory.md](notifications-inventory.md)
- Keyboard shortcuts: [docs/keyboard-shortcuts.md](keyboard-shortcuts.md)
- Data freshness, cache lifetimes, and concurrent-edit collisions: [docs/board-freshness-conflicts.md](board-freshness-conflicts.md)
- Workers Static Assets build and production deploy pipeline: [docs/deployment.md](deployment.md)

---

## Executive Verdict

- **Not installable as a PWA on any platform today.** Tact ships **no Web App Manifest**, **no raster PNG icons** (`192×192`, `512×512`, `apple-touch-icon`), **no `theme-color` or iOS standalone meta tags**, and **no Service Worker**.
- **Cloudflare Access is a latent installability blocker even after adding a manifest.** Production gates the entire subdomain behind Cloudflare Access (`README.md`, `apps/api/src/auth.ts`). Because browsers fetch `<link rel="manifest">` **without credentials by default**, a manifest without `crossorigin="use-credentials"` (and/or an Access bypass rule for static PWA metadata) will `302`-redirect to `*.cloudflareaccess.com` and fail parsing.
- **No stale-shell pinning today, and zero offline persistence.** Without a Service Worker, reloads always revalidate fresh `index.html`, and cold offline launches render nothing (browser offline page). Mid-session offline drops keep only the currently open board/overview/agents view in RAM; switching boards or opening any card fails immediately (`gcTime: 0`), and all offline mutations fail immediately without queueing (`networkMode: 'always'`).
- **Cheapest path to home-screen installability:** Generate PNG icons from `apps/web/public/tact.svg`, add `manifest.webmanifest`, and add `<head>` links/meta tags (with `crossorigin="use-credentials"`). Adding a Service Worker or offline data/mutation caching is a separate product decision for Jakub.

---

## 1. What Exists Today (Code & Asset Audit)

### 1.1 Web App Manifest

- **Status: Absent.**
- **Verified evidence:**
  - `apps/web/index.html` (25 lines) contains no `<link rel="manifest" ...>` tag.
  - `apps/web/public/` contains only `_headers`, `tact.svg`, and `backdrop.jpg` (also confirmed in [docs/deployment.md §1](deployment.md#1-deployment-architecture--web-assets) and [docs/notifications-inventory.md §1](notifications-inventory.md#1-existing-notification--alerting-machinery-verified-audit)). No `manifest.webmanifest`, `manifest.json`, or `site.webmanifest` exists.
  - `apps/web/vite.config.ts` loads only `@vitejs/plugin-react` (no `vite-plugin-pwa` or manifest generator).
- **Manifest fields present:** None.
- **Manifest fields missing (required/recommended for installability):** `id`, `name`, `short_name`, `start_url`, `scope`, `display` (`"standalone"`), `background_color` (`#0e0e10`), `theme_color` (`#0e0e10`), and `icons` (`192×192` and `512×512` PNGs in both `any` and `maskable` variants).

### 1.2 Icons & Static Graphics

| Asset / Tag | Status | Verified Code & Asset Evidence |
| --- | --- | --- |
| **SVG favicon** | **Present** | `apps/web/public/tact.svg` (`viewBox="0 0 32 32"`), linked via `<link rel="icon" href="/tact.svg" type="image/svg+xml" />` (`apps/web/index.html:8`) and rendered in the sidebar rail (`apps/web/src/components/Sidebar.tsx:89`). |
| **PNG icons (`192×192`, `512×512`)** | **Missing** | No `.png` or `.ico` files exist in `apps/web/public/`. Chrome installability rejects SVG-only icon sets. |
| **Maskable icons (`purpose: "maskable"`)** | **Missing** | `apps/web/public/tact.svg` draws `<rect width="32" height="32" rx="9" fill="#F5F5F7"/>` (transparent rounded corners) with three `#111114` bars at `x: 8.5..23.5`, `y: 9..23`. Good news: the three bars sit within radius `10.26` of center `(16, 16)`, well inside the `80%` maskable safe circle (radius `12.8`). Only the outer `rx="9"` transparent corners must be removed (`rx="0"` full-bleed ground) when exporting maskable PNGs. |
| **Apple Touch Icon (`180×180` PNG)** | **Missing** | No `<link rel="apple-touch-icon" ...>` in `apps/web/index.html` and no `/apple-touch-icon.png` in `apps/web/public/`. Like maskable icons, an `apple-touch-icon` must be an opaque square (`rx="0"`) so iOS applies its own squircle mask without rendering black corner wedges. |
| **Other static assets** | **Present** | `apps/web/public/backdrop.jpg` (sidebar photo, preloaded in `apps/web/index.html:9`) and `apps/web/public/_headers`. |

### 1.3 Meta Tags (`viewport`, `theme-color`, `color-scheme`, iOS standalone)

Verified against `apps/web/index.html:1-25` and `apps/web/src/styles/tokens.css:1-15`:

| Tag | Current State in `apps/web/index.html` | Assessment |
| --- | --- | --- |
| `<meta name="viewport">` | `width=device-width, initial-scale=1` (line 5) | Present and zoom-safe. Omits `viewport-fit=cover` (see [docs/mobile-touch-inventory.md §3.1](mobile-touch-inventory.md#31-viewport-meta--zoom-behaviour) for safe-area CSS status). |
| `<meta name="color-scheme">` | `dark` (line 6; mirrored in `tokens.css:2`) | Present. |
| `<title>` | `Tact` (line 7), dynamically overwritten to `${board?.title ?? 'Overview'} · Tact` (`apps/web/src/App.tsx:180`) or `Agents · Tact` (`apps/web/src/Agents.tsx:64`) | Because no manifest `short_name` or `apple-mobile-web-app-title` exists, manual home-screen saves inherit the active board title (`"<Board> · Tact"`). |
| `<meta name="theme-color">` | **Missing** | Browser chrome, Android task switcher, and desktop PWA titlebar do not tint to Tact's canvas ground (`--bg-canvas: #0e0e10` in `apps/web/src/styles/tokens.css:9`, `DESIGN.md` §2.1). |
| `<meta name="apple-mobile-web-app-capable">` / `<meta name="mobile-web-app-capable">` | **Missing** | Needed alongside/before manifest standalone support on older iOS Safari; absent today. |
| `<meta name="apple-mobile-web-app-status-bar-style">` | **Missing** | Controls iOS standalone status bar tint (`black` or `black-translucent`). |
| `<meta name="apple-mobile-web-app-title">` | **Missing** | Prevents verbose `"Overview · Tact"` home-screen labels on iOS. |

### 1.4 Service Worker, HTTP Caching & Build Update Behaviour

- **Service Worker registration:** **None.**
  - Zero `navigator.serviceWorker` calls in `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, or any other file in `apps/web/src/`.
  - No `sw.js` / `service-worker.js` in `apps/web/public/`.
  - No `vite-plugin-pwa` or `workbox-*` packages in `package.json` or `apps/web/package.json`; `apps/web/vite.config.ts` uses only `react()`.
- **HTTP caching strategy per asset type today:**
  - **API JSON & errors (`/api/*`):** `Cache-Control: private, no-store` set globally by middleware and `app.onError` in `apps/api/src/index.ts:17-20,34,65`. Never cached by browser HTTP cache or CDN.
  - **Attachment downloads & image previews (`/api/attachments/:id/{download,preview}`):** `Cache-Control: private, no-store` set explicitly on raw `Response` objects (`apps/api/src/routes/attachments.ts:199,233`).
  - **Static SPA assets (`apps/web/dist`):** Served by Cloudflare Workers Static Assets (`wrangler.jsonc:7-11`, `not_found_handling: "single-page-application"`, `run_worker_first: ["/api", "/api/*"]`). `apps/web/public/_headers` declares only the 4 security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Content-Security-Policy`) and no custom `Cache-Control` rules. Vite emits content-hashed JS/CSS/font bundles (`@fontsource-variable/inter` bundled via `apps/web/src/styles/global.css:1`) alongside unhashed `index.html`, `tact.svg`, and `backdrop.jpg`, relying on Workers Static Assets' default ETag revalidation.
- **Update behaviour — can a stale shell pin Jakub to an old build?**
  - **Today (no Service Worker): No persistent pinning.** Reloading the page revalidates `index.html` against Workers Static Assets and fetches the new deploy's hashed JS/CSS chunks immediately.
  - **Minor mid-session lazy-chunk caveat (exists today):** `App.tsx:58-60` and `Sections.tsx:21` dynamically import `Agents`, `CardDialog`, `BoardCanvas`, and `react-markdown` via `React.lazy`. If a tab stays open across an `npm run deploy` and then opens a lazy chunk that had not yet been downloaded, the old hashed chunk URL will fail to load; `<Recovery>` (`apps/web/src/Recovery.tsx:60-66`) catches the error and offers a **Reload** button (`window.location.reload()`), which cleanly loads the new build.
  - **Future risk if a Service Worker is introduced:** A cache-first SW without proper `index.html` revalidation or precaching of all lazy chunks *can* pin an installed PWA window to an old build (or throw chunk-mismatch errors after a deploy). Note also that `tests/security-headers.test.ts:12-19` reads `apps/web/public/_headers` assuming `/*` is the first line; any future `/sw.js` or `/manifest.webmanifest` header rule block added to `_headers` must keep `/*` first (and keep `Cache-Control: no-cache` on `/sw.js`).

### 1.5 HTTPS & Cloudflare Access Interaction

- **HTTPS (secure context):** **Satisfied.**
  - Production deploys exclusively on a Cloudflare Custom Domain (`routes[].custom_domain: true`, `workers_dev: false`, `preview_urls: false` in `wrangler.local.jsonc.example:6-17`), where Cloudflare provisions TLS automatically (`README.md` §Deploy step 3).
  - Local dev (`http://localhost:5173`, `http://127.0.0.1:8787`) is a browser-trusted loopback origin.
- **Cloudflare Access gating (`README.md` §Deploy steps 2 & 5, `apps/api/src/auth.ts:36-83`):**
  - Production uses a **whole-subdomain** Cloudflare Access application (`tact.example.com`, no path exclusions) with Email One-Time PIN login. `README.md` step 5 confirms that both `/` and `/api/me` redirect to Access or deny unauthenticated requests.
  - The Worker validates `Cf-Access-Jwt-Assertion` and `Cf-Access-Authenticated-User-Email` on `/api/*` (`apps/api/src/auth.ts:36-65`), returning JSON `401` on failure.
- **Four concrete ways Access interacts with PWA install and standalone launch:**
  1. **Manifest fetch breaks behind Access without `crossorigin="use-credentials"`:** Per the Fetch/HTML specification, `<link rel="manifest">` sends requests **without cookies** (`credentials: "omit"`) unless `crossorigin="use-credentials"` is set. Without it (and without an Access bypass rule), Cloudflare Access intercepts `/manifest.webmanifest` with a cross-origin `302` redirect to `https://<team>.cloudflareaccess.com/cdn-cgi/access/login/...`, breaking manifest parsing and blocking installability even when Jakub is signed in.
  2. **OS/platform icon fetchers vs. cookie-gated icons:** Even with `crossorigin="use-credentials"` on `<link rel="manifest">`, mobile OS icon fetchers (such as iOS home-screen bookmarking or background icon refreshes) may request icon URLs without sending the browser's `CF_Authorization` cookie if the icon is not already in the active browser session cache, causing fallback icons unless static icon paths are bypassed in Access.
  3. **Standalone PWA session-expiry trap (no browser reload bar):**
     - When `CF_Authorization` expires mid-session, `requestPage()` (`apps/web/src/lib/api.ts:97-118`) calls `fetch('/api' + path)` with default `redirect: 'follow'`. If Cloudflare Access responds to `/api/*` with a cross-origin `302` redirect to `*.cloudflareaccess.com` (lacking CORS headers), `fetch()` rejects with a network/CORS error that `requestPage()` maps to **`TypeError('Unable to reach Tact.')`** — indistinguishable from being offline.
     - Even when `/api/*` returns `401` (`AccessError: "Sign in again. Copy any unsaved text before reloading."`), the Workspace `failure` screen's **Retry** button (`apps/web/src/App.tsx:379-388`) calls `client.refetchQueries({ type: 'active' })` rather than `window.location.reload()` (also noted in [docs/frontend-states.md §2.1 & §5.2 #8](frontend-states.md#52-behaviour-changes-cheapest-first)). In a **standalone installed PWA** (where the browser address bar and reload button are hidden, and `body { overflow: hidden }` in `apps/web/src/styles/global.css:30` blocks pull-to-refresh), Jakub has **no UI control to trigger the top-level navigation reload** required to complete Access login and must force-quit/relaunch the app.
     - In addition, iOS standalone PWAs navigating to out-of-scope `*.cloudflareaccess.com` open an in-app browser sheet; Email OTP login requires switching to Mail for the 6-digit code, which on iOS can drop or restart the login flow if iOS suspends the PWA background process.
  4. **Offline launch & future SW updates behind Access:**
     - Today (no SW), launching offline hits the network and fails before reaching Access or the Worker.
     - With a future SW, cached shell assets can boot offline without contacting Access, and API calls fail cleanly offline; however, once `CF_Authorization` expires, automatic browser checks for `/sw.js` receive a `302` redirect to Access, which the Service Worker spec rejects (keeping the old SW active until a top-level re-auth succeeds).

---

## 2. Installability Verdict by Platform

| Platform | Verdict | Passing Criteria (Code Evidence) | Failing Criteria & Exact Blocker |
| --- | --- | --- | --- |
| **Android Chrome** | **Blocked** *(shortcut bookmark only; no WebAPK / "Install app")* | HTTPS via Custom Domain (`wrangler.local.jsonc.example:12-17`); valid responsive viewport (`apps/web/index.html:5`). *(Modern Chrome 108+ no longer requires a SW `fetch` handler strictly for installability, though offline launch still requires one.)* | 1. **No Web App Manifest** (`apps/web/index.html`, `apps/web/public/`).<br>2. **No `192×192` or `512×512` PNG icons** (`apps/web/public/tact.svg` is SVG-only; Chrome installability requires raster PNG/WebP icons; no `maskable` variant).<br>3. **No `display: "standalone"` / `start_url` / `name` / `short_name`.**<br>4. **Latent blocker:** Whole-subdomain Cloudflare Access requires `crossorigin="use-credentials"` on `<link rel="manifest">` (and/or Access bypass for manifest/icons). |
| **iOS Safari** | **Blocked from standalone PWA** *(Share → "Add to Home Screen" opens a regular Safari tab with screenshot/generic icon)* | HTTPS via Custom Domain; zoom-safe viewport (`apps/web/index.html:5`); dark `color-scheme` (`apps/web/index.html:6`). | 1. **No standalone mode declaration** — neither `<link rel="manifest">` (`display: "standalone"`) nor `<meta name="apple-mobile-web-app-capable" content="yes">` exists (`apps/web/index.html`).<br>2. **No `apple-touch-icon`** (`180×180` opaque PNG) — Safari ignores SVG favicons for home-screen icons.<br>3. **No `apple-mobile-web-app-title` / `short_name`**, `theme-color`, or `apple-mobile-web-app-status-bar-style` (home-screen name defaults to active `<title>` such as `"<Board> · Tact"`).<br>4. **Latent blockers:** Whole-subdomain Access `302` on uncredentialed manifest/icon fetches; standalone iOS reload gap on session expiry (§1.5); safe-area insets unconfigured if `viewport-fit=cover` is enabled ([docs/mobile-touch-inventory.md §3.1](mobile-touch-inventory.md#31-viewport-meta--zoom-behaviour)). |
| **Desktop Chrome** *(macOS / Windows / Linux)* | **Blocked from standard PWA install** *(no omnibox install icon, no `beforeinstallprompt`; only manual Chrome menu → "Cast, save, and share → Install page as app…" universal wrapper)* | HTTPS via Custom Domain (or `localhost` in dev); valid SPA HTML/SVG favicon (`apps/web/index.html:8`). | 1. **No Web App Manifest** (`apps/web/index.html`, `apps/web/public/`).<br>2. **No `192×192` / `512×512` PNG icons** or `display: "standalone"` / `start_url: "/"` (manual "Install page as app" locks onto whichever board URL was open and uses current `<title>`).<br>3. **No `theme_color` / `<meta name="theme-color">`** (window titlebar does not match `#0e0e10`).<br>4. **Latent blocker:** Whole-subdomain Access requires `crossorigin="use-credentials"` on `<link rel="manifest">`. |

---

## 3. Offline Behaviour Reality Check (Code Evidence)

For per-view UI error/toast states and stale-tab details, see [docs/frontend-states.md](frontend-states.md) and [docs/board-freshness-conflicts.md](board-freshness-conflicts.md). Below is the offline-specific execution reality verified directly from code.

### 3.1 What Renders With No Network

| Scenario | What Actually Renders | Code Evidence |
| --- | --- | --- |
| **Cold launch, hard reload, or opening from home screen while offline** | **Nothing** (browser's built-in offline error page). | No Service Worker or Cache Storage (`apps/web/vite.config.ts`, `apps/web/src/main.tsx`, `apps/web/public/`). |
| **Network drops while a board is already open** | **In-memory cached board stays rendered**; local tab switches (Board/Table/Calendar), `FilterMenu` filters, and `Preferences` switches keep working. Refocusing the window triggers a failing refetch (`"Couldn’t refresh. Unable to reach Tact."`) while keeping the board visible. | `boards` & `current` stay in TanStack Query RAM (`apps/web/src/App.tsx:110-120,161-166`); `Preferences.tsx` writes only to DOM + `localStorage` (`tact.glass`, `tact.focus`). |
| **Navigating to another board (or returning to a previously visited board) while offline** | **Inline error screen** (`"Unable to reach Tact."` + `Retry`) replacing the workspace pane. | `['board', boardId]` sets **`gcTime: 0`** (`apps/web/src/App.tsx:118`), evicting board data immediately on unmount; `networkMode: 'always'` (`apps/web/src/lib/api.ts:12`) fires `fetch` immediately and fails. |
| **Opening any card detail while offline** | **Dialog opens to error state** (bare `Retry` button + error toast; dismissing toast closes dialog). Cached board `Card` summary is **not** shown. | `['card', summary.id]` sets **`gcTime: 0`** (`apps/web/src/card/CardDialog.tsx:287`); `CardDialog.tsx:562-598` renders only `Retry`/toast when `detail.data` is absent. |
| **Opening Search, Archive, or Share while offline** | **Immediate failure** (`"Unable to reach Tact."`). | `Search.tsx:28`, `ArchiveDrawer.tsx:29,238`, and `Share.tsx:31` all set `gcTime: 0` (and `Share` refetches on mount). |
| **Undecoded card covers / attachments while offline** | **Broken/empty image or failed download.** | `/api/attachments/:id/{preview,download}` send `Cache-Control: private, no-store` (`apps/api/src/routes/attachments.ts:199,233`); card covers use `loading="lazy"` (`apps/web/src/board/BoardCanvas.tsx:669`). |
| **Opening an uncached lazy chunk while offline** (`BoardCanvas`, `CardDialog`, `Agents`, `react-markdown`) | **ErrorBoundary crash screen** (`"Tact couldn’t display this page."` + `Reload`, which then hits the browser offline page). | `React.lazy` in `apps/web/src/App.tsx:58-60` & `apps/web/src/card/Sections.tsx:21`, caught by `Recovery` (`apps/web/src/Recovery.tsx:60-66`). |
| **`/agents` while already open and offline** | **Last in-memory snapshot stays visible**, banner flags `"Showing last snapshot · {age} old"`, runner/quota bars dim, and **Approve** is disabled. | `apps/web/src/Agents.tsx:92-182` (`offline = query.isError \|\| time - query.dataUpdatedAt > 90000`). |
| **Persisted browser storage across reloads** | **Zero board/card data.** Only `tact.glass` and `tact.focus` strings in `localStorage`. | `apps/web/index.html:12-16`, `apps/web/src/components/Preferences.tsx:5-49`. No `IndexedDB`, no `@tanstack/react-query-persist-client`. |

### 3.2 What Happens to Mutations Made Offline

- **Short answer: Immediate error, never queued.**
- **Why:** `apps/web/src/lib/api.ts:7-16` sets `networkMode: 'always'` and `retry: false` on the shared `QueryClient` for both queries and mutations. This explicitly disables TanStack Query's default offline pause-and-replay queue — every mutation calls `fetch()` immediately even when `navigator.onLine === false`, rejects with `TypeError('Unable to reach Tact.')`, and is never replayed when connectivity returns.
- **Per-action outcome:**
  - **Drag/drop & `Alt + Arrow` reorders (`apps/web/src/board/move.ts:19-36`):** Optimistic projection rolls back to `snapshot.board` on `TypeError`, displays the 5 s error toast, skips invalidation, and **drops the move** (user must redo it online).
  - **Text-input forms** (`Composer`, `Editor.tsx`, `CardDialog` Title / Description / Comments / Checklist item / Label / Copy card, `Share` invite): Fail immediately with `"Unable to reach Tact."`. Unsaved text stays in **in-memory React state** (and `useRecoveryDraft` in `apps/web/src/Recovery.tsx:10-18` for crash copy-out only — explicitly *"Never persist it across sessions"*), so it can be retried manually once online, but is **lost** if the dialog is closed or the page/PWA reloads.
  - **One-click toggles & bulk actions** (`quickComplete`, `starMutation`, `ListMenu` ops, checklist checkboxes, label/member toggles, cover changes, archive/delete/restore): Fail immediately with `"Unable to reach Tact."` and are **dropped** without altering UI state.
  - **`/agents` Approve (`apps/web/src/Agents.tsx:174`):** Disabled once `offline` trips; if clicked before the next poll detects offline, fails immediately and never retries.
  - **`Preferences` (`Clear glass`, `Focus mode`):** Client-only (`localStorage`), so they work offline.

### 3.3 Risk of a Service Worker Serving Stale API Data as Fresh

- **Risk today: None** — there is no Service Worker, and every `/api/*` endpoint sets `Cache-Control: private, no-store` (`apps/api/src/index.ts:18`, `apps/api/src/routes/attachments.ts:199,233`).
- **Risk if a Service Worker is added later (critical pitfalls):** Cache Storage in a Service Worker **ignores `Cache-Control: private, no-store`** unless the SW explicitly excludes `/api/*`. Any runtime caching rule (e.g., Workbox `StaleWhileRevalidate` or `NetworkFirst`) covering `/api/*` would create five severe bugs in Tact:
  1. **Silent stale board/card data:** Workspace and `CardDialog` have no offline/cached-timestamp indicator, so stale API responses look live and amplify silent LWW overwrites once edits resume ([docs/board-freshness-conflicts.md §2.2](board-freshness-conflicts.md#22-stale-tab--agent-collision-scenarios)).
  2. **Broken `/agents` approval safety guard:** `apps/web/src/Agents.tsx:92` computes `offline` from `time - query.dataUpdatedAt > 90000` (browser fetch time), **not** `data.generated_at`. A SW returning a cached `200 OK` `/api/agents/overview` would reset `dataUpdatedAt = Date.now()` and **re-enable `Approve` buttons on an arbitrarily stale Helicon queue**.
  3. **Torn multi-page `X-Next-Offset` reads:** `api()` (`apps/web/src/lib/api.ts:76-89`) reassembles sequential pages (`offset=0`, `offset=250`, ...); mixing cached and live pages can duplicate or drop cards/comments.
  4. **Revoked-access & attachment data leaks:** Caching `/api/*` or `/api/attachments/*` bypasses `private, no-store`, leaving private board data and R2 images readable offline after board membership removal or Cloudflare Access session revocation.
  5. **Access `302` HTML cache poisoning:** Caching non-JSON or redirected responses could persist a Cloudflare Access login page under an app/API cache key.
- **Invariant for any future SW:** Treat `/api/*` strictly as **`NetworkOnly`** (never cache `/api/*` in a Service Worker).

---

## 4. Ranked Gaps to Close (Cheapest First)

No behaviour changes are made in this document. Mechanical installability work is separated from product, security, and architecture decisions for Jakub.

### 4.1 Green Mechanical Work (Cheapest First, No Product Trade-Offs)

Completing **G1–G4** makes Tact installable as a standalone home-screen/desktop app on Android Chrome, iOS Safari, and Desktop Chrome with zero Service Worker complexity and zero risk of stale-shell or stale-API pinning.

| Rank | Gap | Target File(s) | Exact Mechanical Scope |
| --- | --- | --- | --- |
| **G1** | **Generate raster PNG icon set from existing `tact.svg`** | `apps/web/public/tact.svg` → `apps/web/public/icons/` (or `apps/web/public/`) | Export `icon-192.png` and `icon-512.png` (`purpose: "any"`), full-bleed `rx="0"` `icon-192-maskable.png` and `icon-512-maskable.png` (`purpose: "maskable"` — bars already fit inside the 80% safe circle), and opaque `rx="0"` `apple-touch-icon.png` (`180×180`). Keep `tact.svg` as `<link rel="icon" type="image/svg+xml">`. |
| **G2** | **Add Web App Manifest & link with credentials** | `apps/web/public/manifest.webmanifest`, `apps/web/index.html` | Add `manifest.webmanifest` (`id: "/"`, `name: "Tact"`, `short_name: "Tact"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, `background_color: "#0e0e10"`, `theme_color: "#0e0e10"`, PNG `icons`). Link in `apps/web/index.html` with **`crossorigin="use-credentials"`** so browser manifest fetches include the Cloudflare Access `CF_Authorization` cookie. Vite automatically copies `apps/web/public/` into `apps/web/dist/` for Workers Static Assets. |
| **G3** | **Add PWA & iOS `<head>` meta/link tags** | `apps/web/index.html` | Add `<meta name="theme-color" content="#0e0e10" />`, `<link rel="apple-touch-icon" sizes="180x180" href="..." />`, `<meta name="apple-mobile-web-app-capable" content="yes" />`, `<meta name="mobile-web-app-capable" content="yes" />`, `<meta name="apple-mobile-web-app-title" content="Tact" />`, and `<meta name="apple-mobile-web-app-status-bar-style" content="black" />` (safe immediately without `viewport-fit=cover`). |
| **G4** | **Add static regression test for manifest, icons & HTML tags** | `tests/` (new test or extend static contract tests) | Parse `apps/web/public/manifest.webmanifest`, assert required installability fields and `192×192`/`512×512` PNG entries, verify every referenced icon file exists in `apps/web/public/`, and assert `apps/web/index.html` includes `rel="manifest"` with `crossorigin="use-credentials"`, `theme-color`, and `apple-touch-icon`. *(Preserve `/*` as the first line in `apps/web/public/_headers` per `tests/security-headers.test.ts`.)* |

### 4.2 Decisions for Jakub (Cheapest First)

| Rank | Decision | Target Area / File(s) | Options & Trade-Offs |
| --- | --- | --- | --- |
| **P1** | **Standalone PWA recovery on Cloudflare Access session expiry** *(high priority if installing on phone/desktop)* | `apps/web/src/App.tsx`, `apps/web/src/lib/api.ts` | Standalone windows have no address bar or reload button, so `failure`'s `Retry` (`refetchQueries`) cannot trigger Access login on `401`, and Access `302` redirects on `fetch('/api/*')` look identical to offline `TypeError`s. Decide whether to: (a) make `401` `AccessError` trigger `window.location.reload()` (or add a **Reload** button alongside **Retry**, overlapping [docs/frontend-states.md §5.2 #8](frontend-states.md#52-behaviour-changes-cheapest-first)), and (b) probe `redirect: 'manual'` (`opaqueredirect`) on `/api/*` fetches to distinguish an Access login redirect from being offline. |
| **P2** | **Cloudflare Access bypass rule for static PWA metadata** | Cloudflare Zero Trust Access dashboard (outside repo; document in `README.md`) | `crossorigin="use-credentials"` covers authenticated browser manifest fetches, but OS-level icon fetchers can still hit `302` redirects when cookies aren't attached. Decide between keeping whole-subdomain Access strict (test on real iOS + Android after G1–G3) vs. adding a narrow Access **Bypass** policy strictly for `/manifest.webmanifest`, `/tact.svg`, and `/icons/*` (exposes only app name `"Tact"` and icon; `/` and `/api/*` stay gated). |
| **P3** | **Home-screen icon palette & iOS translucent status bar** | `apps/web/public/tact.svg` / icons, `apps/web/index.html`, mobile CSS | Decide whether home-screen PNGs keep the light `#F5F5F7` ground with `#111114` bars (`tact.svg` today) or invert to dark `#0E0E10` with `#F5F5F7` bars. For iOS standalone status bar, decide between `black` (works immediately) vs. `black-translucent` + `viewport-fit=cover` (requires the `env(safe-area-inset-*)` padding from [docs/mobile-touch-inventory.md §4.1 #6](mobile-touch-inventory.md#41-green-mechanical-css--component-fixes-no-product-trade-offs)). |
| **P4** | **No Service Worker vs. shell-only Service Worker** | `apps/web/vite.config.ts`, `apps/web/package.json`, `apps/web/src/main.tsx`, `apps/web/public/_headers` | **No SW (cheapest, recommended baseline):** Full installability via G1–G3 with zero stale-shell risk, zero `vite-plugin-pwa`/Workbox maintenance, and no Access-redirect SW update edge cases.<br>**Shell-only SW (`NetworkOnly` for `/api/*`):** Precaches `index.html`, all Vite bundles (including lazy chunks), and static assets so cold offline launch renders Tact chrome + error state instead of the browser offline page; requires careful update strategy (prompt-to-reload or controlled `skipWaiting`, `Cache-Control: no-cache` on `/sw.js`) so deploys never pin Jakub to an old build. |
| **P5** | **Offline read-only board caching (IndexedDB)** | `apps/web/src/lib/api.ts`, `apps/web/src/App.tsx`, `apps/web/src/card/CardDialog.tsx` | Today `current` and `card` use `gcTime: 0` and `/api/*` is `private, no-store`. Adding offline read access (e.g., `@tanstack/react-query-persist-client` + IndexedDB) is a product/security trade-off requiring: explicit `"Offline · cached snapshot"` banner, hard exclusion of `/api/agents/*` (to protect Helicon `Approve` guards), cache purge on `401`/user change, and deciding whether private board data should sit unencrypted in IndexedDB on device. |
| **P6** | **Offline mutation queueing (outbox & conflict sync)** | `apps/web/src/lib/api.ts`, `apps/web/src/board/move.ts`, `apps/web/src/card/`, `apps/api/` | **Product decision, not a mechanical fix.** Replacing `networkMode: 'always'` with durable offline write queueing requires an IndexedDB mutation outbox, temp-ID remapping for offline-created cards/lists/comments, conflict UX for stale `PATCH /move` neighbor `409`s and `expectedUpdatedAt` collisions ([docs/board-freshness-conflicts.md §4.2 P1](board-freshness-conflicts.md#42-product--ux-decisions-for-jakub-cheapest-first)), attachment upload deferral, and reconciliation with concurrent agent API writes. Only worth scoping if Jakub actively edits boards without connectivity. |
