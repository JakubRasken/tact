# List response audit

All paths below are GETs under `/api`. Bounds are per response. D1 implications are inferred from the query shapes, not measured production billing. A SQL LIMIT caps output. Joins, filters, sorts, counts and skipped rows can still increase `rows_read`.

| Route | Before | After | D1 rows_read implication |
| --- | --- | --- | --- |
| `/boards` (active or archived) | 100 offset | Same | Membership join and starred/creation ordering can examine all matching boards. |
| `/boards/:id` (lists and cards) | 250 offset slots | Same | Each active card or empty list takes one slot. Hydration uses page IDs, but badge labels and assignees have no independent cap. Indexed badge counts visit matching children. |
| `/boards/:id/archived` | 100 lists and 100 cards per offset | Same | Two queries can sort the full archive, including cards across multiple lists. |
| `/boards/:boardId/members` | 100 offset | Same | Email ordering joins users and can sort all members. |
| `/cards/:id` | 100 per collection, up to 101 assignee IDs | 100 per collection, including assignee IDs | Seven offset queries. When a legacy ID exists, a user lookup and ordered UNION deduplicate before paging. This can cost more than a simple index scan. |
| `/cards/:id` comments and attachment metadata | 100 each offset | Same | Both use descending creation time then ID. The comment index supports ordered reads. Deep offsets revisit earlier rows. |
| `/search` | 50 offset | Same | Substring matching can scan titles and descriptions of all accessible active cards and sort matches on every page. |
| `/boards/:id/export` | Full snapshot | Full snapshot | Removed four correlated counts per card. Reuse loaded checklist items, comments and attachment metadata. All rows including archived content still contribute to reads and memory. |
| `/agents/overview` | 2 MiB upstream body | Same | Helicon fetch, no D1 list query. No separate task, runner or quota count cap. Oversize returns 502 to avoid hiding approvals. |
| Activity / audit | Absent | Absent | No event table, query or feed. Comments are separate. |

## Contracts and large boards

- [Board routes](../apps/api/src/routes/boards.ts), [members](../apps/api/src/routes/members.ts) and [card detail](../apps/api/src/db/details.ts) use [one extra row](../apps/api/src/lib/page.ts) to set `X-Next-Offset`. Card detail also pages members, available labels (selected labels are a subset), checklist groups and items. A shared offset advances all arrays. IDs break ordering ties, or email is unique. Concurrent changes can shift offset boundaries. [Search](../apps/api/src/routes/search.ts) fetches 51 and returns a body `nextOffset`. No cursor routes exist.
- There are no separate list, card collection, label, comment or attachment metadata GETs. Download and preview return bytes. Write routes including list copy return individual objects or empty responses. The [overview](../apps/api/src/routes/agents.ts) is a snapshot and the UI maps its tasks, runners and quota windows.
- The [web client](../apps/web/src/lib/api.ts) drains header pages and merges split lists before rendering. With 5,000 active cards and no empty lists that means 20 requests and up to 5,000 [card components](../apps/web/src/board/BoardCanvas.tsx). Even 1 KiB of description per card adds about 4.9 MiB before JSON overhead and compression. Label and assignee links add payload and rendering work. Truncating these silently would break filters.
- Board loads count comments without sending bodies. Opening a card with 5,000 comments takes 50 detail pages if other collections are shorter. The client holds all bodies and renders the discussion. At 1 KiB each that adds another 4.9 MiB. Even a simple ordered scan can skip a cumulative 122,500 entries over those offsets. Search loads further pages on demand.
- [Export](../apps/web/src/App.tsx) materializes and serializes the whole board for download without rendering it as a feed. Truncation would make a backup incomplete. The optimization reduces database work only. Worker and browser memory still scale with the full snapshot, excluding attachment binaries.
