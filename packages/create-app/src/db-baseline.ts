import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
} from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "./manifest";

export type CommandResult = {
	status: number;
	stdout: string;
	stderr: string;
};

export function run(
	command: string,
	args: string[],
	cwd: string,
): CommandResult {
	const result = spawnSync(command, args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, CI: "1" },
		maxBuffer: 32 * 1024 * 1024,
	});
	return {
		status: result.status ?? 1,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
	};
}

export function runOrThrow(
	command: string,
	args: string[],
	cwd: string,
	label: string,
): CommandResult {
	const result = run(command, args, cwd);
	if (result.status !== 0) {
		throw new Error(
			`${label} failed (exit ${result.status})\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
		);
	}
	return result;
}

function clearMigrations(directory: string, keep: string): void {
	if (!existsSync(directory)) return;
	for (const entry of readdirSync(directory)) {
		if (entry === keep) continue;
		rmSync(path.join(directory, entry), { recursive: true, force: true });
	}
}

function migrationTimestamps(directory: string): number[] {
	if (!existsSync(directory)) return [];
	return readdirSync(directory, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
		.map((entry) => Number(entry.name.slice(0, 14)))
		.filter((value) => Number.isFinite(value));
}

/** Advances a `YYYYMMDDHHmmss` UTC migration timestamp by one real second. */
export function nextMigrationTimestamp(value: number): string {
	const raw = String(value).padStart(14, "0");
	const year = Number(raw.slice(0, 4));
	const month = Number(raw.slice(4, 6));
	const day = Number(raw.slice(6, 8));
	const hour = Number(raw.slice(8, 10));
	const minute = Number(raw.slice(10, 12));
	const second = Number(raw.slice(12, 14));
	const next = new Date(
		Date.UTC(year, month - 1, day, hour, minute, second) + 1000,
	);
	const pad = (n: number, len = 2) => String(n).padStart(len, "0");
	return (
		pad(next.getUTCFullYear(), 4) +
		pad(next.getUTCMonth() + 1) +
		pad(next.getUTCDate()) +
		pad(next.getUTCHours()) +
		pad(next.getUTCMinutes()) +
		pad(next.getUTCSeconds())
	);
}

function noSchemaChanges(label: string, result: CommandResult): void {
	const output = `${result.stdout}\n${result.stderr}`;
	if (!/no schema changes/i.test(output)) {
		throw new Error(`${label} was not a no-op after the baseline:\n${output}`);
	}
}

function findFtsMigrationSource(): string {
	const drizzleDir = path.join(REPO_ROOT, "apps/api/drizzle");
	if (existsSync(drizzleDir)) {
		const found = readdirSync(drizzleDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && /_search_fts$/.test(entry.name))
			.map((entry) => path.join(drizzleDir, entry.name, "migration.sql"))
			.filter((candidate) => existsSync(candidate))
			.sort();
		if (found.length > 0) return found[found.length - 1];
	}
	const fallback = path.join(drizzleDir, "fts/search_fts.sql");
	if (existsSync(fallback)) return fallback;
	throw new Error("Could not locate search FTS migration SQL");
}

/** Regenerates both dialect baselines and appends the hand-written FTS DDL. */
export function generateBaselines(
	outDir: string,
	searchEnabled: boolean,
): { sqlite: string[]; postgres: string[] } {
	const apiDir = path.join(outDir, "apps/api");
	const sqliteDir = path.join(apiDir, "drizzle");
	const pgDir = path.join(apiDir, "drizzle-pg");
	clearMigrations(sqliteDir, "fts");
	clearMigrations(pgDir, "fts");

	runOrThrow("bun", ["run", "db:generate"], apiDir, "db:generate (sqlite)");
	runOrThrow("bun", ["run", "db:generate:pg"], apiDir, "db:generate:pg");

	const sqliteTimestamps = migrationTimestamps(sqliteDir);
	if (sqliteTimestamps.length === 0) {
		throw new Error("db:generate produced no sqlite baseline folder");
	}

	if (searchEnabled) {
		const ftsTimestamp = nextMigrationTimestamp(Math.max(...sqliteTimestamps));
		const ftsDir = path.join(sqliteDir, `${ftsTimestamp}_search_fts`);
		mkdirSync(ftsDir, { recursive: true });
		copyFileSync(findFtsMigrationSource(), path.join(ftsDir, "migration.sql"));
	}

	const secondSqlite = run("bun", ["run", "db:generate"], apiDir);
	noSchemaChanges("second db:generate", secondSqlite);
	const secondPg = run("bun", ["run", "db:generate:pg"], apiDir);
	noSchemaChanges("second db:generate:pg", secondPg);

	return {
		sqlite: readdirSync(sqliteDir).sort(),
		postgres: readdirSync(pgDir).sort(),
	};
}
