import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { authRelations } from "../../src/db/auth-schema";
import { attachSqliteBatch, migrateSqliteDatabase } from "../../src/db/sqlite";
import type { Database as AppDatabase } from "../../src/db/types";

export type TestDb = {
	sqlite: Database;
	db: AppDatabase;
	/** Statements of every batch call, in call order (fan-out assertions). */
	batches: unknown[][];
};

/**
 * In-memory SQLite built from the checked-in drizzle migrations.
 *
 * Using the real migrations keeps the tests on the production schema (NOT NULL
 * columns, unique indexes, FTS triggers) instead of hand-maintained DDL that
 * drifts.
 */
export const createTestDb = (): TestDb => {
	const sqlite = new Database(":memory:");
	// D1 enables foreign-key enforcement; tests keep it off so fixtures can be
	// inserted in any order. NOT NULL and UNIQUE constraints still apply, which
	// is what the schema-drift checks rely on.
	sqlite.exec("PRAGMA foreign_keys = OFF");

	const client = drizzle({ client: sqlite, relations: authRelations });
	migrateSqliteDatabase(client);

	const batches: unknown[][] = [];
	const db = attachSqliteBatch(client, (stmts) => batches.push(stmts));

	return { sqlite, db, batches };
};
