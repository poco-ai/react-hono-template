import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../cloudflare.config";

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const mode = process.argv[2];
if (mode !== "local" && mode !== "remote") {
	console.error("Usage: bun scripts/d1-migrate.ts <local|remote>");
	process.exit(1);
}

const dbBinding = config.worker?.env?.DB;
if (dbBinding?.type !== "d1" || !dbBinding.id) {
	console.error(
		"Missing D1 binding `worker.env.DB.id` in apps/api/cloudflare.config.ts",
	);
	process.exit(1);
}

if (!UUID_RE.test(dbBinding.id)) {
	console.error(
		`Invalid D1 database ID "${dbBinding.id}" in apps/api/cloudflare.config.ts (expected a UUID)`,
	);
	process.exit(1);
}

const cfArgs = [
	"x",
	"cf",
	"d1",
	"migrations",
	"apply",
	dbBinding.id,
	...(mode === "local" ? ["--local"] : []),
	"--dir",
	"drizzle",
	"--pattern",
	"drizzle/*/migration.sql",
];

try {
	execFileSync("bun", cfArgs, { cwd: apiRoot, stdio: "inherit" });
} catch (error) {
	const status =
		error && typeof error === "object" && "status" in error
			? (error.status as number | null)
			: null;
	process.exit(typeof status === "number" ? status : 1);
}
