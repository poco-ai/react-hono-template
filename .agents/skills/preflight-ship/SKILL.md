---
name: preflight-ship
description: >-
  Pre-deployment verification and production safety gate mirroring GitHub
  Actions CI, production config redlines, and remote database migration
  approval checks. Use before pushing to main, releasing a new version, or
  applying remote D1 migrations with the cf CLI or production PostgreSQL migrations.
---

# Pre-Deployment Preflight & Safety Gate (`preflight-ship`)

Prevent broken production pushes by running the exact CI quality gate, scanning for leaked development/template settings, and enforcing the remote database migration approval rule before shipping.

## Phase 1 — CI Parity Checks (Local)

Run every check that `.github/workflows/ci.yml` enforces:

```sh
bun run check
bun run --cwd apps/api cf-typegen
bun run typecheck
bun run build
bun run test
```

Then check git and Docker invariants:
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
4. **Docker config & image check** *(when Docker is available)*:
   ```sh
   docker compose config --quiet
   docker build -f apps/api/Dockerfile .
   ```

## Phase 2 — Production Config Safety Audit

Inspect `apps/api/cloudflare.config.ts`, `apps/web/cloudflare.config.ts`, `apps/api/r2-cors.json`, and `.github/workflows/deploy-web.yml`:

- [ ] **No local-only flags in `cloudflare.config.ts`**: `BILLING_MOCK_MODE`, `AUTH_ALLOW_INSECURE_LOGGING`, `ALLOW_FIRST_USER_ADMIN`, `MCP_DCR_ENABLED`, and `OAUTH_DCR_ENABLED` are all absent or `"false"`.
- [ ] **No template-author leftovers** *(for downstream adopters)*: Check `poco-ai.workers.dev`, template D1 `DB.id`, KV `id`, R2 `S3_ENDPOINT`, and `r2-cors.json` origins.
- [ ] **`deploy-web.yml` reads `vars.VITE_API_URL`**: Verify the `VITE_API_URL` GitHub variable is configured (no hardcoded author URL).
- [ ] **`TRUSTED_ORIGINS` explicitly set** to the production Web origin (no trailing slash).
- [ ] **`BETTER_AUTH_URL` points to the API origin** (NOT the Web origin).
- [ ] **No secrets committed in git**: `git diff --cached` / `git status` contains no `.dev.vars`, `.env`, or raw API keys.

## Phase 3 — Remote Migration Approval Gate

Use [D1 migrations with cf](references/d1.md) to inspect the actual remote
pending list, obtain approval, apply and verify. The API deploy workflow does
not apply migrations. Use `bun x cf auth whoami` to check the active Cloudflare
session. Do not repurpose AI configuration or deployment workflows to migrate D1.

For self-hosted PostgreSQL, review the pending SQL and obtain explicit deployment
owner approval before running `bun run --cwd apps/api db:migrate:pg` against production.

## Phase 4 — Post-Deploy 3-Minute Smoke Checklist

Provide this concise checklist to verify after deploy:
1. `GET https://<api-origin>/healthz` returns `{"ok":true}` with `X-Request-Id` header.
2. Open `https://<web-origin>` → sign up / sign in works without CORS or untrusted-origin errors.
3. Refresh a nested route (e.g., `/orgs/<id>/projects`) → SPA fallback serves without 404.
4. Create a project & issue, test `Cmd+K` search, and verify light/dark + EN/ZH toggle.
5. If enabled: test R2 avatar/attachment upload (CORS), AI chat/settings, and Stripe/Webhook status.
