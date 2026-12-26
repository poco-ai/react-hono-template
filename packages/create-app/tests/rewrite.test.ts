import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { nextMigrationTimestamp } from "../src/db-baseline";
import { REPO_ROOT, resolveSelection } from "../src/manifest";
import {
	deriveProjectSlug,
	rewriteCloudflareConfig,
	rewriteDockerfile,
	rewriteEnvironmentExamples,
	rewriteTests,
	stripFeatureMarkers,
} from "../src/rewrite";
import {
	pruneSchema,
	pruneStarExports,
	removeParameterProps,
	stripRouteCallsAst,
} from "../src/typescript-source";

function fixture(t: TestContext) {
	const dir = mkdtempSync(path.join(tmpdir(), "create-app-rewrite-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

const AUTHOR_SECRETS = [
	"d9972c1e-73c5-4d0b-8a37-649f06b46fee",
	"104dbf8a6fae459682493aee112b46ed",
	"e3299b6523b3e90e23ce76f0004eda78",
	"poco-ai.workers.dev",
];

test("deriveProjectSlug normalizes directory names", () => {
	assert.equal(deriveProjectSlug("My Cool_App!!"), "my-cool-app");
	assert.equal(deriveProjectSlug("___"), "my-app");
	assert.equal(deriveProjectSlug("acme-saas"), "acme-saas");
});

test("worker, server and Docker expose only selected operations settings", (t) => {
	const files = [
		"apps/api/.dev.vars.example",
		"apps/api/env.server.example",
		"docker-compose.yml",
	];
	const groups = new Set([
		"analytics",
		"ops-alerts",
		"ops-settings",
		"support-view",
	]);
	for (const preset of ["minimal", "full"]) {
		const dir = fixture(t);
		mkdirSync(path.join(dir, "apps/api"), { recursive: true });
		for (const file of files)
			writeFileSync(
				path.join(dir, file),
				readFileSync(path.join(REPO_ROOT, file)),
			);
		const selection = resolveSelection({ preset });
		rewriteEnvironmentExamples(dir, selection);
		const expected = selection.features
			.filter((f) => groups.has(f.id))
			.flatMap((f) => f.env?.optional ?? [])
			.sort();
		for (const file of files) {
			const source = readFileSync(path.join(dir, file), "utf8");
			const variables = Array.from(
				source.matchAll(
					/^\s*(?:# )?((?:POSTHOG_|OPS_|SUPPORT_VIEW_)[A-Z_]+)[=:]/gm,
				),
				(m) => m[1],
			).sort();
			assert.deepEqual(variables, expected, `${preset} ${file}`);
		}
	}
});

test("rewriteCloudflareConfig strips disabled features and leaks zero author IDs/domains", (t) => {
	for (const presetName of ["minimal", "auth-hub", "full"]) {
		const dir = fixture(t);
		const apiDir = path.join(dir, "apps/api");
		const webDir = path.join(dir, "apps/web");
		mkdirSync(apiDir, { recursive: true });
		mkdirSync(webDir, { recursive: true });
		writeFileSync(
			path.join(apiDir, "cloudflare.config.ts"),
			readFileSync(path.join(REPO_ROOT, "apps/api/cloudflare.config.ts")),
		);
		writeFileSync(
			path.join(webDir, "cloudflare.config.ts"),
			readFileSync(path.join(REPO_ROOT, "apps/web/cloudflare.config.ts")),
		);

		const selection = resolveSelection({ preset: presetName });
		rewriteCloudflareConfig(dir, selection, "Acme App");

		const apiOut = readFileSync(
			path.join(apiDir, "cloudflare.config.ts"),
			"utf8",
		);
		const webOut = readFileSync(
			path.join(webDir, "cloudflare.config.ts"),
			"utf8",
		);
		for (const secret of AUTHOR_SECRETS) {
			assert.equal(
				apiOut.includes(secret),
				false,
				`${presetName} api leaked ${secret}`,
			);
			assert.equal(
				webOut.includes(secret),
				false,
				`${presetName} web leaked ${secret}`,
			);
		}
		assert.match(apiOut, /name:\s*"acme-app-api"/);
		assert.match(webOut, /name:\s*"acme-app-web"/);
		assert.match(apiOut, /<REPLACE_WITH_D1_DATABASE_ID>/);
		assert.match(apiOut, /<REPLACE_WITH_KV_NAMESPACE_ID>/);
		assert.match(apiOut, /<REPLACE_WITH_API_DOMAIN>/);
		assert.match(apiOut, /<REPLACE_WITH_WEB_DOMAIN>/);
		if (presetName === "minimal") {
			assert.equal(apiOut.includes("WEBHOOK_QUEUE"), false);
			assert.equal(apiOut.includes("MCP_ENABLED"), false);
			assert.equal(apiOut.includes("S3_ENDPOINT"), false);
			assert.equal(apiOut.includes("RATE_LIMITER_AI_FREE"), false);
		}
		if (presetName === "full") {
			assert.match(apiOut, /acme-app-webhooks/);
			assert.match(apiOut, /acme-app-webhooks-dlq/);
			assert.match(apiOut, /acme-app-attachments/);
			assert.match(
				apiOut,
				/<REPLACE_WITH_ACCOUNT_ID>\.r2\.cloudflarestorage\.com/,
			);
		}
	}
});

test("rewriteTests recurses subdirectories, handles .tsx, and matches exact feature segments", (t) => {
	const dir = fixture(t);
	const apiSub = path.join(dir, "apps/api/tests/nested");
	const webSub = path.join(dir, "apps/web/tests/nested");
	mkdirSync(apiSub, { recursive: true });
	mkdirSync(webSub, { recursive: true });

	// Uses disabled feature `ai` via dynamic import inside a subdir .tsx file.
	writeFileSync(
		path.join(webSub, "uses-ai.test.tsx"),
		'const load = () => import("@/features/ai/panel");\nexport { load };\n',
	);
	// Uses `airtable` (prefix collision with disabled `ai`) — MUST survive!
	writeFileSync(
		path.join(webSub, "prefix-safe.test.tsx"),
		'import { x } from "@/features/airtable/client";\nexport { x };\n',
	);
	// Subdirectory API test importing disabled `webhooks`.
	writeFileSync(
		path.join(apiSub, "uses-webhooks.test.ts"),
		'import { y } from "../src/features/webhooks/service";\nexport { y };\n',
	);
	// Mentions disabled feature only in a comment — MUST survive!
	writeFileSync(
		path.join(apiSub, "comment-only.test.ts"),
		"// previously imported features/webhooks/service\nexport const ok = true;\n",
	);

	const deleted = rewriteTests(dir, resolveSelection({ preset: "minimal" }));
	assert.equal(deleted, 2);
	assert.equal(existsSync(path.join(webSub, "uses-ai.test.tsx")), false);
	assert.equal(existsSync(path.join(webSub, "prefix-safe.test.tsx")), true);
	assert.equal(existsSync(path.join(apiSub, "uses-webhooks.test.ts")), false);
	assert.equal(existsSync(path.join(apiSub, "comment-only.test.ts")), true);
});

test("AST helpers drop empty re-exports, chained .route calls, mcp params, and star exports", () => {
	const schema = pruneSchema(
		'export { onlyDisabled } from "./schema";\nexport { keep, alsoDisabled } from "./other";\n',
		new Set(),
		new Set(["onlyDisabled", "alsoDisabled"]),
	);
	assert.equal(schema.includes('from "./schema"'), false);
	assert.equal(schema.includes("export {}"), false);
	assert.match(schema, /export \{ keep \} from "\.\/other"/);

	const routes = stripRouteCallsAst(
		'export const r = () => new Hono().route("/", keep()).route("/", dropMe(deps)).route("/", stay());',
		["dropMe"],
	);
	assert.equal(routes.includes("dropMe"), false);
	assert.match(routes, /\.route\("\/", keep\(\)\)/);
	assert.match(routes, /\.route\("\/", stay\(\)\)/);

	const params = removeParameterProps(
		"export const create = ({ auth, mcp = resolveMcpConfig() }: { auth: Auth; mcp?: McpConfig }) => auth;",
		new Set(["mcp"]),
	);
	assert.equal(params.includes("mcp"), false);
	assert.match(params, /auth/);

	const shared = pruneStarExports(
		'export * from "./keep";\nexport * from "./schemas/ai";\n',
		(mod) => mod === "./schemas/ai",
	);
	assert.match(shared, /\.\/keep/);
	assert.equal(shared.includes("schemas/ai"), false);
});

test("stripFeatureMarkers supports HTML comments for README", () => {
	const out = stripFeatureMarkers(
		[
			"always",
			"<!-- @feature:ai:start -->",
			"ai only",
			"<!-- @feature:ai:end -->",
			"<!-- @feature:issues:start -->",
			"issues kept",
			"<!-- @feature:issues:end -->",
		].join("\n"),
		"<!--",
		resolveSelection({ preset: "minimal" }),
	);
	assert.equal(out, "always\nissues kept");
});

test("nextMigrationTimestamp rolls over seconds, minutes, days, and years in UTC", () => {
	assert.equal(nextMigrationTimestamp(20261124084759), "20261124084800");
	assert.equal(nextMigrationTimestamp(20261231235959), "20270101000000");
	assert.equal(nextMigrationTimestamp(20260228235959), "20260301000000");
});

test("rewriteDockerfile drops template-only workspace manifests and keeps app/shared/ui", (t) => {
	const dir = fixture(t);
	const apiDir = path.join(dir, "apps/api");
	mkdirSync(apiDir, { recursive: true });
	writeFileSync(
		path.join(apiDir, "Dockerfile"),
		readFileSync(path.join(REPO_ROOT, "apps/api/Dockerfile")),
	);

	rewriteDockerfile(dir);
	const out = readFileSync(path.join(apiDir, "Dockerfile"), "utf8");
	assert.equal(out.includes("packages/create-app/package.json"), false);
	assert.equal(out.includes("presets/package.json"), false);
	assert.match(out, /COPY packages\/shared\/package\.json/);
	assert.match(out, /COPY packages\/ui\/package\.json/);
	assert.match(out, /COPY apps\/api\/package\.json/);
	assert.match(out, /COPY apps\/web\/package\.json/);
});
