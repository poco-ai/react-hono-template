import assert from "node:assert/strict";
import { statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
	customBaseFeatures,
	deriveDocs,
	getPreset,
	listFeatures,
	listPresets,
	REPO_ROOT,
	resolveSelection,
} from "../src/manifest";

/**
 * Selection-resolution regression net for the create-app CLI (Phase 2).
 *
 * Preset expansion stays compatible with the Phase 1 behavior (extends
 * chains, dependency validation), while the custom `--features` path locks
 * onto the minimal base, closes hard dependencies transitively and derives
 * its docs set from the enabled features' claims.
 */

const MINIMAL = customBaseFeatures();

const BASE_DOCS = [
	"README.md",
	"docs/本地开发.md",
	"docs/部署.md",
	"docs/环境变量.md",
];

test("preset mode: minimal expands to the nine baseline features", () => {
	const selection = resolveSelection({ preset: "minimal" });
	assert.equal(selection.mode, "preset");
	assert.equal(selection.name, "minimal");
	assert.equal(selection.features.length, 9);
	assert.deepEqual(
		selection.features.map((feature) => feature.id),
		MINIMAL,
	);
	assert.ok(selection.enabled.has("search"));
	assert.ok(selection.enabled.has("notifications"));
});

test("preset mode: extends chains expand in order (saas)", () => {
	const selection = resolveSelection({ preset: "saas" });
	// saas extends collaboration extends minimal.
	assert.deepEqual(
		selection.features.slice(0, MINIMAL.length).map((feature) => feature.id),
		MINIMAL,
	);
	for (const id of [
		"attachments",
		"webhooks",
		"favorites",
		"relations",
		"project-updates",
		"cycles",
		"roadmap",
		"recurrences",
		"views",
		"templates",
		"analytics",
		"billing",
		"api-keys",
		"public-api",
	]) {
		assert.ok(selection.enabled.has(id), `saas should include "${id}"`);
	}
	assert.equal(selection.features.length, 23);
	// Docs lists inherit through `extends`: saas declares none of its own.
	assert.deepEqual(selection.decl.docs, [
		"README.md",
		"docs/本地开发.md",
		"docs/部署.md",
	]);
});

test("preset mode: unknown presets fail with the available list", () => {
	assert.throws(
		() => resolveSelection({ preset: "nope" }),
		/unknown preset "nope" \(available: ai, auth-hub, collaboration, full, minimal, planning, saas\)/,
	);
});

test("custom mode: the minimal base is always locked in", () => {
	const selection = resolveSelection({ features: ["core"] });
	assert.equal(selection.mode, "custom");
	assert.equal(selection.name, "custom");
	assert.equal(selection.decl.name, "custom");
	assert.deepEqual(
		selection.features.map((feature) => feature.id),
		MINIMAL,
	);
});

test("custom mode: billing works without issue-tracker hard dependencies", () => {
	const selection = resolveSelection({ features: ["billing"] });
	assert.ok(selection.enabled.has("billing"));
	assert.ok(!selection.enabled.has("webhooks"));
	assert.ok(!selection.enabled.has("attachments"));
	assert.equal(selection.features.length, MINIMAL.length + 1);
	assert.deepEqual(selection.decl.features, [...MINIMAL, "billing"]);
	assert.deepEqual(selection.decl.docs, BASE_DOCS);
});

test("custom mode: hard dependencies close transitively", () => {
	// mcp -> oauth-provider, ai -> favorites: favorites is neither in the
	// minimal base nor a direct dependency of mcp.
	const selection = resolveSelection({ features: ["mcp"] });
	for (const id of [
		"mcp",
		"oauth-provider",
		"ai",
		"capabilities",
		"api-keys",
		"favorites",
	]) {
		assert.ok(selection.enabled.has(id), `mcp closure needs "${id}"`);
	}
});

test("custom mode: unknown and duplicate ids fail with the available list", () => {
	assert.throws(
		() => resolveSelection({ features: ["nope"] }),
		/unknown feature "nope" \(available: /,
	);
	assert.throws(
		() => resolveSelection({ features: ["billing", "billing"] }),
		/duplicate feature "billing" in --features/,
	);
});

test("deriveDocs: feature docs follow the enabled set", () => {
	const withAi = new Set([...MINIMAL, "ai"]);
	assert.ok(deriveDocs(withAi).includes("docs/AI与MCP.md"));
	const withoutAi = new Set(MINIMAL);
	assert.ok(!deriveDocs(withoutAi).includes("docs/AI与MCP.md"));
	assert.deepEqual(deriveDocs(withoutAi), BASE_DOCS);
});

test("display metadata: every feature and preset declares label and description", () => {
	for (const feature of listFeatures()) {
		assert.ok(feature.label, `feature "${feature.id}" needs a label`);
		assert.ok(
			feature.description,
			`feature "${feature.id}" needs a description`,
		);
	}
	for (const name of listPresets()) {
		const decl = getPreset(name);
		assert.ok(decl.label, `preset "${name}" needs a label`);
		assert.ok(decl.description, `preset "${name}" needs a description`);
	}
});

test("each selectable documentation file exists in the template", () => {
	const docs = new Set([
		...listPresets().flatMap(
			(preset) => resolveSelection({ preset }).decl.docs ?? [],
		),
		...listFeatures().flatMap(
			({ id }) => resolveSelection({ features: [id] }).decl.docs ?? [],
		),
	]);
	for (const doc of docs) {
		assert.ok(
			statSync(path.join(REPO_ROOT, doc), { throwIfNoEntry: false })?.isFile(),
			doc,
		);
	}
});
