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

const RUNTIME_ENV_FILES: Record<
	RuntimeProfile,
	{ examplePath: string; targetPath: string }
> = {
	cloudflare: {
		examplePath: "apps/api/.dev.vars.example",
		targetPath: "apps/api/.dev.vars",
	},
	sqlite: {
		examplePath: "apps/api/env.sqlite.example",
		targetPath: "apps/api/.env",
	},
	postgres: {
		examplePath: "apps/api/env.server.example",
		targetPath: "apps/api/.env",
	},
	"postgres-redis": {
		examplePath: "apps/api/env.server.example",
		targetPath: "apps/api/.env",
	},
};

/**
 * Writes the ready-to-run local env file under `outDir` for the chosen
 * runtime profile and returns its relative path.
 */
export function writeRuntimeEnv(
	outDir: string,
	runtime: RuntimeProfile,
	secret = generateAuthSecret(),
): string {
	const { examplePath, targetPath } = RUNTIME_ENV_FILES[runtime];
	const example = readFileSync(path.join(outDir, examplePath), "utf8");
	let envContent = setEnvVar(example, "BETTER_AUTH_SECRET", secret);
	if (runtime === "postgres") {
		envContent = envContent.replace(
			/^REDIS_URL=.*$/m,
			(line) => `# ${line}  # optional`,
		);
	}
	return writeOutFile(outDir, targetPath, envContent);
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
