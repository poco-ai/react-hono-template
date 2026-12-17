import assert from "node:assert/strict";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { REPO_ROOT } from "../src/manifest";
import {
	DEFAULT_RUNTIME,
	generateAuthSecret,
	parseRuntime,
	RUNTIME_PROFILE_OPTIONS,
	RUNTIME_PROFILES,
	runtimeNextSteps,
	runtimeSelectOptions,
	writeRuntimeEnv,
} from "../src/runtime";

function fixture(t: TestContext): string {
	const directory = mkdtempSync(path.join(tmpdir(), "create-app-runtime-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	mkdirSync(path.join(directory, "apps/api"), { recursive: true });
	copyFileSync(
		path.join(REPO_ROOT, "apps/api/.dev.vars.example"),
		path.join(directory, "apps/api/.dev.vars.example"),
	);
	copyFileSync(
		path.join(REPO_ROOT, "apps/api/env.server.example"),
		path.join(directory, "apps/api/env.server.example"),
	);
	copyFileSync(
		path.join(REPO_ROOT, "apps/api/env.sqlite.example"),
		path.join(directory, "apps/api/env.sqlite.example"),
	);
	return directory;
}

test("parseRuntime: trims valid profiles and rejects unknown ones", () => {
	assert.equal(DEFAULT_RUNTIME, "cloudflare");
	for (const profile of RUNTIME_PROFILES) {
		assert.equal(parseRuntime(`  ${profile}  `), profile);
		assert.ok(RUNTIME_PROFILE_OPTIONS[profile].label);
		assert.ok(RUNTIME_PROFILE_OPTIONS[profile].hint);
	}
	assert.equal(runtimeSelectOptions().length, RUNTIME_PROFILES.length);
	assert.throws(
		() => parseRuntime("mysql"),
		/unknown runtime "mysql" \(valid: cloudflare, sqlite, postgres, postgres-redis\)/,
	);
});

test("generateAuthSecret produces a 64-char hex secret", () => {
	const secret = generateAuthSecret();
	assert.match(secret, /^[0-9a-f]{64}$/);
	assert.notEqual(secret, generateAuthSecret());
});

test("writeRuntimeEnv: cloudflare writes apps/api/.dev.vars with replaced secret", (t) => {
	const dir = fixture(t);
	const rel = writeRuntimeEnv(dir, "cloudflare", "test$$&$1-secret");
	assert.equal(rel, "apps/api/.dev.vars");
	const written = readFileSync(path.join(dir, rel), "utf8");
	assert.match(written, /^BETTER_AUTH_SECRET=test\$\$&\$1-secret$/m);
	assert.doesNotMatch(written, /change-me-to-a-long-random-string/);

	// Also test appending when BETTER_AUTH_SECRET line is absent in example.
	writeFileSync(
		path.join(dir, "apps/api/.dev.vars.example"),
		"BETTER_AUTH_URL=http://localhost:5173\n",
	);
	writeRuntimeEnv(dir, "cloudflare", "appended-secret");
	const appended = readFileSync(path.join(dir, rel), "utf8");
	assert.match(appended, /^BETTER_AUTH_SECRET=appended-secret$/m);
});

test("writeRuntimeEnv: sqlite writes apps/api/.env with SQLite defaults and optional notes", (t) => {
	const dir = fixture(t);
	const rel = writeRuntimeEnv(dir, "sqlite", "sqlite-explicit-secret");
	assert.equal(rel, "apps/api/.env");
	const written = readFileSync(path.join(dir, rel), "utf8");
	assert.match(written, /^SQL_DIALECT=sqlite$/m);
	assert.match(written, /^DATABASE_URL=\.\/data\/app\.db$/m);
	assert.match(written, /^PORT=8787$/m);
	assert.match(written, /^HOST=0\.0\.0\.0$/m);
	assert.match(written, /^BETTER_AUTH_SECRET=sqlite-explicit-secret$/m);
	assert.match(written, /^BETTER_AUTH_URL=http:\/\/localhost:5173$/m);
	assert.match(written, /^APP_WEB_URL=http:\/\/localhost:5173$/m);
	assert.match(written, /^TRUSTED_ORIGINS=http:\/\/localhost:5173$/m);
	assert.match(written, /^BILLING_MOCK_MODE=true$/m);
	assert.match(written, /REDIS_URL.*optional/);
	assert.match(written, /S3_\*/);
});

test("writeRuntimeEnv: postgres writes apps/api/.env with REDIS_URL commented out", (t) => {
	const dir = fixture(t);
	const rel = writeRuntimeEnv(dir, "postgres", "pg-secret");
	assert.equal(rel, "apps/api/.env");
	const written = readFileSync(path.join(dir, rel), "utf8");
	assert.match(written, /^SQL_DIALECT=postgres$/m);
	assert.match(written, /^BETTER_AUTH_SECRET=pg-secret$/m);
	assert.match(
		written,
		/^# REDIS_URL=redis:\/\/127\.0\.0\.1:6379\s+# optional$/m,
	);
});

test("writeRuntimeEnv: postgres-redis writes apps/api/.env with active REDIS_URL", (t) => {
	const dir = fixture(t);
	const rel = writeRuntimeEnv(dir, "postgres-redis", "pg-redis-secret");
	assert.equal(rel, "apps/api/.env");
	const written = readFileSync(path.join(dir, rel), "utf8");
	assert.match(written, /^SQL_DIALECT=postgres$/m);
	assert.match(written, /^BETTER_AUTH_SECRET=pg-redis-secret$/m);
	assert.match(written, /^REDIS_URL=redis:\/\/127\.0\.0\.1:6379$/m);
});

test("runtimeNextSteps returns exact commands per profile", () => {
	assert.deepEqual(runtimeNextSteps("cloudflare", "./my-app"), [
		"cd ./my-app",
		"bun run --cwd apps/api db:migrate:local",
		"bun run dev",
	]);
	assert.deepEqual(runtimeNextSteps("sqlite", "./my-app"), [
		"cd ./my-app",
		"bun run --cwd apps/api db:migrate:sqlite",
		"bun run --cwd apps/api dev:server",
		"# in another terminal: bun run --cwd apps/web dev",
	]);
	assert.deepEqual(runtimeNextSteps("postgres", "./my-app"), [
		"cd ./my-app",
		"# confirm DATABASE_URL in apps/api/.env",
		"bun run --cwd apps/api db:migrate:pg",
		"bun run --cwd apps/api dev:server",
		"# in another terminal: bun run --cwd apps/web dev",
	]);
	assert.deepEqual(runtimeNextSteps("postgres-redis", "./my-app"), [
		"cd ./my-app",
		"docker compose up -d --wait postgres redis",
		"bun run --cwd apps/api db:migrate:pg",
		"bun run --cwd apps/api dev:server",
		"# in another terminal: bun run --cwd apps/web dev",
	]);
});
