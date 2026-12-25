# Tact Repository Rules

## Shipping Changes (Commit, Push, and Deploy Live)

After implementing and verifying any requested change in this repository:

1. **Verify locally** before shipping:
   ```bash
   npm test && npm run typecheck && npm run build
   ```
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
