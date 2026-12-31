# Tact Testing Guide

This guide maps Tact's test suite, exact commands, in-memory shims, authoring conventions, and prioritized coverage gaps. Every script, file path, and case count is verified directly against `package.json`, `tests/tsconfig.json`, `tests/*.test.ts`, and the production source tree.

For related references, see [docs/api-reference.md](api-reference.md), [docs/data-model.md](data-model.md), and [docs/keyboard-shortcuts.md](keyboard-shortcuts.md).

---

## 1. Commands & Verification Workflow

Tact uses **Vitest** (`vitest` `^5.1.2`, with `jsdom` `^26.1.0` for opt-in DOM tests) and Node's built-in **`node:sqlite`** (`DatabaseSync`). There is no custom `vitest.config.*` file at the repository root, so Vitest runs with its defaults (Node test environment unless overridden per file, explicit imports from `'vitest'`).

### Full verification scripts (from `package.json`)

| Command | Underlying script | Purpose |
| --- | --- | --- |
| `npm test` | `vitest run` | Run the entire Vitest suite once against in-memory SQLite and mocked globals |
| `npm run typecheck` | `npm run typecheck --workspaces --if-present && tsc -p tests/tsconfig.json` | Typecheck `@tact/api`, `@tact/web`, `@tact/shared`, and `tests/*.test.ts` |
| `npm run build` | `npm run build --workspace @tact/web` | Build the Vite + React SPA (`vite build`) into `apps/web/dist` |
| `npm run deploy:dry-run` | `npm run build && wrangler deploy --dry-run` | Verify the SPA build and Worker bundle with the dev `wrangler.jsonc` (no deploy) |

Standard pre-ship check (from `AGENTS.md`):

```bash
npm test && npm run typecheck && npm run build
```

### Running a single file, area, or workspace check

```bash
# Single test file (via npm script pass-through or npx)
npm test -- tests/filters.test.ts
npx vitest run tests/api.test.ts

# Multiple files / one area (e.g. Agents proxy + UI logic)
npm test -- tests/agents.test.ts tests/agentsOverview.test.ts

# Filter by test or describe name
npx vitest run -t "Prague board rollover"

# Watch mode during local development
npx vitest tests/order.test.ts

# Individual workspace or test typechecks
npm run typecheck --workspace @tact/api
npm run typecheck --workspace @tact/web
npm run typecheck --workspace @tact/shared
npx tsc -p tests/tsconfig.json
```

### Runtime prerequisites

- **Node.js 22.19+** on the 22.x line, **Node.js 24 LTS**, or **Node.js 26** (required for built-in `node:sqlite` `DatabaseSync` used by `tests/api.test.ts` and `tests/card-features.test.ts`).
- **Zero external dependencies:** `npm test` does not use `.wrangler/state`, `.dev.vars`, a Cloudflare account, or network access.

---

## 2. Timezone & Environment Sensitivity

Several date and rollover tests exercise calendar boundaries and European Daylight Saving Time (DST) transitions (`Europe/Prague`, where spring-forward is a 23-hour day on `2026-03-29` and fall-back is a 25-hour day on `2026-10-25`):

- **`tests/agentsOverview.test.ts` (host-timezone independent):** `quotaReset()` in `apps/web/src/agentsOverview.ts` pins `Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Prague', ... })`, so all Prague formatting, countdown, leap-day (`2028-02-29`), year-rollover, and DST assertions are independent of the host timezone.
- **`tests/filters.test.ts` — `matchesFilter - due date filters` (host-timezone dependent):** Uses `new Date(2026, month, day - 1, 23, 59, 59, 999)`, `localDay()`, and `subscribeLocalDay()` in the **process local timezone** without stubbing `TZ`. The tests pass in any timezone because they compute midnight intervals dynamically, but the `2026-03-29` and `2026-10-25` cases only exercise 23-hour and 25-hour DST days when run with `TZ=Europe/Prague`.
- **`tests/filters.test.ts` — `Prague board rollover` (explicit `TZ` stub):** Calls `vi.stubEnv('TZ', 'Europe/Prague')` inside each test and `vi.unstubAllEnvs()` in `afterEach`, asserting `2026-12-31T23:00:00Z` → `2027-01-01` local date and exact 24 h / 23 h / 25 h rollover durations. Note that mutating `process.env.TZ` mid-process can behave inconsistently across some OS/Node/ICU builds; launching the test process with `TZ` set upfront is the most reliable cross-timezone check.
- **`apps/web/src/card/model.ts` (`displayDate`):** Pins locale `'en-US'` via `toLocaleDateString('en-US', ...)` and evaluates local year via `new Date().getFullYear()`.

