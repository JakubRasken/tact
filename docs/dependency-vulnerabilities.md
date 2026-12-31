# Dependency audit · 2026-12-31

`npm audit --include=dev` counted nine packages (four moderate, five high) across four advisories. The parent packages inherit findings from their dependencies. `npm audit --omit=dev` found zero vulnerabilities. No fix fits the current dependency ranges and pins.

| Package| Scope | Severity | Fix |
| --- | --- | --- | --- |
| esbuild 0.18.20 | Transitive | Moderate | 0.25.0 fixes [development server response exposure](https://github.com/advisories/GHSA-67mh-4wv8-2f99) |
| @esbuild-kit/core-utils 3.3.2 | Transitive | Moderate | No patched release. Requires esbuild ~0.18.20 |
| @esbuild-kit/esm-loader 2.6.5 | Transitive | Moderate | No patched release. Depends on core-utils |
| drizzle-kit 0.31.11 | Direct, API | Moderate | 1.0.0-beta.22 drops esm-loader |
| parse5 7.3.0 | Transitive | High | 8.1.1 fixes [denial of service during parsing](https://github.com/advisories/GHSA-wp8c-jm64-5g84) |
| jsdom 26.1.0 | Direct, root | High | 27.0.1 allows parse5 8.1.1 |
| ws 8.23.1 | Transitive | High | 8.23.2 fixes both [memory exhaustion](https://github.com/advisories/GHSA-rx28-c24h-x234) and [frame parsing crashes](https://github.com/advisories/GHSA-w7p6-25gg-jppr) |
| miniflare 5.20261216.0 | Transitive | High | Requires exactly ws 8.23.1 |
| wrangler 4.176.0 | Direct, root | High | Requires a release that pulls in a patched Miniflare dependency tree |

## Reachability and upgrade constraints

**Database tooling only.** Tact uses Drizzle Kit for SQLite schema configuration in `apps/api/drizzle.config.ts`. Its loader uses esbuild for transformation. Tact never starts the affected esbuild development server, so a website cannot read responses through that path. The loader's range excludes esbuild 0.25.0. Drizzle Kit 1.0.0-beta.22 removes the loader but introduces a prerelease CLI outside the stable 0.31 line. npm's proposed downgrade to 0.18.1 predates the current dialect-based configuration and would require reworking the migration workflow.

**Tests only.** Vitest uses jsdom for DOM fixtures such as `tests/recovery.test.ts`. Malformed HTML could stall a test that parses it. Production requests and user content do not pass through this parser. jsdom 26 requires parse5 ^7.2.1. Moving to jsdom 27.0.1 with parse5 8.1.1 or later drops Node 18 support and changes the test DOM environment. npm proposes an even larger jump to 31.3.0.

**Local development only.** `npm run dev:api` starts Wrangler and Miniflare. A peer able to send crafted frames to an active local WebSocket could exhaust memory or crash the process. The API has no WebSocket handler, and Miniflare does not ship in the Worker. jsdom resolves a separate, patched ws 8.23.4. Wrangler 4.177.0 still selects Miniflare 5.20261217.1 with the same exact vulnerable pin. Wait for Miniflare to select ws 8.23.2 or newer and Wrangler to adopt it. An override violates the exact pin. npm's proposed downgrade to Wrangler 3.107.3 loses v4 configuration support such as the path array for `assets.run_worker_first` used for API routing.
