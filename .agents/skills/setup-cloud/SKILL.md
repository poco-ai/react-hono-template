---
name: setup-cloud
description: >-
  Interactive step-by-step wizard for configuring Cloudflare Workers (D1, KV, R2,
  Queues, Secrets, GitHub Actions CI/CD), self-hosted Docker/PostgreSQL, and
  optional integrations (Resend email, Stripe billing, OpenAI-compatible AI,
  Google/GitHub OAuth, MCP). Use when the user wants to deploy to Cloudflare,
  set up cloud resources, configure .dev.vars/wrangler.jsonc, or connect third-party services.
---

# Cloud & Integrations Setup Wizard (`setup-cloud`)

Guide developers—including first-time Cloudflare users—through deployment and third-party configuration using a **one-question-at-a-time decision tree** while proactively blocking every known pitfall in this template.

## Rules

1. **Scan existing config first**: Read `apps/api/wrangler.jsonc`, `apps/web/wrangler.jsonc`, `apps/api/r2-cors.json`, `.github/workflows/deploy-web.yml`, and `apps/api/.dev.vars`, and check `bunx wrangler whoami` before asking questions.
2. **One decision at a time with recommended defaults**: Never dump a 20-step wall of instructions at once.
3. **Never write secrets into tracked files**: Secrets (`BETTER_AUTH_SECRET`, `AI_API_KEY`, `RESEND_API_KEY`, `STRIPE_*`, `S3_*_KEY`, OAuth secrets) ONLY go into `apps/api/.dev.vars` (local) or `bunx wrangler secret put` / GitHub Secrets (production).
4. **Remote migration human-approval gate**: Per `AGENTS.md`, ALWAYS explicitly ask and wait for user approval before running `bun run db:migrate:remote` or production `db:migrate:pg`.

## Phase 0 — Silent Context Probe

Inspect:
- `apps/api/wrangler.jsonc` (check if still using template defaults like `react-hono-api`, `92f43dc5-...`, `poco-ai.workers.dev`, `queues`).
- `apps/web/wrangler.jsonc` and `.github/workflows/deploy-web.yml` (`VITE_API_URL`).
- `bunx wrangler whoami` (check whether logged into Cloudflare).

## Phase 1 — Decision Tree (`grill-me` Style)

Ask **one question per round** and wait for the user's answer:

1. **Q1 — Target Goal**:
   - **首次部署到 Cloudflare Workers（推荐，最省心）**
   - **仅在本地接入三方服务**（RustFS 附件 / Resend 邮件 / AI 大模型 / OAuth / Stripe / MCP）
   - **Docker Compose 自建部署**（Bun + PostgreSQL 16 + Redis 7 + RustFS + Caddy）
2. **Q2 — Cloudflare Plan Budget** *(if Cloudflare)*:
   - **Cloudflare 免费版起步（推荐新手）**: Note that `webhooks` Queues in `apps/api/wrangler.jsonc` require **Workers Paid ($5/mo)**. Offer to comment out/remove the `queues` block in `wrangler.jsonc` (webhooks will gracefully fall back to in-process delivery) or trim `webhooks` via `create-app`.
   - **Cloudflare Workers Paid ($5/mo)**: Keep Queues + DLQ for full async webhook retries.
3. **Q3 — Optional Integrations** *(multi-select, start minimal if unsure)*:
   - **无额外三方服务，先跑通最小线上版（推荐第一步）**
   - **R2 对象存储**（头像、组织 Logo、任务附件）
   - **Resend 邮件**（邮箱验证码、重置密码、组织邀请邮件；注意本模板仅支持 Resend，无 SMTP）
   - **AI 大模型**（OpenAI-compatible 接口，如 SiliconFlow / OpenRouter / DeepSeek）
   - **Stripe 订阅支付**
   - **GitHub / Google 社交登录**
   - **远程 MCP**（给 Claude Desktop / Cursor 接入）

## Phase 2A — Cloudflare First-Time Deployment Runbook

Execute step-by-step, verifying each step before moving on:

1. **Cloudflare Login**:
   - If `bunx wrangler whoami` is unauthenticated, run `bunx wrangler login` (remind China users they need browser proxy access to `dash.cloudflare.com`).
2. **Pick Worker Names & Domains**:
   - Ask for project slug (e.g., `my-saas` → `my-saas-api` and `my-saas-web`, or custom domains).
