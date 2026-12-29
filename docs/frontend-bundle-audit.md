# Tact frontend bundle audit

- **Date** 2026-12-29
- **Baseline** `459fb99`, Node 26.9.0, Vite 6.4.6, production defaults
- **Scope** Local build of `apps/web`. Loading order follows emitted imports and React render conditions. Actual first-paint timing, cache hits and Cloudflare response encodings were not measured.

The entry JS and CSS cost **126,370 bytes gzip**. The largest remaining standalone split tested would save **1,202 bytes gzip** (under 1%). Keep the current boundaries. The preloaded 417,432-byte backdrop merits a cold-cache network trace before spending time splitting small dialogs.

## Build inventory

Bytes per file, compressed independently with Node's default `gzipSync` and `brotliCompressSync`. Hashes omitted. The public total includes every browser asset once and excludes the Cloudflare configuration file `_headers`. Compressing JPEG and WOFF2 here gives a consistent comparison across the directory, even though servers may send them unchanged.

| File or group | Raw | Gzip | Brotli |
| --- | ---: | ---: | ---: |
| index.js | 374,399 | 117,796 | 101,878 |
| BoardCanvas.js | 59,208 | 20,106 | 18,114 |
| CardDialog.js | 34,480 | 9,903 | 8,810 |
| copy.js | 265 | 224 | 199 |
| react-markdown.js | 120,822 | 36,964 | 32,960 |
| Agents.js | 6,829 | 2,871 | 2,551 |
| **All JS** | **596,003** | **187,864** | **164,512** |
| index.css | 38,616 | 8,574 | 7,496 |
| BoardCanvas.css | 6,743 | 1,882 | 1,606 |
| CardDialog.css | 13,994 | 3,346 | 2,892 |
| Agents.css | 3,289 | 1,123 | 942 |
| **All CSS** | **62,642** | **14,925** | **12,936** |
| **JS + CSS** | **658,645** | **202,789** | **177,448** |
| index.html | 932 | 466 | 327 |
| Inter, seven WOFF2 subsets | 218,840 | 218,987 | 218,847 |
| **All browser assets including backdrop.jpg and tact.svg** | **1,296,207** | **838,730** | **814,210** |

## Cold start and interaction

- Every route starts with HTML and index JS/CSS (413,947 raw, 126,836 gzip, 109,701 Brotli). HTML also preloads `/backdrop.jpg` and declares a 358-byte favicon. Inter downloads depend on rendered glyphs (Latin 48,368 raw, Latin Extended another 85,164). The overview at `/` needs no further JS chunk.
- `/boards/:boardId` defaults to the board view. Once data is available, React requests BoardCanvas JS/CSS and the shared copy helper automatically (+22,212 gzip). Table and calendar already ship in index.
- Opening a card adds CardDialog JS/CSS (+13,249 gzip). A direct `/boards/:boardId/cards/:cardId` visit can trigger both board and dialog without a click. Count copy once across them. In `card/Sections.tsx`, rendering a description or Markdown preview adds 36,964 gzip. An empty description in read mode skips it.
- `/agents` loads Agents JS/CSS (+3,994 gzip) when the route matches. It still pays for the workspace code in index. Search, sharing, archive and board/list editing currently need no extra JS request.

## Dependency contributions and import checks

Approximate minified JS bytes attributed by source map, across chunks. Compression shares a dictionary within each file, so package gzip savings cannot be inferred directly.

| Package | Raw bytes | Main use |
| --- | ---: | --- |
| react-dom | 211,001 | Entry renderer |
| @tanstack/query-core | 39,962 | Shared data cache |
| @dnd-kit/core | 38,829 | BoardCanvas drag and drop |
| react-router | 38,797 | Entry routing |
| micromark-core-commonmark | 27,189 | Markdown parsing |
| property-information | 18,385 | Markdown attribute handling |
| lucide-react | 14,394 | Icons across views |
| mdast-util-from-markdown | 11,141 | Markdown syntax tree |
| mdast-util-to-hast | 11,039 | Markdown conversion |

- The Markdown chunk includes the parser stack. Only about 3,249 bytes map to react-markdown itself. Preserve its existing lazy import. Lucide retained 50 icon modules, with no evidence of a full catalog import.
- Across 60 mapped external package names, no duplicate package roots or repeated source paths appeared. The copy helper is shared. This check cannot detect vendored copies inside another source file.
- React DOM carries the production marker. No Vitest, jsdom, test modules or devtools appeared in the maps. React Router resolves to `dist/development` via its published default exports. A navigation warning remains in minified JS. The path alone does not establish an accidental development build. Avoid aliasing private distribution files.

## Ranked follow-ups

Each row estimates **entry JS + CSS bytes deferred** by a separate in-memory production build. In `src/App.tsx`, replace each static component import with a module-level `lazy(() => import('./path').then(m => ({ default: m.Name })))` per named export. Keep the existing render conditions. Probes measured import changes only. Final Suspense fallbacks and error handling will affect the result. Do not sum independent builds.

| Rank | Module under src | Raw | Gzip | Boundary to add and check |
| ---: | --- | ---: | ---: | --- |
| 1 | components/ArchiveDrawer | 6,352 | 1,202 | Load ArchiveDrawer and ArchivedBoardsModal from one chunk inside their respective dialog branches. Check focus restoration and closing while loading. |
| 2 | board/BoardViews | 4,019 | 1,002 | Load BoardTableView and BoardCalendarView together. Extend the BoardCanvas Suspense boundary around all three view branches. Keep tabs mounted and test rapid keyboard switching. |
| 3 | components/Share | 2,871 | 749 | Wrap Share inside the board and user guard. Test dismissal during loading and board changes. |
| 4 | components/Search | 2,562 | 682 | Wrap Search inside the search branch. Verify shortcut focus and immediate typing on a cold load. |
| 5 | components/Editor | 1,380 | 395 | Retain a type-only Edit import and wrap Editor inside the edit guard. Test draft retention and cancellation. |

A route split extracting Workspace from App would benefit direct Agents visits only and add a request to the primary workspace routes. Keep it eager pending traffic data. Existing checks include source assertions in `tests/accessibility.test.ts`; they do not establish focus or input behavior during delayed imports. No runtime changes were made.

## Reproduction and verification

Run from the repository root with the locked dependencies. The complete checks ran without test filters.

| Command | Exit | Result |
| --- | ---: | --- |
| `npm test` | 0 | 371/371 tests across 17/17 files |
| `npm run typecheck` | 0 | API, web, shared and tests passed, zero diagnostics |
| `npm run build` | 0 | 2,505 modules transformed, six JS and four CSS chunks |

Measure files in `apps/web/dist` with Node Buffer lengths. For attribution, run the following separately from `apps/web` to keep maps out of deployable assets.

```sh
../../node_modules/.bin/vite build --sourcemap hidden --outDir "$(mktemp -d)"
```

All ten JS/CSS files matched the regular build byte for byte. Decode JS maps with `@jridgewell/trace-mapping`'s `decodedMappings`. For each mapped segment, count UTF-8 bytes from its generated column to the next segment or line end and group by package after the last `node_modules/`. Skip unmapped spans. Minification and mapping granularity make these estimates. For split probes, use Vite's JS build API with `write: false` and a pre-transform of App.tsx for one row at a time. Subtract the resulting index JS and CSS sizes from the baseline.
