---
name: setup-cloud
description: >-
  Interactive step-by-step wizard for configuring Cloudflare Workers with the cf CLI (D1, KV, R2,
  Queues, Secrets, GitHub Actions CI/CD), self-hosted Docker/PostgreSQL, and
  optional integrations (Resend email, Stripe billing, OpenAI-compatible AI,
  Google/GitHub OAuth, MCP). Use when the user wants to deploy to Cloudflare,
  set up cloud resources, configure .dev.vars/cloudflare.config.ts, or connect third-party services.
---

# Cloud & Integrations Setup Wizard (`setup-cloud`)

Guide developers—including first-time Cloudflare users—through deployment and third-party configuration using a **one-question-at-a-time decision tree** while proactively blocking every known pitfall in this template.

## Rules

- Use the repo-pinned Cloudflare CLI via `bun x cf` for all Cloudflare operations. Check existing resources before provisioning. For a targeted request, skip the onboarding questions and run only the relevant steps.
- Never expose token values, full auth output or secret bindings. Inspect only variable names in local env files. Use ignored local files for development and Worker secrets or GitHub Secrets for production.
- Follow AGENTS.md for remote D1 and production PostgreSQL. Confirm the target and pending changes with the deployment owner before applying them.

## Phase 0 — Context and authentication

Read `apps/api/cloudflare.config.ts`, `apps/web/cloudflare.config.ts`, `apps/api/r2-cors.json`, and `.github/workflows/deploy-web.yml`. Check names, IDs, and origins against the intended account. Do not provision cloud resources for local or self-hosted setup.

For Cloudflare, run `bun x cf --version` and `bun x cf auth whoami`. Use `bun x cf auth login` only when authentication is missing or invalid. Verify the intended profile, account, and permissions before writes. Do not reuse a deployment workflow as a credential source.

Use `bun x cf cli search "describe the task"` with anonymous resource descriptions. Check the matched command's `--help` and use `--dry-run` with dummy data where supported. Keep account identifiers, domains, and secrets out of discovery queries.

## Phase 1 — Decision Tree (`grill-me` Style)

Ask **one question per round** and wait for the user's answer:

1. **Q1 — Target Goal**:
   - **首次部署到 Cloudflare Workers（推荐，最省心）**
   - **仅在本地接入三方服务**（RustFS 附件 / Resend 邮件 / AI 大模型 / OAuth / Stripe / MCP）
   - **Docker Compose 自建部署**（Bun + PostgreSQL 16 + Redis 7 + RustFS + Caddy）
2. **Q2 — Cloudflare Plan Budget** *(if Cloudflare)*:
   - **Cloudflare 免费版起步（推荐新手）**: Note that `webhooks` Queues in `apps/api/cloudflare.config.ts` must be supported by the selected plan. If unavailable, offer to remove the `triggers.queue(...)` and `WEBHOOK_QUEUE` binding in `cloudflare.config.ts` (webhooks will gracefully fall back to in-process delivery) or trim `webhooks` via `create-app`.
   - **Cloudflare Workers Paid**: Keep Queues + DLQ for full async webhook retries.
3. **Q3 — Optional Integrations** *(multi-select, start minimal if unsure)*:
   - **无额外三方服务，先跑通最小线上版（推荐第一步）**
   - **R2 对象存储**（头像、组织 Logo、任务附件）
   - **Resend 邮件**（邮箱验证码、重置密码、组织邀请邮件；注意本模板仅支持 Resend，无 SMTP）
   - **AI 大模型**（OpenAI-compatible 接口，如 SiliconFlow / OpenRouter / DeepSeek）
   - **Stripe 订阅支付**
   - **GitHub / Google 社交登录**
   - **远程 MCP**（给 Claude Desktop / Cursor 接入）

## Phase 2A — Cloudflare First-Time Deployment Runbook

Use the chosen project slug as `$slug`, API Worker name as `$api_worker` and API origin as `$api_origin`. Run examples from the repository root unless specified.

1. Create only missing resources for the selected features. Skip Queues when webhooks are omitted or synchronous.

   ```sh
   bun x cf d1 create --name "$slug-db"
   bun x cf kv namespaces create --title "$slug-kv"
   bun x cf queues create --queue-name "$slug-webhooks"
   bun x cf queues create --queue-name "$slug-webhooks-dlq"
   ```

