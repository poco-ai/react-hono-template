---
name: customize-starter
description: >-
  Guides developers through turning react-hono-template into their own branded
  application: selecting a preset or scaffolding via create-app, rebranding name,
  logo, domain, landing copy, and swapping the theme using tweakcn.com. Use when
  the user wants to rebrand the template, scaffold a new project with create-app,
  pick features/presets, or change the visual theme.
---

# Customize & Rebrand Starter (`customize-starter`)

Turn `react-hono-template` into the user's own branded product in minutes using a short `grill-me` interview followed by a clean, deterministic rebranding pass.

## Phase 1 — 3-Question Alignment (`grill-me` Style)

Ask **one question at a time** with recommended defaults:

1. **Q1 — Starting Strategy**:
   - **直接改造当前仓库（推荐已 clone / 使用 GitHub Template 的用户）**
   - **用 `bun run create-app` 裁剪生成全新目录** — *Note: target directory MUST be outside the template repo (e.g., `../my-app`, NEVER `./my-app` inside the template root!)*
2. **Q2 — Feature Preset** *(if using `create-app`)*:
   Present presets in plain language:
   - **`saas`（推荐商业 SaaS）**: 组织、任务协作、附件、Webhook、订阅计费、API Key、OpenAPI。
   - **`ai`（推荐 AI / Agent 应用）**: `saas` + 应用内流式 AI 助手（带写入审批）+ 远程 MCP。
   - **`minimal`**: 仅保留核心组织与基础任务协作（9 个模块）。
   - **`auth-hub`**: 独立 OAuth 2.1 / OIDC 账号中心与计费中心（在 `minimal` 基础上增加 `oauth-provider` 与 `billing`）。
   - **`full`**: 与当前模板完全一致（27 个模块）。
   - Run: `bun run create-app ../<project-slug> --preset <preset> --verify`
3. **Q3 — Brand Identity & Theme**:
   Ask for:
   - **应用名称**（e.g., `Acme Studio`）与**简短英文 slug**（e.g., `acme-studio`）
   - **默认语言偏好**（中英双语保留，默认跟随浏览器/指定语言）
   - **视觉主题**: Explain that `packages/ui/src/styles/theme.css` is **100% drop-in compatible with [tweakcn.com](https://tweakcn.com/)**:
     - Keep the clean `default` theme (推荐先启动再换肤), OR
     - Have the user pick any theme on `https://tweakcn.com/`, copy the CSS export, and paste it here so you can replace `packages/ui/src/styles/theme.css` cleanly without inventing custom CSS variables.

## Phase 2 — Deterministic Rebranding Checklist

Update all brand touchpoints consistently (never leave `"React Hono Template"` or `"Acme"` behind unless requested):

1. **Brand Config / Title / Storage**:
   - `apps/web/src/lib/brand.ts` *(if present)*, otherwise `apps/web/src/lib/use-document-title.ts` (`BASE_TITLE`), `apps/web/index.html` (`<title>`), `apps/web/src/components/platform-layout.tsx`, and `packages/ui/src/components/sidebar.tsx` (`SIDEBAR_WIDTH_STORAGE_KEY`).
2. **Logo & Favicon**:
   - `apps/web/src/components/logo.tsx` and `apps/web/public/favicon.svg`.
3. **Landing Page & Locales**:
   - `apps/web/src/pages/landing.tsx` + `apps/web/src/i18n/locales/en/landing.ts` & `zh/landing.ts` (keep EN/ZH keys 100% aligned!).
4. **Package & Worker Names**:
   - Renaming configuration does not rename remote resources. For authorized provisioning, follow [setup-cloud](../setup-cloud/SKILL.md) with `bun x cf`. Regenerate API bindings with `bun run --cwd apps/api cf-typegen` after editing the API configuration.
   - Root `package.json` `"name"`, `apps/api/cloudflare.config.ts` `worker.name`, `apps/web/cloudflare.config.ts` `worker.name`, `apps/api/src/features/mcp/server.ts` server name (if MCP enabled).
5. **Theme Swap *(if user provided tweakcn CSS)***:
   - Replace `packages/ui/src/styles/theme.css` with the user's `tweakcn.com` export (keep `@import "tailwindcss"` and `@layer base` inside `globals.css` rather than duplicating them if needed; verify fonts load cleanly).

## Phase 3 — Verification Gate

Run and verify zero errors:

```sh
bun run check && bun run typecheck && bun run build && bun run test
```

Also grep for leftover template placeholders (`git grep -n "React Hono Template" apps/web/src apps/web/index.html`) and report what was updated.
