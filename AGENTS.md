# Tact Repository Rules

## Shipping Changes (Commit, Push, and Deploy Live)

After implementing and verifying any requested change in this repository:

1. **Verify locally** before shipping (runs tests, typecheck, and build in parallel):
   ```bash
   npm run verify
   ```
   - **Headless-first verification**: verify API/D1 behavior via `vitest`, `curl`, or `wrangler d1 execute` rather than polling macOS Safari Accessibility trees; use a browser only for visual layout checks.
2. **Commit and push to GitHub (`origin main`)**:
   - Keep commits small, focused, and clearly described.
   - Never stage or commit local/secret files (`.dev.vars`, `wrangler.local.jsonc`, `.wrangler/`).
   - Push verified commits to the GitHub remote (`git push origin main`).
3. **Deploy live to the web**:
   - If any new SQL migrations were added under `apps/api/migrations/`, apply them first with `npm run db:migrate:remote`.
   - Deploy the production Worker and static SPA assets using:
     ```bash
     npm run deploy
     ```
   - `npm run deploy` uses the gitignored `wrangler.local.jsonc`. Never deploy the development `wrangler.jsonc`.
   - Report the pushed commit SHA(s) and live deployment status/URL to the user.
