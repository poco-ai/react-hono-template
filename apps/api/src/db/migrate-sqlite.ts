import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { migrateSqliteDatabase, openSqliteDatabase } from "./sqlite";

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
config({ path: resolve(apiRoot, ".env") });

const database = openSqliteDatabase(process.env.DATABASE_URL);
try {
	migrateSqliteDatabase(database.client);
} finally {
	await database.close();
}

console.log(`[db] migrated SQLite (${database.filename})`);
