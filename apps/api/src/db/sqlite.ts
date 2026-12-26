import { Database as SqliteDatabase } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { authRelations } from "./auth-schema";
import type { Database } from "./types";

export const DEFAULT_SQLITE_PATH = "./data/app.db";

export const SQLITE_MIGRATIONS_FOLDER = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../drizzle",
);

/** Resolves a `DATABASE_URL` or file path to a SQLite filename or `:memory:`. */
export const resolveSqlitePath = (databaseUrl?: string): string => {
	const value = databaseUrl?.trim() ?? "";
	if (!value) return DEFAULT_SQLITE_PATH;
	if (value === ":memory:") return ":memory:";
	if (value.startsWith("file:")) {
		const path = value.startsWith("file://")
			? fileURLToPath(value)
			: value.slice("file:".length);
		return path.trim() || DEFAULT_SQLITE_PATH;
	}
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
		throw new Error(
			`Invalid SQLite DATABASE_URL "${value}": expected a file path, file: URL, or :memory:`,
		);
	}
	return value;
};

type SyncStatement = { prepare(): { execute(): { sync(): unknown } } };
type TransactionalClient = { transaction: (fn: () => unknown[]) => unknown[] };

/**
 * Adds a D1-compatible `batch` helper backed by a synchronous SQLite
 * transaction so multi-statement writes roll back atomically on failure.
 */
export const attachSqliteBatch = <T extends TransactionalClient>(
	client: T,
	onBatch?: (statements: unknown[]) => void,
): Database =>
	Object.assign(client, {
		batch: async (statements: SyncStatement[]) => {
			onBatch?.(statements);
			return client.transaction(() =>
				statements.map((statement) => statement.prepare().execute().sync()),
			);
		},
	}) as unknown as Database;

/** Runs checked-in SQLite Drizzle migrations against a `bun:sqlite` client. */
export const migrateSqliteDatabase = (
	client: Parameters<typeof migrate>[0],
	migrationsFolder = SQLITE_MIGRATIONS_FOLDER,
): void => {
	migrate(client, { migrationsFolder });
};

/** Opens a local SQLite database configured with WAL and foreign-key PRAGMAs. */
export const openSqliteDatabase = (
	databaseUrl?: string,
	options?: { foreignKeys?: boolean; wal?: boolean },
) => {
	const filename = resolveSqlitePath(databaseUrl);
	if (filename !== ":memory:") {
		mkdirSync(dirname(resolve(filename)), { recursive: true });
	}
	const sqlite = new SqliteDatabase(filename, { create: true });
	try {
		sqlite.exec("PRAGMA busy_timeout = 5000");
		if (filename !== ":memory:" && options?.wal !== false) {
			sqlite.exec("PRAGMA journal_mode = WAL");
			sqlite.exec("PRAGMA synchronous = NORMAL");
		}
		sqlite.exec(
			`PRAGMA foreign_keys = ${options?.foreignKeys === false ? "OFF" : "ON"}`,
		);

		const client = drizzle({ client: sqlite, relations: authRelations });
		const db = attachSqliteBatch(client);
		return {
			db,
			client,
			sqlite,
			filename,
			ping: async () => {
				sqlite.query("SELECT 1").get();
			},
			close: async () => {
				sqlite.close();
			},
		};
	} catch (error) {
		sqlite.close();
		throw error;
	}
};