### Running under different timezones

```bash
# Verify Prague DST transitions explicitly at process startup
TZ=Europe/Prague npm test -- tests/filters.test.ts tests/agentsOverview.test.ts

# Verify UTC and negative/positive offsets don't introduce date-shift regressions
TZ=UTC npm test
TZ=America/New_York npm test -- tests/filters.test.ts tests/agentsOverview.test.ts
TZ=Pacific/Auckland npm test -- tests/filters.test.ts tests/agentsOverview.test.ts
```

---

## 3. Test Suite Map

All **14 test files** live directly under `tests/*.test.ts` (~142 `it` / `it.each` declarations expanding to ~237 test cases).

### 3.1 API & Worker Integration

Tests that boot the Hono Worker (`apps/api/src/index.ts`) directly via `app.request(...)` against in-memory SQLite (with all `apps/api/migrations/*.sql` applied), an in-memory R2 bucket, or stubbed `fetch`.

| File | Cases (`it` / expanded) | Type | Primary Modules Covered | What It Verifies |
| --- | --- | --- | --- | --- |
| `tests/api.test.ts` | 36 / ~59 | API / Worker | `apps/api/src/index.ts`, `auth.ts`, `session.ts`, `routes/{boards,lists,cards,members,search,details}.ts`, `lib/{order,page,chunk,http}.ts`, `db/{access,details,users,schema}.ts` | Unknown-route 404s, private 500s, dev vs. prod spoof rejection, single-owner login/logout/session expiry/rate limits, owner/member/outsider RBAC, write-time permission rechecks, last-owner DB triggers, assignee validation & concurrent member-removal races, starring/archiving/restoring with unique positions, midpoint exhaustion & atomic stale-rebalance 409s, conditional `expectedUpdatedAt` optimistic concurrency, large list/checklist copies under D1 bound-parameter limits (`assertD1Limits`), Czech case folding & wildcard-literal search, SQLite covering-index & tie-breaker `EXPLAIN QUERY PLAN` checks, and deterministic pagination boundaries (`X-Next-Offset` at 0/50/51/99/100/101/250/251). |
| `tests/card-features.test.ts` | 11 / 14 | API / Worker + Pure logic | `apps/api/src/routes/{attachments,details,cards,search}.ts`, `db/details.ts` | `safeName()` filename sanitization (pure logic); comment validation (1–5000 chars, trimming), creation-order preservation after edits, author-only edit/delete, access revocation & cascade deletes; nested board/list/card archive & restore preserving comments and R2 bytes; cross-board search auth, validation & pagination; labels/checklists CRUD & cross-board/cross-card isolation; attachment upload (10 MiB exact ceiling & 413 rejection), magic-byte PNG screening, mislabeled/legacy preview denial, SVG/non-image cover denial, download/preview CSP headers, R2 `failGet` 503, and R2 cleanup on delete. |
| `tests/agents.test.ts` | 6 / 6 | API / Worker | `apps/api/src/routes/agents.ts`, `packages/shared/src/agents.ts` | Fail-closed `503` when `HELICON_TOKEN` or `HELICON_OWNER_EMAIL` is blank, `403` for non-owner email, case-insensitive owner matching & token trimming, recursive field stripping (`OverviewSchema`) of prompts/logs/secrets, `POST /tasks/:id/approve` ID regex + `Content-Type` + upstream 204/404/409/500/network mapping without retries, private 502 error envelopes, and exact 2 MiB overview payload ceiling. |
| `tests/security-headers.test.ts` | 2 / 3 | API / Worker + Static config | `apps/api/src/index.ts`, `apps/web/public/_headers` | `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, and `Content-Security-Policy` (`frame-ancestors 'none'`) on static `_headers` and Worker 401/404 responses, plus absence of `Set-Cookie`. |
| `tests/backup-d1.test.ts` | 9 / 9 | CLI + SQLite + API / Worker | `scripts/backup-d1.mjs`, `apps/api/migrations/*.sql`, `apps/api/src/index.ts` | CLI guardrails (`--remote` refusing `wrangler.jsonc`, outside-repo path checks, overwrite protection, malformed/FK-broken dump rejection), throwaway local SQLite backup + restore round-trip asserting row counts, key fields, circular `cover_attachment_id` FK, triggers, `--clear-pending-deletes`, and Hono API reads, plus prerequisite-gated `sqlite3` CLI and opt-in (`TACT_RUN_WRANGLER_D1_TESTS=1`) Wrangler local D1 drills. |

### 3.2 Pure Logic & Shared Algorithms

Fast, zero-I/O unit tests (plus one SSR check in `agentsOverview.test.ts`) covering deterministic calculations, formatting, filtering, and schema validation.

| File | Cases (`it` / expanded) | Type | Primary Modules Covered | What It Verifies |
| --- | --- | --- | --- | --- |
| `tests/order.test.ts` | 24 / 24 | Pure logic | `packages/shared/src/positioning.ts`, `apps/api/src/lib/order.ts` | `positionBetween()` interpolation/prepend/append/float exhaustion, `needsRebalance()` boundary & non-finite checks, `planInsertion()` neighbor matching & stale-neighbor rejection, `computePlacement()` localized right-stretch rebalancing and `RangeError` at `Number.MAX_VALUE`. |
| `tests/filters.test.ts` | 24 / 27 | Pure logic + Date/DST | `apps/web/src/board/filters.ts`, `apps/web/src/card/model.ts`, `apps/web/src/board/selectors.ts`, `packages/shared/src/index.ts` (`UpdateCardInputSchema`) | `activeFilterCount()`, `matchesFilter()` (case-insensitive & Czech literal keyword, label/member OR-within-group & AND-across-groups, legacy `assigneeId` fallback, `overdue` / `dueSoon` / `noDate` / `completed` across year & leap-year rollovers), `filterBoard()` immutability & identity shortcut, `initialDates()` start-only defaults, `cardDateLabel()` year formatting, `UpdateCardInputSchema` ISO date validation, and `subscribeLocalDay()` Prague midnight/DST rollover timers. |
| `tests/agentsOverview.test.ts` | 16 / 50 | Pure logic + Schema + SSR UI | `apps/web/src/agentsOverview.ts`, `packages/shared/src/agents.ts`, `apps/web/src/Agents.tsx` | `quotaReset()` across sub-minute/hour/day/month/year/weekly/leap-day/DST/offset/expired/invalid inputs in `Europe/Prague`, `duration()` unit flooring, `quotaBar()` label formatting & 0–100% clamping without rounding, `OverviewSchema` percent/reset/diff-count validation, `runnerFreshness()` 10-minute heartbeat & quota staleness (including hub `quota_stale` flag and offline override), `taskColumn()` 4-column mapping, and `Agents` SSR markup check (`renderToStaticMarkup`) for stale vs. fresh quota badges. |
| `tests/description.test.ts` | 10 / 10 | Pure logic | `apps/web/src/board/description.ts` | `stripMarkdown()` preview extraction across empty/markup-only text, H1–H6 headings, blockquotes, ordered/unordered lists, emphasis/strikethrough, images-before-links, fenced-before-inline code blocks, inline HTML tags, and 500-char card preview slicing. |

### 3.3 Web Client, UI State & DOM Behavior

Tests covering browser API client behavior, optimistic state management, React error boundaries, mobile drag helpers, and accessibility/CSS contracts.

| File | Cases (`it` / expanded) | Type | Primary Modules Covered | What It Verifies |
| --- | --- | --- | --- | --- |
| `tests/web-api.test.ts` | 10 / 19 | UI / Client logic | `apps/web/src/lib/api.ts` (+ static guard checks on `Agents.tsx`, `board/move.ts`) | Diagnostic-safe error allowlist on 400/403/500 & unrecognized envelopes, empty array & 204 responses, malformed/HTML body rejection, `TypeError` retention on network failure, `AccessError` on 401/403 keeping cached board data without retries, stopping polling/invalidation after `AccessError`, and `X-Next-Offset` multi-page reassembly (arrays, split board lists, archives, card details with `assigneeIds` deduping). |
| `tests/drag.test.ts` | 8 / 8 | Pure logic + UI state | `apps/web/src/board/drag.ts`, `apps/web/src/board/move.ts`, `apps/web/src/board/selectors.ts`, `apps/api/src/lib/order.ts` | `projectMove()` neighbor calculation under active filters (cross-checked against backend `planInsertion()`), hidden-card preservation, no-op filtering, `findBoardCard()` / `tableRows()` / `calendarCards()` view selectors, and `boardMove()` TanStack Query `MutationObserver` optimistic update, synchronous double-submit lock, rollback on network failure, and stale-rollback protection when a newer refresh arrives. |
| `tests/commentDraft.test.ts` | 2 / 2 | UI logic | `apps/web/src/card/commentDraft.ts` | `saveCommentDraft()` keeps failed drafts for retry, clears on success, prevents concurrent double-submit, and preserves newer text typed while a submission is in flight. |
| `tests/recovery.test.ts` | 4 / 4 | UI DOM (`jsdom`) | `apps/web/src/Recovery.tsx`, `apps/web/src/App.tsx` | `Recovery` error boundary renders reload CTA + copyable read-only drafts from `useRecoveryDraft()` without leaking exception text, clears closed-editor drafts, renders dismissible `unhandledrejection` toast inside open `<dialog>` without remounting inputs, and keeps open card editors mounted across failed & recovered board refetches. |
| `tests/mobile-card.test.ts` | 6 / 6 | UI logic + Static contract | `apps/web/src/board/selectors.ts`, `apps/web/src/board/useEdgeScroll.ts`, `apps/web/src/card/{Card,Badges}.module.css`, `App.tsx`, `CardDialog.tsx`, `Sections.tsx` | `opensComments()` stacked-layout shortcut guard, `edgeDirection()` edge zone & 12 px hysteresis rearming, `slideDuration()` speed clamping, plus static CSS/TSX assertions for mobile full-height dialog (`100dvh`), filename wrapping, 32 px touch tap target, and card-editor error retention. |
| `tests/accessibility.test.ts` | 9 / 9 | UI logic + Static contract | `apps/web/src/card/model.ts` (`ink`), `styles/{tokens,global}.css`, `App.tsx`, `Agents.tsx`, `board/*`, `card/*`, `components/*` | Computed WCAG 2.1 AA (>= 4.5:1) contrast ratios for all dark surface/text tokens and all 20 label palette colors paired with `ink()`, plus static assertions for skip link, `:focus-visible`, reduced-motion spinner stop, table/progressbar/dialog ARIA attributes, and accessible button labels. |

---

## 4. Fixtures, Helpers & Mocks

**There is currently no shared `tests/helpers.ts` or `tests/fixtures/` module.** Every test file defines its own local builders and shims inline.

### In-memory D1 SQLite shim (`tests/api.test.ts` & `tests/card-features.test.ts`)

Both API integration files implement `TestD1Database` and `TestD1Statement` backed by Node's `DatabaseSync(':memory:')`:

- Enables `PRAGMA foreign_keys = ON;` and executes every SQL file in `apps/api/migrations/` in sorted order inside `createSqlite()`.
- Implements `.prepare().bind().first() / .raw() / .all() / .run()` and wraps `db.batch()` in a SQLite `BEGIN` / `COMMIT` / `ROLLBACK` transaction.
- **Important divergence:** `tests/api.test.ts` enforces Cloudflare D1 runtime constraints via `assertD1Limits()` (`D1_MAX_BOUND_PARAMS = 100` SQL variables per query and `D1_MAX_LIKE_PATTERN_BYTES = 50` bytes on `LIKE`/`GLOB` patterns). `tests/card-features.test.ts` omits `assertD1Limits()`. If you add queries with large `IN (...)` lists or `LIKE` clauses, test them with `assertD1Limits()` (or extract a shared D1 helper).
- **Concurrency/race injection pattern:** Several tests in `tests/api.test.ts` temporarily wrap `database.prepare` or `database.batch` (via `vi.spyOn` or direct assignment) to mutate SQLite rows mid-request between the Worker's read check and its write statement, verifying atomic `WHERE` guards and `409`/`404` responses.

### In-memory R2 bucket shim (`tests/card-features.test.ts`)

- `TestR2Bucket` stores objects in `objects = new Map<string, Uint8Array>()` and implements `put`, `get`, and `delete`, with boolean fault-injection flags (`failPut`, `failGet`, `failDelete`).
- **Caveat:** `TestR2Bucket` does not store `customMetadata` (`verifiedType`), so `GET /api/attachments/:id/preview` tests currently exercise the legacy buffer-and-signature-recheck branch rather than the direct-stream branch used for newly uploaded R2 objects in production.
- `tests/api.test.ts` passes `{}` cast as `Env['ATTACHMENTS']` because it does not exercise attachment routes.

### Worker request & auth harness

- Worker tests call `app.request('http://localhost/api/...', init, env)` with `APP_ENV: 'development'` and `DEV_USER_EMAIL` set to synthetic addresses (`*@example.invalid`, `*@example.com`, `*@example.test`). Because the URL host is `localhost` (loopback), `authMiddleware` resolves `DEV_USER_EMAIL` without requiring a D1 owner session cookie. Non-loopback session login, logout, expiry, and rate limits are tested against `productionEnv()` in `tests/api.test.ts` (`describe('owner sessions', ...)`).
- Inline CRUD helpers (`me`, `createBoard`, `createList`, `createCard`, `addMember`, `uploadAttachment`, `jsonRequest`, `readJson`, `expectError`) live inside `tests/api.test.ts` and `tests/card-features.test.ts`.

### Stubbing & UI test harnesses

- **Network (`fetch`):** `tests/agents.test.ts` and `tests/web-api.test.ts` use `vi.stubGlobal('fetch', ...)` and restore in `afterEach(() => vi.unstubAllGlobals())`.
- **Fake timers:**
  - Pure date/timer tests (`tests/filters.test.ts`) use `vi.useFakeTimers()` + `vi.setSystemTime(...)` + `vi.advanceTimersByTime(...)`.
  - Async API tests (`tests/api.test.ts`, `tests/card-features.test.ts`) use `vi.useFakeTimers({ toFake: ['Date'] })` so timestamps are deterministic without stalling async promises or microtasks.
- **React DOM (`jsdom`):** There is no `@testing-library/react` dependency. `tests/recovery.test.ts` enables `jsdom` via `// @vitest-environment jsdom`, sets `vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)`, mounts with `createRoot` + `act` + `createElement`, and stubs lazy routes (`BoardCanvas`, `CardDialog`) via `vi.mock(...)`.
- **React SSR:** `tests/agentsOverview.test.ts` renders `<Agents />` under Node using `react-dom/server`'s `renderToStaticMarkup` wrapped in `QueryClientProvider` + `MemoryRouter` with pre-seeded query data.
- **Headless TanStack Query:** `tests/drag.test.ts` drives `boardMove()` directly via `QueryClient` + `MutationObserver` without mounting React.
- **Static source/CSS contracts:** `tests/accessibility.test.ts`, `tests/security-headers.test.ts`, `tests/mobile-card.test.ts`, and `tests/web-api.test.ts` read source files with `node:fs` `readFileSync` to guard CSS tokens, media queries, ARIA attributes, `_headers`, and defensive code invariants.

---

## 5. Conventions for New Tests

1. **File location (flat `tests/*.test.ts` only):** Put new tests directly in `tests/<name>.test.ts`. `tests/tsconfig.json` specifies `"include": ["*.test.ts"]` (non-recursive, `.ts` only), and workspace `tsconfig.json` files do not include `vitest/globals` or `node` types. Files placed in subdirectories or named `.test.tsx` / `.spec.ts` will be skipped by `npm run typecheck` unless `tests/tsconfig.json` is also updated. Use `createElement` in `.test.ts` for React tests.
2. **Naming:** Match the target module's filename when testing a single module (`agentsOverview.test.ts`, `commentDraft.test.ts`, `filters.test.ts`, `drag.test.ts`, `order.test.ts`, `description.test.ts`, `recovery.test.ts`), or use concise kebab-case for cross-cutting/domain suites (`card-features.test.ts`, `mobile-card.test.ts`, `security-headers.test.ts`, `web-api.test.ts`).
3. **Explicit Vitest imports:** Always import `{ describe, expect, it, vi, beforeEach, afterEach }` from `'vitest'`. Import public shared schemas/types from `'@tact/shared'` and workspace internals via relative paths (`../apps/api/src/...`, `../apps/web/src/...`).
4. **Isolation & cleanup:**
   - Never use real user emails, real tokens, or live network calls. Use `.invalid` / `.test` domains and synthetic tokens like `'fixture'`.
   - Always tear down state in `afterEach` / `finally`: `sqlite.close()`, `vi.unstubAllGlobals()`, `vi.useRealTimers()`, `vi.unstubAllEnvs()`, `client.clear()` or `client.removeQueries(...)`, and unmount DOM roots.
5. **Choose the lightest environment that verifies real behavior:** Prefer pure Node tests for logic and Worker routes; use `// @vitest-environment jsdom` only when DOM APIs (`dialog`, events, focus, `localStorage`) are required. Prefer testing runtime behavior over string-matching TSX source when practical.
6. **Keep `tests/tsconfig.json` strict-clean:** `tests/tsconfig.json` inherits `strict: true` from `tsconfig.base.json`. Run `npm run typecheck` alongside `npm test` after adding tests.

---

## 6. Ranked Coverage Gaps

Ordered by user-visible risk, based on comparing the production source tree (`apps/api/src/`, `packages/shared/src/`, `apps/web/src/`) against all 14 test files above.

| Rank | Production Area / Modules | Current Coverage | User-Visible Risk | Suggested First Test |
| --- | --- | --- | --- | --- |
| 1 | **Owner login edge cases & non-loopback auth** (`apps/api/src/auth.ts`, `apps/api/src/session.ts`) | Partial: `owner sessions` in `tests/api.test.ts` covers login/logout, `__Host-tact` cookie flags, `OWNER_EMAIL` rotation, expired sessions, cross-origin login, and per-IP `429` limits; unconfigured/malformed `OWNER_PASSWORD_HASH` (`503`), `OWNER_PASSWORD_HASH` rotation invalidation, global 30-attempt `owner` rate-limit bucket, body > 4096 bytes (`413`), non-JSON login (`403`), cross-origin logout (`403`), and non-loopback `APP_ENV=development` rejection are untested. | Auth lockout or weaker origin/rate-limit enforcement if `session.ts` or `auth.ts` validation branches regress. | Add cases to `owner sessions` in `tests/api.test.ts` for missing/malformed `OWNER_PASSWORD_HASH` (`503`), password-hash rotation invalidating an existing session (`401`), cross-origin `POST /api/auth/logout` (`403`), and non-loopback `APP_ENV=development` rejection (`401`). |
| 2 | **Attachment R2 rollback, outbox retry & image signatures** (`apps/api/src/routes/attachments.ts`) | Partial: PNG upload/preview/download and `failGet` 503 are tested; `failPut`, DB-insert rollback, `pending_file_deletes` retry, `jpeg`/`webp`/`gif`/`avif` magic bytes, `customMetadata` direct streaming, and non-ASCII `Content-Disposition` are untested. | Orphaned R2 objects, 500s on R2 write outages, or broken previews/downloads for valid JPEG/WebP/GIF/AVIF or Unicode filenames. | Set `bucket.failDelete = true` during attachment delete, assert the object key stays in `pending_file_deletes`, clear `failDelete`, and verify the next upload or delete drains both R2 and the outbox table. |
| 3 | **Card detail interactive dialog & editor flows** (`apps/web/src/card/CardDialog.tsx`, `Sections.tsx`, `Picker.tsx`, `Dates.tsx`) | Static substring checks only (`accessibility.test.ts`, `mobile-card.test.ts`); `CardDialog` is mocked out in `recovery.test.ts`. | Lost drafts, broken `Escape` layering (closing the dialog instead of a popover/confirm), or broken inline checklist/label/cover/date mutations. | Mount `CardDialog` in `jsdom` with mocked `fetch`, open a card popover, press `Escape`, and assert the popover closes while the card dialog stays open with an unsaved title draft intact. |
| 4 | **Board drag hit-testing, list dragging & keyboard reordering** (`apps/web/src/board/drag.ts`, `BoardCanvas.tsx`, `useEdgeScroll.ts`) | `projectMove` (cards only) and `edgeDirection`/`slideDuration` are tested; `detectColumn()`, `targetFor()`, `projectMove` (`kind: 'list'`), and `Alt + Arrow` keyboard moves have zero tests. | Cards drop into the wrong slot, list drag-and-drop silently breaks, or keyboard reordering (`Alt + Arrow`) fails to send valid neighbor IDs. | Unit-test `detectColumn()` with mocked container/card bounding rects (including the 7 px lane tolerance and card vertical midpoints) and `projectMove()` with `{ kind: 'list' }`. |
| 5 | **Smoked menus, search dialog & share/archive modals** (`apps/web/src/components/SmokedMenu.tsx`, `Search.tsx`, `Share.tsx`, `ArchiveDrawer.tsx`, `Editor.tsx`, `Controls.tsx`) | Static ARIA/role checks only (`accessibility.test.ts`). | Broken keyboard navigation (`ArrowUp`/`ArrowDown`/`Home`/`End`/`Escape`), stale debounced search results, or cache inconsistency when leaving a shared board or permanently deleting an archived card. | Mount `Search` in `jsdom` with fake timers and stubbed `fetch` to verify 180 ms debounce, IME-safe `Enter` opening the first match, and `Show more` pagination. |
| 6 | **API client pagination guards & `useChange` invalidation** (`apps/web/src/lib/api.ts`) | Happy-path pagination and errors are tested in `tests/web-api.test.ts`; malformed `X-Next-Offset` guards, `FormData` upload headers, and `useChange()` invalidation keys are untested. | Infinite pagination loops on bad server headers, broken multipart uploads if `Content-Type` is accidentally set, or stale UI after creating/renaming boards/lists. | Stub `fetch` to return `X-Next-Offset: '0'` (non-increasing) and `'abc'` (non-integer) and assert `api('/boards')` rejects with `'Invalid page.'` without looping. |
| 7 | **Agents interactive UI approval & staleness guards** (`apps/web/src/Agents.tsx`) | One SSR test for stale quota styling (`agentsOverview.test.ts`) + static checks; polling, manual refresh, >90 s offline detection, and confirmation-gated `POST /approve` are untested at runtime. | Accidental unconfirmed task approvals or enabled Approve buttons on stale (>90 s) snapshots. | Render `Agents` in `jsdom` with a snapshot older than 90 s (and one fresh), asserting Approve is disabled when stale and only posts after confirming when fresh. |
| 8 | **Untested secondary API CRUD & sort branches** (`apps/api/src/routes/{details,cards,lists,members}.ts`) | Core happy paths covered; `DELETE /labels/:id`, `DELETE /cards/:cardId/labels/:labelId`, `DELETE /checklists/:id`, `DELETE /checklist/:id`, `DELETE /cards/:cardId/members/:userId`, `sort` by `newest`/`oldest`/null `dueDate`, owner promotion/demotion with 2 owners, and member self-leave are untested. | Broken deletions, orphaned legacy `assignee_id` on multi-member unassign, or incorrect card sort order for undated cards. | Add an integration case assigning two members via `PUT /cards/:id/members/:userId`, removing one via `DELETE`, and asserting `assigneeIds` and legacy `assigneeId` stay in sync. |
| 9 | **Remaining pure UI helpers & shared Zod schemas** (`apps/web/src/card/model.ts`, `Badges.tsx`, `Sidebar.tsx`, `Preferences.tsx`, `BoardViews.tsx`, `packages/shared/src/index.ts`, `apps/api/src/lib/{chunk,page}.ts`) | Mostly untested directly (`initials`, `avatarColor`, `boardColor`, `displayDate` across years, `Preferences` `localStorage` fallback, `BoardCalendarView` month navigation, `LabelInputSchema`, `AddMemberSchema`, `readPage` `MAX_SAFE_INTEGER`). | Minor visual bugs (broken initials/colors, wrong calendar month, crashed startup when `localStorage` throws) or schema drift. | Unit-test `initials()`, `avatarColor()`, `boardColor()`, and `displayDate()` across current vs. non-current years, plus `Preferences` when `localStorage.getItem`/`setItem` throws. |