3. **Provision Core Bindings & Update `wrangler.jsonc`**:
   - D1: `bunx wrangler d1 create <slug>-db` → update `database_name` and `database_id` in `apps/api/wrangler.jsonc` (**keep `"binding": "DB"`**).
   - KV: `cd apps/api && bunx wrangler kv namespace create <slug>-kv --binding KV --update-config`.
   - Queues *(Paid plan only)*: `bunx wrangler queues create <slug>-webhooks` and `bunx wrangler queues create <slug>-webhooks-dlq` → update producer, consumer, and `dead_letter_queue`.
   - Update `apps/api/wrangler.jsonc` `vars` (replace ALL `poco-ai.workers.dev` URLs!):
     - `APP_WEB_URL`: `https://<web-origin>`
     - `TRUSTED_ORIGINS`: `https://<web-origin>` (**CRITICAL**: no trailing slash; omitting this breaks CORS & Better Auth!)
     - `BETTER_AUTH_URL`: `https://<api-origin>` (**must be API origin, NOT Web origin**)
     - `PUBLIC_API_URL`: `https://<api-origin>`
     - Disable unused `AI_ENABLED="false"` / `MCP_ENABLED="false"` if not selected, or update `MCP_*` URLs.
   - Update `apps/web/wrangler.jsonc` `"name"` and `.github/workflows/deploy-web.yml` `VITE_API_URL`.
   - **Mandatory typegen** (CI fails `cf-typegen --check` otherwise):
     ```sh
     bun run --cwd apps/api cf-typegen
     ```
4. **R2 Storage *(if selected)***:
   - `bunx wrangler r2 bucket create <slug>-attachments`
   - Update `S3_ENDPOINT` (`https://<account-id>.r2.cloudflarestorage.com`), `S3_REGION="auto"`, `S3_BUCKET` in `apps/api/wrangler.jsonc`.
   - Update `apps/api/r2-cors.json` `AllowedOrigins` with `https://<web-origin>`, then run:
     ```sh
     cd apps/api && bunx wrangler r2 bucket cors set <slug>-attachments --file r2-cors.json
     ```
   - Guide user to create an R2 API Token (Object Read & Write) in Cloudflare Dashboard → `wrangler secret put S3_ACCESS_KEY_ID` & `S3_SECRET_ACCESS_KEY`.
5. **Upload Worker Secrets** (run in `apps/api`):
   - Mandatory: `bunx wrangler secret put BETTER_AUTH_SECRET` (suggest generating with `openssl rand -base64 32`).
   - Selected optional groups (MUST set all keys in a group or none):
     - Resend: `RESEND_API_KEY`, `EMAIL_FROM` (verified domain required)
     - AI: `AI_API_KEY` (+ ensure `AI_MODEL` is in `AI_MODEL_ALLOWLIST` if set)
     - Stripe: `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` (webhook URL `<api-origin>/api/stripe/webhook` with `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`)
     - OAuth: `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (callback `<api-origin>/api/auth/callback/{github,google}`)
6. **Remote D1 Migration (APPROVAL REQUIRED)**:
   - **Stop and ask the user explicitly** before running:
     ```sh
     cd apps/api && bun run db:migrate:remote
     ```
   - After approval & execution, verify the 6 FTS5 search triggers exist:
     ```sh
     cd apps/api && bunx wrangler d1 execute DB --remote --command "select name from sqlite_master where type='trigger' and name like '%_search_a%' order by name"
     ```
7. **Deploy API & Web**:
   - API: `cd apps/api && bun run deploy`
   - Web (**CRITICAL**: pass `VITE_API_URL` directly to `bun run deploy` because `deploy` runs `bun run build` internally!):
     ```sh
     cd apps/web && VITE_API_URL=https://<api-origin> bun run deploy
     ```
8. **Promote First Production Platform Admin**:
   - Remind user `ALLOW_FIRST_USER_ADMIN` stays off in production (`config-safety.test.ts` enforces this).
   - After registering on their live site, promote via D1:
     ```sh
     cd apps/api && bunx wrangler d1 execute DB --remote --command "UPDATE user SET role = 'admin' WHERE email = 'you@example.com'"
     ```
9. **GitHub Actions CI/CD *(optional)***:
   - Guide user to add `CLOUDFLARE_API_TOKEN` (permissions: Workers Scripts, D1, Workers KV, R2, Queues if used) and `CLOUDFLARE_ACCOUNT_ID` in GitHub Repo Settings → Secrets.

## Phase 2B — Local Optional Integrations Gotchas

When configuring `apps/api/.dev.vars` locally, enforce these rules:
- **Local Attachments (RustFS)**: Run `docker compose up -d rustfs && docker compose run --rm --no-deps rustfs-init`, use `S3_REGION=us-east-1` (NOT `auto`, which breaks SigV4 on RustFS/MinIO!).
- **Local MCP + OAuth Conflict**: Vite only proxies `/api/*`, NOT `/mcp` or `/.well-known/*`. When `MCP_ENABLED=true` locally, set `BETTER_AUTH_URL=http://localhost:8787` AND update local GitHub/Google OAuth callbacks to `http://localhost:8787/api/auth/callback/...`.
- **Local AI Mock**: Set `AI_ENABLED=true` and `AI_PROVIDER=mock` (no API key required).

## Phase 2C — Docker Self-Host Quick Path

If user chose Docker Compose:
1. Build web static bundle first (otherwise Caddy serves an empty `/srv`!): `bun run --cwd apps/web build`.
2. Copy `apps/api/env.server.example` to a production env file and replace `BETTER_AUTH_SECRET`, disable `BILLING_MOCK_MODE`, and configure HTTPS in `deploy/Caddyfile` before internet exposure.
3. Start stack: `docker compose up -d --build --wait` → open `http://localhost:8080`.
