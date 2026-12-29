# Dependency audit · 2026-12-29

Both runs of `npm audit` reported 6 findings (4 moderate, 2 high).
npm counts the affected packages and their dependents across two development dependency chains.

| Package | Scope | Severity | Fix |
| --- | --- | --- | --- |
| esbuild 0.18.20 | Transitive | Moderate | 0.25.0 fixes [development server response exposure](https://github.com/advisories/GHSA-67mh-4wv8-2f99) |
| @esbuild-kit/core-utils 3.3.2 | Transitive | Moderate | No patched release. Requires esbuild ~0.18.20 |
| @esbuild-kit/esm-loader 2.6.5 | Transitive | Moderate | No patched release. Depends on core-utils |
| drizzle-kit 0.31.11 | Direct, API | Moderate | 1.0.0-beta.22 drops esm-loader |
| parse5 7.3.0 | Transitive | High | 8.1.1 fixes [denial of service during parsing](https://github.com/advisories/GHSA-wp8c-jm64-5g84) |
| jsdom 26.1.0 | Direct, root | High | 27.0.1 allows parse5 8.1.1 |

## Upgrades requiring approval

- **API tooling** — Moving drizzle-kit from 0.31.11 to 1.0.0-beta.22 would cross a major version and adopt a prerelease. The latest stable release still pulls in the deprecated loader. npm proposes a breaking downgrade to 0.18.1.
- **Test environment** — Upgrade jsdom from 26.1.0 to 27.0.1 and lock parse5 at 8.1.1. jsdom 26 requires parse5 ^7.2.1, and the 7.x line has no patch.

Neither fix fits the current ranges. The manifests and lockfile are unchanged.
