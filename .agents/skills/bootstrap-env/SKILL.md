---
name: bootstrap-env
description: >-
  Guides beginner developers from a blank machine (even without Node.js, NVM/fnm,
  Bun, or Git) to a working local development environment for react-hono-template.
  Use when the user asks how to install dependencies, set up Node/NVM/Bun locally,
  fix bun install or Cloudflare CLI (cf) or local Worker startup issues, or run the project for the first time.
---

# Bootstrap Local Environment (`bootstrap-env`)

Help a beginner get `http://localhost:5173` (Web) + `http://localhost:8787` (API) running locally using **probe-first, one-question-at-a-time** guidance (inspired by `grill-me` and `superpowers` verification).

## Rules

1. **Probe silently first**: Never ask the user what OS, Node version, or Bun version they have when you can check via shell.
2. **One step & one question at a time**: Only guide installation for what is actually missing or outdated. Always mark one option `(推荐)`.
3. **Zero external accounts needed**: Emphasize that local dev runs 100% offline with local D1 SQLite, mock billing, and console OTP logs—no Cloudflare, Stripe, Resend, or LLM keys required to start.
4. **Verify before declaring done**: Confirm both dev servers start cleanly and local D1 migrations succeeded.

## Phase 0 — Silent Environment Probe

Run a single read-only probe command first:

```sh
echo "OS: $(uname -s) $(uname -m) | SHELL: $SHELL"
command -v cf && cf --version || echo "cf: MISSING"
command -v git && git --version || echo "git: MISSING"
command -v fnm && fnm --version || echo "fnm: MISSING"
command -v nvm || [ -s "$HOME/.nvm/nvm.sh" ] && echo "nvm: FOUND" || echo "nvm: MISSING"
command -v node && node -v || echo "node: MISSING"
command -v bun && bun -v || echo "bun: MISSING"
test -f apps/api/.dev.vars && echo ".dev.vars: EXISTS" || echo ".dev.vars: MISSING"
test -d node_modules && echo "node_modules: EXISTS" || echo "node_modules: MISSING"
```

Compare against repository requirements (from `package.json`):
- **Git**: required
- **Cloudflare CLI**: verify `cf --version` and `cf cli search "list D1 migrations"`. If missing, install with `npm install --global cf` after Node setup. Local development does not require `cf auth login`.
- **Node.js**: `>= 22.22.1` (required by Worker and Vite tooling even though Bun runs workspace scripts)
- **Bun**: `1.4.5` (pinned in `packageManager`)

## Phase 1 — Guided Tool Installation (Only for Missing/Outdated Items)

Walk through missing items **one at a time**, waiting for confirmation or running commands with the user's permission:

1. **Node.js missing or `< 22.22.1`**:
   - Ask which version manager they prefer:
     - **`fnm` (推荐)** — single fast binary, minimal shell setup (`curl -fsSL https://fnm.vercel.app/install | bash` on macOS/Linux, `winget install Schniz.fnm` on Windows), then `fnm install 22 && fnm default 22`.
     - **`nvm`** — classic choice (`curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash`), then `nvm install 22 && nvm alias default 22`.
     - **Official installer** — download Node 22 LTS from `https://nodejs.org`.
   - Remind them to reload their shell (`source ~/.zshrc` or open a new terminal) and re-verify `node -v`.

2. **Bun missing or not `1.4.5`**:
   - macOS/Linux: `curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.5"` (or `npm install -g bun@1.4.5` as an easy China-friendly fallback if `bun.sh` times out!).
   - Windows PowerShell: `powershell -c "irm bun.sh/install.ps1 | iex"` or `npm install -g bun@1.4.5`.
   - Re-verify `bun -v`.

3. **China Network / Registry Check**:
   - Note that the template root `.npmrc` sets `registry=https://registry.npmjs.org/`.
   - If `bun install` stalls or fails with network timeouts, ask the user whether they have a local proxy (`HTTP_PROXY`/`HTTPS_PROXY`) or prefer temporarily installing with a China mirror (`bun install --registry https://registry.npmmirror.com`).
   - Remind proxy users to set `NO_PROXY=localhost,127.0.0.1` so the local Worker server does not route local requests through their proxy.

## Phase 2 — Project Initialization & Local Database

Run (or guide the user to run) step-by-step:

1. **Install dependencies**:
   ```sh
   bun install
   ```
2. **Create `apps/api/.dev.vars`** (if missing):
   - Copy `apps/api/.dev.vars.example` → `apps/api/.dev.vars`.
   - Offer to generate a strong 32-byte random `BETTER_AUTH_SECRET` (`openssl rand -base64 32`) right away so they don't keep the placeholder.
   - Ask one optional quick question: *"本地想顺便把 AI 助手（Mock 模拟模式，不用 API Key）也打开体验吗？"*
     - **开启 Mock AI (推荐)** → set `AI_ENABLED=true` and `AI_PROVIDER=mock` in `apps/api/.dev.vars`.
     - **先不开** → leave defaults as-is.
3. In `apps/api`, follow only the **Local development** section and UUID lookup in [D1 migrations with cf](../preflight-ship/references/d1.md). Never use `db:push`, which skips FTS5 triggers.
4. **Start the dev servers**:
   ```sh
   bun run dev
   ```

## Phase 3 — Verification & First-Run Walkthrough

Verify before finishing:
- Web is serving at `http://localhost:5173` and API at `http://localhost:8787`.
- Tell the user their next 3 clicks:
  1. Open `http://localhost:5173` and register an account — **the first registered user automatically becomes Platform Admin** (`ALLOW_FIRST_USER_ADMIN=true`).
  2. Create your first Organization and Project.
  3. Know what works out of the box locally:
     - Billing runs in **Mock Mode** (`BILLING_MOCK_MODE=true`) — you can test Free → Pro upgrade with no Stripe account.
     - Email OTP / password reset links print directly in the Worker terminal (`AUTH_ALLOW_INSECURE_LOGGING=true`).
     - File attachments return `503` until local RustFS or R2 is configured (point them to the `setup-cloud` skill whenever ready).

## Common Troubleshooting

- **Stale local D1 schema errors**: Check the DB UUID, local state path and pending list in the local D1 guide. Preserve existing state unless the user explicitly requests a reset.
- **Port `8787` already in use**: Identify the port owner before stopping a stale local Worker server or `bun src/server.ts` process before running `bun run dev`.
