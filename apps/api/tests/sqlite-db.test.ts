import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { runBatch } from "../src/db/run-batch";
import { organization } from "../src/db/schema.sqlite";
import {
	DEFAULT_SQLITE_PATH,
	migrateSqliteDatabase,
	openSqliteDatabase,
	resolveSqlitePath,
} from "../src/db/sqlite";

test("resolveSqlitePath handles defaults, memory, file URLs, and rejects non-file URLs", () => {
	assert.equal(resolveSqlitePath(undefined), DEFAULT_SQLITE_PATH);
	assert.equal(resolveSqlitePath("   "), DEFAULT_SQLITE_PATH);
	assert.equal(resolveSqlitePath(":memory:"), ":memory:");
	assert.equal(resolveSqlitePath("file:./data/custom.db"), "./data/custom.db");
	assert.equal(resolveSqlitePath("file:///tmp/app.db"), "/tmp/app.db");
	assert.equal(resolveSqlitePath("./local/app.db"), "./local/app.db");
	assert.throws(
		() => resolveSqlitePath("postgres://app:app@127.0.0.1:5432/app"),
		/Invalid SQLite DATABASE_URL/,
	);
});

test("openSqliteDatabase initializes WAL, foreign keys, migrations, and atomic batch rollback", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sqlite-db-test-"));
	const dbPath = join(dir, "nested/app.db");
	const database = openSqliteDatabase(dbPath);
	try {
		assert.equal(existsSync(join(dir, "nested")), true);
		const journal = database.sqlite.query("PRAGMA journal_mode").get() as {
			journal_mode: string;
		};
		const fk = database.sqlite.query("PRAGMA foreign_keys").get() as {
			foreign_keys: number;
		};
		assert.equal(journal.journal_mode.toLowerCase(), "wal");
		assert.equal(fk.foreign_keys, 1);

		migrateSqliteDatabase(database.client);

		await assert.rejects(() =>
			runBatch(database.db, (tx) => [
				tx.insert(organization).values({
					id: "org-rollback",
					name: "Rollback Org",
					slug: "rollback-org",
					createdAt: new Date(),
				}),
				tx.run(sql`INSERT INTO nonexistent_table (id) VALUES ('bad')`),
			]),
		);

		const count = database.sqlite
			.query("SELECT count(*) AS count FROM organization WHERE id = ?")
			.get("org-rollback") as { count: number };
		assert.equal(count.count, 0);
	} finally {
		await database.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
