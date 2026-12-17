import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const RUNTIME_PROFILES = [
	"cloudflare",
	"sqlite",
	"postgres",
	"postgres-redis",
] as const;

export type RuntimeProfile = (typeof RUNTIME_PROFILES)[number];

export const DEFAULT_RUNTIME: RuntimeProfile = "cloudflare";

export const RUNTIME_PROFILE_OPTIONS: Record<
	RuntimeProfile,
	{ label: string; hint: string }
> = {
	sqlite: {
		label: "SQLite · zero-Docker single process",
		hint: "Bun server + local SQLite file, no Redis or Docker",
	},
	cloudflare: {
		label: "Cloudflare · Workers + D1 + KV",
		hint: "Default serverless edge runtime",
	},
	postgres: {
		label: "PostgreSQL · Bun server, no Redis",
		hint: "Bun server + PostgreSQL, single-instance mode",
	},
	"postgres-redis": {
		label: "PostgreSQL + Redis · Docker Compose full stack",
		hint: "Multi-replica ready Bun server with Redis",
	},
};

const RUNTIME_SELECT_ORDER: readonly RuntimeProfile[] = [
	"sqlite",
	"cloudflare",
	"postgres",
	"postgres-redis",
];

/** Select prompt options for the interactive runtime picker. */
export function runtimeSelectOptions(): {
	value: RuntimeProfile;
	label: string;
	hint: string;
}[] {
	return RUNTIME_SELECT_ORDER.map((value) => ({
		value,
		...RUNTIME_PROFILE_OPTIONS[value],
	}));
}

/** Validates a CLI `--runtime` string against `RUNTIME_PROFILES`. */
export function parseRuntime(value: string): RuntimeProfile {
	const normalized = value.trim();
	if ((RUNTIME_PROFILES as readonly string[]).includes(normalized)) {
		return normalized as RuntimeProfile;
	}
	throw new Error(
		`unknown runtime "${normalized}" (valid: ${RUNTIME_PROFILES.join(", ")})`,
	);
}

/** Generates a 32-byte hex secret suitable for `BETTER_AUTH_SECRET`. */
export function generateAuthSecret(): string {
	return randomBytes(32).toString("hex");
}

function setEnvVar(content: string, key: string, value: string): string {
	const line = `${key}=${value}`;
	const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(`^${escapedKey}=.*$`, "m");
	if (pattern.test(content)) {
		return content.replace(pattern, () => line);
	}
	const separator = content.length === 0 || content.endsWith("\n") ? "" : "\n";
	return `${content}${separator}${line}\n`;
}

function writeOutFile(
	outDir: string,
	relativePath: string,
	content: string,
): string {
	const targetPath = path.join(outDir, relativePath);
	mkdirSync(path.dirname(targetPath), { recursive: true });
	writeFileSync(targetPath, content);
	return relativePath;
}

/**
 * Writes the ready-to-run local env file under `outDir` for the chosen
 * runtime profile and returns its relative path.
 */
export function writeRuntimeEnv(
	outDir: string,
	runtime: RuntimeProfile,
	secret = generateAuthSecret(),
): string {
	if (runtime === "cloudflare") {
		const example = readFileSync(
			path.join(outDir, "apps/api/.dev.vars.example"),
			"utf8",
		);
		return writeOutFile(
			outDir,
			"apps/api/.dev.vars",
			setEnvVar(example, "BETTER_AUTH_SECRET", secret),
		);
	}

	if (runtime === "sqlite") {
		const content = [
			"# Bun server (SQLite — zero-Docker single process).",
			"SQL_DIALECT=sqlite",
			"DATABASE_URL=./data/app.db",
			"",
			"PORT=8787",
			"HOST=0.0.0.0",
			"",
			`BETTER_AUTH_SECRET=${secret}`,
			"BETTER_AUTH_URL=http://localhost:5173",
			"APP_WEB_URL=http://localhost:5173",
			"TRUSTED_ORIGINS=http://localhost:5173",
			"",
			"BILLING_MOCK_MODE=true",
			"",
			"# Optional: REDIS_URL and S3_* are optional in single-process SQLite mode.",
			"# REDIS_URL=redis://127.0.0.1:6379",
			"# S3_ENDPOINT=http://127.0.0.1:9000",
			"# S3_REGION=us-east-1",
			"# S3_BUCKET=app",
			"# S3_ACCESS_KEY_ID=rustfsadmin",
			"# S3_SECRET_ACCESS_KEY=rustfsadmin",
			"",
		].join("\n");
		return writeOutFile(outDir, "apps/api/.env", content);
	}

	const serverExample = readFileSync(
		path.join(outDir, "apps/api/env.server.example"),
		"utf8",
	);
	let envContent = setEnvVar(serverExample, "BETTER_AUTH_SECRET", secret);
	if (runtime === "postgres") {
		envContent = envContent.replace(
			/^REDIS_URL=.*$/m,
			(line) => `# ${line}  # optional`,
		);
	}
	return writeOutFile(outDir, "apps/api/.env", envContent);
}

/** Returns runtime-specific post-generation commands for the outro banner. */
export function runtimeNextSteps(
	runtime: RuntimeProfile,
	shownDir: string,
): string[] {
	switch (runtime) {
		case "cloudflare":
			return [
				`cd ${shownDir}`,
				"bun run --cwd apps/api db:migrate:local",
				"bun run dev",
			];
		case "sqlite":
			return [
				`cd ${shownDir}`,
				"bun run --cwd apps/api db:migrate:sqlite",
				"bun run --cwd apps/api dev:server",
				"# in another terminal: bun run --cwd apps/web dev",
			];
		case "postgres":
			return [
				`cd ${shownDir}`,
				"# confirm DATABASE_URL in apps/api/.env",
				"bun run --cwd apps/api db:migrate:pg",
				"bun run --cwd apps/api dev:server",
				"# in another terminal: bun run --cwd apps/web dev",
			];
		case "postgres-redis":
			return [
				`cd ${shownDir}`,
				"docker compose up -d --wait postgres redis",
				"bun run --cwd apps/api db:migrate:pg",
				"bun run --cwd apps/api dev:server",
				"# in another terminal: bun run --cwd apps/web dev",
			];
	}
}
