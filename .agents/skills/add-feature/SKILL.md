---
name: add-feature
description: >-
  Lightweight 1-to-N feature iteration workflow tailored to react-hono-template
  (fusing grill-me micro-interview with a streamlined superpowers contract,
  vertical-slice checklist, and verification gate). Use when the user wants to
  add a new business module, database table, API endpoint, frontend page, or
  AI/MCP tool on top of this template.
---

# Lightweight Feature Iteration Engine (`add-feature`)

Ship a new full-stack feature cleanly on top of `react-hono-template` without heavy spec ceremonies. Because the 0-to-1 architecture is already fixed, use a **fast 4-stage loop**: Micro-Grill → Single-Screen Contract → 6-Step Vertical Slice → Verification Gate.

## Stage 1 — Micro-Grill (3–5 Questions Max, Recommended Defaults)

Read existing similar slices first (e.g., `apps/api/src/features/labels` for a simple entity, or `apps/api/src/features/projects` for a richer org entity). Never ask what the codebase already answers.

Ask **only the undecided design branches** (1–2 questions per turn, each with a `(推荐)` option):
1. **Scope & Ownership**: Organization-scoped under `/api/orgs/:orgId/<feature>` `(推荐)` or User/Platform-scoped?
2. **Data Model & Fields**: Confirm core columns, statuses/enums, and whether soft-delete/archive is needed.
3. **Permissions**: All org members can create/edit, or `owner`/`admin` only (`requireOrgRole("owner", "admin")`)?
4. **UI Entry Point**: Main Workspace sidebar item, Organization Settings tab, or embedded section on an existing page?
5. **Optional Hooks**: Should this also be exposed to **AI Chat & Remote MCP** (via `capabilities/`, write tools automatically get HITL approval), Audit Log, or Plan Quotas?

## Stage 2 — Single-Screen Contract (Hard Gate)

Before writing code, present **one compact contract table** covering:
- Table name & columns
- API endpoints & role requirements
- Frontend route & nav slot
- Optional AI/MCP capability names
- Tests to add

Wait for a quick `"OK"` / confirmation from the user. Do NOT write bulky standalone spec docs or create git worktrees unless explicitly requested.

## Stage 3 — 6-Step Vertical Slice Execution

Follow the repository's exact invariants in order:

### Step 1: Shared Contract (`packages/shared`)
- Create `packages/shared/src/schemas/<feature>.ts` with Zod v4 schemas + exported input/query types.
- Re-export from `packages/shared/src/index.ts`.
- Add custom error codes in `packages/shared/src/api-error.ts` or plan limits in `packages/shared/src/plans.ts` if needed.

### Step 2: Dual-Dialect Database Schema & Migrations (`apps/api/src/db`)
- Create `apps/api/src/features/<feature>/schema.ts` exporting `define<Feature>Tables(kit: SchemaKit)` using `kit.sqliteTable`, `kit.text`, `kit.integer`, `kit.index`, `kit.timestampDefault`, and `kit.ref(...)` for foreign keys.
- Spread `...define<Feature>Tables(kit)` in topological order in `apps/api/src/db/define-schema.ts`.
- Re-export the new tables in **ALL THREE** barrel files:
  - `apps/api/src/db/schema.ts`
  - `apps/api/src/db/schema.sqlite.ts`
  - `apps/api/src/db/schema.pg.ts`
- Generate BOTH dialect migrations and apply locally (**NEVER edit previously committed migrations!**):
  ```sh
  cd apps/api && bun run db:generate && bun run db:generate:pg
  ```
  From `apps/api`, use the UUID lookup and **Local development** steps in [D1 migrations with cf](../preflight-ship/references/d1.md). Always pass `--local` and the dev server state path.

### Step 3: API Vertical Slice (`apps/api/src/features/<feature>/`)
- Implement `dao/`, `dto/`, `services/`, `controllers/`, `routes/`, and `module.ts` (`satisfies FeatureModule<...>`).
- Register in dependency order in **BOTH** `FEATURE_MODULES` and `ENABLED_FEATURES` inside `apps/api/src/manifest.ts` (before `aiModule`/`mcpModule` if AI consumes it).
- Chain the route statically in `apps/api/src/routes.ts` so `hc<AppType>` frontend RPC types remain intact.

### Step 4: Frontend Slice, Registry & Bilingual i18n (`apps/web/src/`)
- Add query keys to `apps/web/src/features/keys.ts` (keep import-free).
- Add data hooks in `apps/web/src/features/<feature>/data.ts` using `client` + `unwrap` (`@/lib/api`) and `useInvalidatingMutation` (`@/lib/feature-mutation`). Import DTO types via `@api/features/<feature>/dto/...`.
- Build UI components using `@workspace/ui/components/*` (do not invent custom color variables in `theme.css`).
- Add TanStack Router file under `apps/web/src/routes/_auth/orgs/$orgId/...` and regenerate `apps/web/src/routeTree.gen.ts` (`bun run --cwd apps/web build`).
- Create `apps/web/src/features/<feature>/web.ts` and register in `apps/web/src/features/registry.ts`. **CRITICAL**: Add any contributed `nav` / `settingsNav` / `paletteActions` / `mobileTabs` id to `SIDEBAR_ORDER` / `SETTINGS_ORDER` / `PALETTE_ORDER` / `MOBILE_TAB_ORDER` or startup will throw!
- Add matching **EN + ZH** translations in `apps/web/src/i18n/locales/{en,zh}/<feature>.ts` and register in both `en.ts` and `zh.ts`.

### Step 5: Optional AI & Remote MCP Capability
If requested in Stage 1:
- Add service methods to `apps/api/src/features/capabilities/types.ts` and projections to `projections.ts`.
- Define capability in `capabilities/read.ts` or `write.ts` (`effect: "read" | "write" | "destructive"`).
- Wire service in `apps/api/src/features/ai/module.ts` and add translated tool titles in `apps/web/src/i18n/locales/{en,zh}/ai.ts`.

### Step 6: Tests & Template Preset Claims
- Add API tests in `apps/api/tests/<feature>.test.ts` using `createTestDb()` (runs real migrations on in-memory `bun:sqlite`).
- **If inside the template repo itself** (`presets/` directory exists): create `presets/features/<feature>.json` claiming all new files, add it to applicable `presets/presets/*.json`, and update pinned lists in `architecture.test.ts`, `compose-order.test.ts`, `route-contributions.test.ts`, and `web-registry.test.ts`.

## Stage 4 — Verification Before Completion (Mandatory)

Never claim the feature is done until ALL four commands pass with zero errors:

```sh
bun run check && bun run typecheck && bun run build && bun run test
```