2. Update API bindings explicitly in `apps/api/cloudflare.config.ts` (and Worker name in `apps/web/cloudflare.config.ts`). Keep `DB` with the returned D1 name and UUID, `KV` with its namespace ID, and the selected queue names in producer, consumer, and dead-letter settings. Set `APP_WEB_URL` and `TRUSTED_ORIGINS` to the web origin without a trailing slash. Set `BETTER_AUTH_URL`, `PUBLIC_API_URL`, and enabled OAuth / MCP URLs to the corresponding production origins. Disable unselected AI, OAuth, and MCP features.
3. For R2, set `allowed.origins` in `apps/api/r2-cors.json` to the approved web origins (keep `methods` limited to `["GET", "PUT", "HEAD"]`). Review current rules before replacing them. The file already contains the top-level `rules` object.

   ```sh
   bun x cf r2 buckets create --name "$slug-attachments"
   bun x cf r2 buckets cors get "$slug-attachments"
   bun x cf r2 buckets cors replace "$slug-attachments" --body "$(cat apps/api/r2-cors.json)"
   ```

   Configure `S3_ENDPOINT` as `https://<account-id>.r2.cloudflarestorage.com`, region `auto`, and bucket name. Use bucket-scoped Object Read & Write credentials for `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.
4. After API binding edits run `bun run --cwd apps/api cf-typegen`, the repository's required declaration generator (outputs to `.cloudflare/types`). Check `bun run typecheck`.
5. Set secrets only for the intended Worker. Pipe the value from a trusted secret provider or interactive prompt — never put secret values in command-line arguments or logs.

   ```sh
   bun x cf workers secrets update BETTER_AUTH_SECRET --worker "$api_worker" --type secret_text
   ```

   - Selected optional groups (MUST set all keys in a group or none):
     - Resend: `RESEND_API_KEY`, `EMAIL_FROM` (verified domain required)
     - AI: `AI_API_KEY` (+ ensure `AI_MODEL` is in `AI_MODEL_ALLOWLIST` if set)
     - Stripe: `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` (webhook URL `<api-origin>/api/stripe/webhook` with `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`)
     - OAuth: `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (callback `<api-origin>/api/auth/callback/{github,google}`)
     - Turnstile: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`
6. Follow [D1 migrations with cf](../preflight-ship/references/d1.md) from `apps/api`. Inspect the pending files and obtain approval before applying. Verify the target before switching a live binding.
7. Deploy only when authorized:
   - API: from `apps/api`, run `bun x cf deploy`.
   - Web: from `apps/web`, run `VITE_API_URL="$api_origin" bun run build && bun x cf deploy ./dist`.
   - Check `bun x cf workers deployments list --worker "$api_worker"` and `bun x cf workers versions get "$version_id" --worker "$api_worker"`. Verify the API `/healthz` and `/readyz` endpoints.
8. Keep `ALLOW_FIRST_USER_ADMIN` disabled. Only promote an explicitly approved, verified account. From the D1 guide's shell, check the exact user and target first, then bind the value as a parameter:

   ```sh
   bun x cf d1 query "$db" --sql "UPDATE user SET role = 'admin' WHERE email = ? AND email_verified = 1" --params "$approved_email"
   ```

9. For GitHub deployment workflows configure `CLOUDFLARE_ACCOUNT_ID` and a least-privileged `CLOUDFLARE_API_TOKEN` as repository/environment secrets, and set `VITE_API_URL` (plus optional `API_URL` for post-deploy `/healthz` smoke check) as repository/environment variables. Local `cf` OAuth does not configure CI.

## Phase 2B — Local Optional Integrations Gotchas

When configuring `apps/api/.dev.vars` locally, enforce these rules:
- **Local Attachments (RustFS)**: Run `docker compose up -d rustfs && docker compose run --rm --no-deps rustfs-init`, use `S3_REGION=us-east-1` (NOT `auto`, which breaks SigV4 on RustFS/MinIO!).
- **Local OAuth / MCP Conflict**: Vite only proxies `/api/*`, NOT `/mcp` or `/.well-known/*`. When `MCP_ENABLED=true` or `OAUTH_PROVIDER_ENABLED=true` locally, set `BETTER_AUTH_URL=http://localhost:8787` AND update local GitHub/Google OAuth callbacks to `http://localhost:8787/api/auth/callback/...`.
- **Local AI Mock**: Set `AI_ENABLED=true` and `AI_PROVIDER=mock` (no API key required).

## Phase 2C — Docker Self-Host Quick Path

If user chose Docker Compose:
1. Build web static bundle first (otherwise Caddy serves an empty `/srv`!): `bun run --cwd apps/web build`.
2. Provide a strong random `BETTER_AUTH_SECRET` (32+ chars) via `.env` or shell environment (Compose defaults to a placeholder that the API startup guard rejects), disable `BILLING_MOCK_MODE`, and configure HTTPS + HSTS in `deploy/Caddyfile` before internet exposure.
3. Start stack: `BETTER_AUTH_SECRET="$(openssl rand -hex 32)" docker compose up -d --build --wait` → open `http://localhost:8080`.
