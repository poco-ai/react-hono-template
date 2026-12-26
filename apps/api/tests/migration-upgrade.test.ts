import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("sqlite migration preserves seeded oauth_access_token rows with foreign_keys ON inside a transaction", () => {
	const sqlite = new Database(":memory:");
	try {
		sqlite.exec("PRAGMA foreign_keys = ON");
		const execStatements = (relativePath: string) => {
			const content = readFileSync(
				fileURLToPath(new URL(relativePath, import.meta.url).href),
				"utf8",
			);
			for (const stmt of content.split("--> statement-breakpoint")) {
				const trimmed = stmt.trim();
				if (trimmed) sqlite.exec(trimmed);
			}
		};
		for (const path of [
			"../drizzle/20261124084721_init/migration.sql",
			"../drizzle/20261124084722_search_fts/migration.sql",
			"../drizzle/20261209080242_stripe_webhook_events/migration.sql",
			"../drizzle/20261212140011_activity_project_recent/migration.sql",
		]) {
			execStatements(path);
		}
		sqlite.run(
			"INSERT INTO user (id, name, email, role) VALUES ('u1', 'Ada', 'ada@example.com', 'user')",
		);
		sqlite.run(
			"INSERT INTO oauth_client (id, client_id, redirect_uris) VALUES ('oc1', 'cid-1', '[]')",
		);
		sqlite.run(
			"INSERT INTO oauth_refresh_token (id, token, client_id, user_id, scopes) VALUES ('rt1', 'rt-tok', 'cid-1', 'u1', '[]')",
		);
		sqlite.run(
			"INSERT INTO oauth_access_token (id, token, client_id, user_id, refresh_id, scopes) VALUES ('at1', 'at-tok', 'cid-1', 'u1', 'rt1', '[]')",
		);
		sqlite.run(
			"INSERT INTO oauth_consent (id, client_id, user_id, scopes) VALUES ('cs1', 'cid-1', 'u1', '[]')",
		);

		sqlite.exec("BEGIN");
		try {
			execStatements("../drizzle/20261226022047_busy_hitman/migration.sql");
			sqlite.exec("COMMIT");
		} catch (error) {
			sqlite.exec("ROLLBACK");
			throw error;
		}

		assert.deepEqual(sqlite.query("PRAGMA foreign_key_check").all(), []);
		assert.deepEqual(
			sqlite.query("SELECT id, refresh_id FROM oauth_access_token").all(),
			[{ id: "at1", refresh_id: "rt1" }],
		);
		assert.deepEqual(sqlite.query("SELECT id FROM oauth_refresh_token").all(), [
			{ id: "rt1" },
		]);
		assert.deepEqual(sqlite.query("SELECT id FROM oauth_consent").all(), [
			{ id: "cs1" },
		]);
		sqlite.run("DELETE FROM user WHERE id = 'u1'");
		assert.equal(
			(
				sqlite.query("SELECT count(*) AS n FROM oauth_access_token").get() as {
					n: number;
				}
			).n,
			0,
		);
		assert.equal(
			(
				sqlite.query("SELECT count(*) AS n FROM oauth_refresh_token").get() as {
					n: number;
				}
			).n,
			0,
		);
		assert.equal(
			(
				sqlite.query("SELECT count(*) AS n FROM oauth_consent").get() as {
					n: number;
				}
			).n,
			0,
		);
	} finally {
		sqlite.close();
	}
});
