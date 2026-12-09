import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { copyTemplate } from "../src/copy";
import { assertSafeOutDir, generateInto } from "../src/output";
import {
	parseImports,
	pruneRegistry,
	pruneSchema,
	schemaFactoryInfo,
} from "../src/typescript-source";

function fixture(t: TestContext) {
	const directory = mkdtempSync(path.join(tmpdir(), "create-app-test-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

test("refuses the template, its ancestors, and missing paths through symlinked parents", (t) => {
	const parent = fixture(t);
	const source = path.join(parent, "template");
	mkdirSync(source);
	const alias = path.join(parent, "alias");
	symlinkSync(source, alias, "dir");
	for (const target of [
		parent,
		source,
		path.join(source, "new"),
		path.join(alias, "new/child"),
	]) {
		assert.throws(
			() => assertSafeOutDir(target, source),
			/outside the template/,
		);
	}
});

test("a failed build leaves existing output intact, and retry replaces it", async (t) => {
	const parent = fixture(t);
	const target = path.join(parent, "existing");
	mkdirSync(target);
	writeFileSync(path.join(target, "original"), "keep me");
	await assert.rejects(
		generateInto(target, true, async (staging) => {
			writeFileSync(path.join(staging, "partial"), "");
			throw new Error("failed install");
		}),
		/failed install/,
	);
	assert.deepEqual(readdirSync(parent), ["existing"]);
	assert.equal(readFileSync(path.join(target, "original"), "utf8"), "keep me");
	await generateInto(target, true, async (staging) => {
		writeFileSync(path.join(staging, "ready"), "done");
	});
	assert.deepEqual(readdirSync(target), ["ready"]);
});

test("copies only release inputs and keeps local configuration out of generated projects", (t) => {
	const parent = fixture(t);
	const source = path.join(parent, "source");
	mkdirSync(path.join(source, "apps/web"), { recursive: true });
	writeFileSync(path.join(source, "README.md"), "ready");
	writeFileSync(path.join(source, "apps/web/.env.example"), "EXAMPLE=");
	writeFileSync(path.join(source, "apps/web/turbo.json"), "{}");
	for (const local of [
		".npmrc",
		".env.local",
		"apps/web/.env.production",
		"scratch.txt",
	])
		writeFileSync(path.join(source, local), "local only");
	for (const mode of ["archive", "git"]) {
		if (mode === "git") {
			execFileSync("git", ["init", "-q"], { cwd: source });
			execFileSync(
				"git",
				["add", "README.md", "apps/web/.env.example", "apps/web/turbo.json"],
				{
					cwd: source,
				},
			);
		}
		const destination = path.join(parent, mode);
		copyTemplate(destination, source);
		assert.ok(existsSync(path.join(destination, "README.md")));
		assert.ok(existsSync(path.join(destination, "apps/web/.env.example")));
		assert.ok(existsSync(path.join(destination, "apps/web/turbo.json")));
		for (const local of [
			".npmrc",
			".env.local",
			"apps/web/.env.production",
			"scratch.txt",
		])
			assert.equal(existsSync(path.join(destination, local)), false);
	}
});

test("feature metadata accepts aliases, multiline imports, and reformatted schema objects", () => {
	const imports = parseImports(
		"import {\n issueModule as issues,\n} from './issues/web';",
	);
	assert.equal(imports[0].module, "./issues/web");
	assert.deepEqual(imports[0].localNames, ["issues"]);
	assert.deepEqual(
		schemaFactoryInfo(
			"issues/schema.ts",
			"export const defineIssueTables = kit => ({ issues, labels: kit.labelTable });",
		),
		{ factory: "defineIssueTables", keys: ["issues", "labels"] },
	);
});

test("prunes inline aggregates structurally while preserving sibling contributions", () => {
	const tables = new Set(["favorites"]);
	const schema = pruneSchema(
		"export const issues=built.issues, favorites=built.favorites; export {favorites, issues} from './schema'; export const make = kit => ({...defineIssues(kit),...defineFavorites(kit)});",
		new Set(["defineFavorites"]),
		tables,
	);
	assert.doesNotMatch(schema, /favorites/i);
	assert.match(schema, /issues/);
	assert.match(schema, /defineIssues/);
	const registry = pruneRegistry(
		"export const WEB_FEATURES = [a,b] as const; const unrelated=[b];",
		new Set(["WEB_FEATURES"]),
		new Set(["b"]),
	);
	assert.match(registry, /WEB_FEATURES = \[a\]/);
	assert.match(registry, /unrelated = \[b\]/);
});
