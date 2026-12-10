---
name: preflight-ship
description: >-
  Pre-deployment verification and production safety gate mirroring GitHub
  Actions CI, production config redlines, and remote database migration
  approval checks. Use before pushing to main, releasing a new version, or
  applying remote D1/PostgreSQL migrations.
---

# Pre-Deployment Preflight & Safety Gate (`preflight-ship`)

Prevent broken production pushes by running the exact CI quality gate, scanning for leaked development/template settings, and enforcing the remote database migration approval rule before shipping.

## Phase 1 — CI Parity Checks (Local)

Run every check that `.github/workflows/ci.yml` enforces:

```sh
bun run check
bun run --cwd apps/api cf-typegen --check
bun run typecheck
bun run build
bun run test
```

Then check git invariants:
1. **No modified/deleted committed migrations**:
   ```sh
   git diff --name-status origin/main -- 'apps/api/drizzle/2*' 'apps/api/drizzle-pg/2*'
   ```
   *(Only `A` added new migrations are allowed; `M`/`D`/`R` fails CI.)*
2. **Dual-dialect schema zero-drift check**:
   ```sh
   cd apps/api && bun run db:generate && bun run db:generate:pg && git status --short drizzle drizzle-pg
   ```
   *(Must produce zero unexpected new migration files.)*
3. **Route tree up to date**:
   ```sh
   git diff --exit-code -- apps/web/src/routeTree.gen.ts
   ```

## Phase 2 — Production Config Safety Audit

Inspect `apps/api/wrangler.jsonc`, `apps/web/wrangler.jsonc`, `apps/api/r2-cors.json`, and `.github/workflows/deploy-web.yml`:

- [ ] **No local-only flags in `wrangler.jsonc`**: `BILLING_MOCK_MODE`, `AUTH_ALLOW_INSECURE_LOGGING`, `ALLOW_FIRST_USER_ADMIN`, `MCP_DCR_ENABLED` are all absent or `"false"`.
- [ ] **No template-author leftovers** *(for downstream adopters)*: Check `poco-ai.workers.dev`, template D1 `database_id`, KV `id`, R2 `S3_ENDPOINT`, and `deploy-web.yml` `VITE_API_URL`.
- [ ] **`TRUSTED_ORIGINS` explicitly set** to the production Web origin (no trailing slash).
- [ ] **`BETTER_AUTH_URL` points to the API origin** (NOT the Web origin).
- [ ] **No secrets committed in git**: `git diff --cached` / `git status` contains no `.dev.vars`, `.env`, or raw API keys.

## Phase 3 — Remote Migration Approval Gate

Check if new migrations exist under `apps/api/drizzle/` or `apps/api/drizzle-pg/` since the last deployment:
- Remind the user that **GitHub Actions `deploy-api.yml` does NOT run `db:migrate:remote` automatically**.
- **CRITICAL (`AGENTS.md`)**: If remote migrations are pending, display the exact SQL migration file(s) and **ask for explicit approval from the deployment owner** before running:
  ```sh
  cd apps/api && bun run db:migrate:remote
  ```
- After a remote D1 migration completes, ALWAYS verify the 6 FTS5 triggers are intact (D1 table rebuilds silently drop triggers!):
  ```sh
  cd apps/api && bunx wrangler d1 execute DB --remote --command "select name from sqlite_master where type='trigger' and name like '%_search_a%' order by name"
  ```
  If fewer than 6 triggers appear, restore them with:
  ```sh
  cd apps/api && bunx wrangler d1 execute DB --remote --file=drizzle/fts/search_fts.sql
  ```

## Phase 4 — Post-Deploy 3-Minute Smoke Checklist

Provide this concise checklist to verify after deploy:
1. `GET https://<api-origin>/healthz` returns `{"ok":true}` with `X-Request-Id` header.
2. Open `https://<web-origin>` → sign up / sign in works without CORS or untrusted-origin errors.
3. Refresh a nested route (e.g., `/orgs/<id>/projects`) → SPA fallback serves without 404.
4. Create a project & issue, test `Cmd+K` search, and verify light/dark + EN/ZH toggle.
5. If enabled: test R2 avatar/attachment upload (CORS), AI chat/settings, and Stripe/Webhook status.
