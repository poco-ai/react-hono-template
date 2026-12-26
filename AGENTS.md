# Agent Guide (`react-hono-template`)

> **CRITICAL RULE**: Consult the deployment owner before applying a remote database migration (`bun run db:migrate:remote` or production `db:migrate:pg`).

## Architecture Map

This is a Bun + Turborepo full-stack SaaS & AI/MCP template (default showcase: Mini Linear issue tracker) running on **Cloudflare Workers + D1 + KV + R2** (via the Cloudflare CLI `cf`) or **self-hosted Bun + SQLite/PostgreSQL (+ optional Redis + optional S3/RustFS)**.

- `apps/api`: Hono API with two-phase modular composition (`src/core/compose.ts`, `src/manifest.ts`, `src/routes.ts`), configured by `cloudflare.config.ts` and `vite.config.ts`.
- `apps/web`: React 19 + Vite + TanStack Router/Query + Tailwind CSS v4 + Base UI / shadcn (`src/features/registry.ts`), configured by `cloudflare.config.ts` and `vite.config.ts`.
- `packages/shared`: Shared Zod v4 schemas, plan quotas (`plans.ts`, `quota.ts`), error codes (`api-error.ts`), and unit tests (`packages/shared/tests`).
- `packages/ui`: Shared UI primitives & `tweakcn.com`-compatible theme (`src/styles/theme.css` — keep 100% drop-in compatible with `tweakcn.com` exports).
- `packages/create-app` & `presets/`: Preset-based project scaffolding & AST trimming CLI (`bun run create-app`).

## Non-Negotiable Invariants

1. **Single-definition dual-dialect DB**: Define tables only via `SchemaKit` (`kit.sqliteTable`, `kit.ref`, `kit.timestampDefault`) in `apps/api/src/features/<id>/schema.ts`. Spread in topological order in `apps/api/src/db/define-schema.ts`, and re-export from ALL THREE barrels: `schema.ts`, `schema.sqlite.ts`, `schema.pg.ts`.
2. **Dual migrations & immutability**: Always generate BOTH dialects (`bun run --cwd apps/api db:generate && bun run --cwd apps/api db:generate:pg`) and apply locally via `db:migrate:local` (runs `bun x cf d1 migrations apply --local`, never `db:push`, which skips FTS5 triggers). NEVER edit or delete already-committed `drizzle/2*/**` or `drizzle-pg/2*/**` files.
3. **API composition roots**: Register new modules in strict dependency order in BOTH `FEATURE_MODULES` and `ENABLED_FEATURES` (`apps/api/src/manifest.ts`), and chain routes statically in `apps/api/src/routes.ts` so `hc<AppType>` RPC type inference stays intact.
4. **Web feature registry & routing**: Register web feature declarations in `apps/web/src/features/registry.ts`. Any contributed `nav`, `settingsNav`, `paletteActions`, or `mobileTabs` id MUST also be added to `SIDEBAR_ORDER`, `SETTINGS_ORDER`, `PALETTE_ORDER`, or `MOBILE_TAB_ORDER` (missing ids throw at startup). Commit regenerated `apps/web/src/routeTree.gen.ts`.
5. **Bilingual i18n parity**: Keep `apps/web/src/i18n/locales/en/` and `zh/` 100% key-aligned (TypeScript enforces `zh` matches `typeof en`).
6. **Cloudflare bindings**: After editing `apps/api/cloudflare.config.ts`, run `bun run --cwd apps/api cf-typegen` (`cf workers types`) so `.cloudflare/types` stays in sync.
7. **Theme compatibility**: Never invent ad-hoc color variables in `packages/ui/src/styles/theme.css`; swap themes by pasting exports from `https://tweakcn.com/`.
8. **Template repo preset claims**: Inside the template repo itself (where `presets/` exists), claim new feature files in `presets/features/<id>.json` and update pinned assertions in `architecture.test.ts`, `compose-order.test.ts`, `route-contributions.test.ts`, and `web-registry.test.ts`.

## Built-In Workspace Skills (`.agents/skills/`)

- `bootstrap-env`: Zero-to-running local environment setup (Node/fnm/nvm, Bun 1.4.5, China network fallback, `.dev.vars`, local D1 via `cf`).
- `setup-cloud`: Interactive Cloudflare Workers (`cf` CLI) / Docker self-host & third-party service setup (D1/KV/R2/Queues/Resend/Stripe/AI/OAuth/MCP).
- `customize-starter`: Preset selection (`create-app`), rebranding, and `tweakcn.com` theme swapping.
- `add-feature`: Lightweight 1→N feature iteration loop (3–5 questions → single-screen contract → vertical slice → full verification).
- `preflight-ship`: Pre-deployment CI parity gate, production safety checks, and remote migration approval gate.

## Verification Commands

```sh
bun run check       # Biome CI (format + lint + assist, warnings are errors)
bun run typecheck   # Full-repo TypeScript check (runs cf-typegen first)
bun run build       # Web tsc + Vite build + CSS check
bun run test        # packages/shared + create-app + API + Web tests
```
