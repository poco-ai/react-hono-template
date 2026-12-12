---
name: setup-cloud
description: >-
  Interactive step-by-step wizard for configuring Cloudflare Workers with the cf CLI (D1, KV, R2,
  Queues, Secrets, GitHub Actions CI/CD), self-hosted Docker/PostgreSQL, and
  optional integrations (Resend email, Stripe billing, OpenAI-compatible AI,
  Google/GitHub OAuth, MCP). Use when the user wants to deploy to Cloudflare,
  set up cloud resources, configure .dev.vars/wrangler.jsonc, or connect third-party services.
---

# Cloud & Integrations Setup Wizard (`setup-cloud`)

Guide developers—including first-time Cloudflare users—through deployment and third-party configuration using a **one-question-at-a-time decision tree** while proactively blocking every known pitfall in this template.

## Rules

- Use the Cloudflare CLI (`cf`) for Cloudflare operations. Check existing resources before provisioning. For a targeted request, skip the onboarding questions and run only the relevant steps.
- Never expose token values, full auth output or secret bindings. Inspect only variable names in local env files. Use ignored local files for development and Worker secrets or GitHub Secrets for production.
- Follow AGENTS.md for remote D1 and production PostgreSQL. Confirm the target and pending changes with the deployment owner before applying them.

## Phase 0 — Context and authentication

Read `apps/api/wrangler.jsonc`, `apps/web/wrangler.jsonc`, `apps/api/r2-cors.json` and `.github/workflows/deploy-web.yml`. Check names, IDs and origins against the intended account. Do not provision cloud resources for local or self-hosted setup.

For Cloudflare, run `cf --version` and `cf auth whoami`. If missing, install the official CLI with `npm install --global cf`. Use `cf auth login` only when authentication is missing or invalid. Verify the intended profile, account and permissions before writes. Do not assume login status from a different CLI or reuse a deployment workflow as a credential source.

Use `cf cli search "describe the task"` with anonymous resource descriptions. Check the matched command's `--help` and use `--dry-run` with dummy data where supported. Keep account identifiers, domains and secrets out of discovery queries.

## Phase 1 — Decision Tree (`grill-me` Style)

Ask **one question per round** and wait for the user's answer:

1. **Q1 — Target Goal**:
   - **首次部署到 Cloudflare Workers（推荐，最省心）**
   - **仅在本地接入三方服务**（RustFS 附件 / Resend 邮件 / AI 大模型 / OAuth / Stripe / MCP）
   - **Docker Compose 自建部署**（Bun + PostgreSQL 16 + Redis 7 + RustFS + Caddy）
2. **Q2 — Cloudflare Plan Budget** *(if Cloudflare)*:
   - **Cloudflare 免费版起步（推荐新手）**: Note that `webhooks` Queues in `apps/api/wrangler.jsonc` must be supported by the selected plan. If unavailable, offer to remove the `queues` block in `wrangler.jsonc` (webhooks will gracefully fall back to in-process delivery) or trim `webhooks` via `create-app`.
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
   cf d1 create --name "$slug-db"
   cf kv namespaces create --title "$slug-kv"
   cf queues create --queue-name "$slug-webhooks"
   cf queues create --queue-name "$slug-webhooks-dlq"
   ```

2. Update API bindings explicitly. Keep `DB` with the returned D1 name and UUID, `KV` with its namespace ID, and the selected queue names in producer, consumer and dead-letter settings. Update both Worker names. Set `APP_WEB_URL` and `TRUSTED_ORIGINS` to the web origin without a trailing slash. Set `BETTER_AUTH_URL`, `PUBLIC_API_URL`, MCP URLs and the web workflow's `VITE_API_URL` to the corresponding production origins. Disable unselected AI and MCP features.
3. For R2, set `allowed.origins` in `apps/api/r2-cors.json` to the approved web origins. Review current rules before replacing them. The file already contains the top-level `rules` object.

   ```sh
   cf r2 buckets create --name "$slug-attachments"
   cf r2 buckets cors get "$slug-attachments"
   cf r2 buckets cors replace "$slug-attachments" --body "$(cat apps/api/r2-cors.json)"
   ```

   Configure `S3_ENDPOINT` as `https://<account-id>.r2.cloudflarestorage.com`, region `auto` and bucket name. Use bucket-scoped Object Read & Write credentials for `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.
4. After API binding edits run `bun run --cwd apps/api cf-typegen`, the repository's required declaration generator. Check the generated diff.
5. Set secrets only for the intended Worker. For an existing Worker use the interactive prompt, or pipe the value from a trusted secret provider. Do not put secret values in arguments or logs. For initial deployment use the supported secret injection mechanism before serving traffic.

   ```sh
   cf workers secrets update BETTER_AUTH_SECRET --worker "$api_worker" --type secret_text
   ```

   - Selected optional groups (MUST set all keys in a group or none):
     - Resend: `RESEND_API_KEY`, `EMAIL_FROM` (verified domain required)
     - AI: `AI_API_KEY` (+ ensure `AI_MODEL` is in `AI_MODEL_ALLOWLIST` if set)
     - Stripe: `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` (webhook URL `<api-origin>/api/stripe/webhook` with `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`)
     - OAuth: `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (callback `<api-origin>/api/auth/callback/{github,google}`)
6. Follow [D1 migrations with cf](../preflight-ship/references/d1.md) from `apps/api`. Inspect the pending files and obtain approval before applying. Verify the target before switching a live binding.
7. Deploy only when authorized. Check the configuration in each app separately.
   - This template ships JSONC Worker configs. Use the existing deployment workflows for this layout. The web build requires `VITE_API_URL="$api_origin"`. A branch deployment can be overwritten by the next main deployment, so keep the binding in sync with the release branch.
   - For an explicitly requested conversion, run `cf migrate --dry-run` in each app first. Review changes to scripts, dependencies, lockfile, bindings, migration patterns and SPA fallback before `cf migrate`. Do not convert the project merely to authenticate or manage resources.
   - With a verified `cloudflare.config.ts`, use `cf workers types`, `cf dev` and `cf deploy` from the corresponding project. For web, set `VITE_API_URL` at build time and verify the output path. See the [Cloudflare CLI guide](https://developers.cloudflare.com/cf/).
   - Check `cf workers deployments list --worker "$api_worker"` and `cf workers versions get "$version_id" --worker "$api_worker"`. Inspect only the active version's DB binding and verify the API health and bootstrap endpoints.
8. Keep `ALLOW_FIRST_USER_ADMIN` disabled. Only promote an explicitly approved, verified account. From the D1 guide's shell, check the exact user and target first, then bind the value as a parameter.

   ```sh
   cf d1 query "$db" --sql "UPDATE user SET role = 'admin' WHERE email = ? AND email_verified = 1" --params "$approved_email"
   ```

9. For GitHub deployment workflows configure `CLOUDFLARE_ACCOUNT_ID` and a least-privileged `CLOUDFLARE_API_TOKEN` as repository secrets. Local cf OAuth does not configure CI.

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
