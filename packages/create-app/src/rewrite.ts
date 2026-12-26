import {
	existsSync,
	readdirSync,
	readFileSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { globToRegExp } from "./glob";
import type { ResolvedSelection } from "./manifest";
import { featureTableKeys, i18nNamespaces, registryOrder } from "./meta";
import {
	extractConstArrayLiterals,
	extractFieldArrayLiterals,
	inspectCloudflareConfig,
	parseImports,
	parseModuleSpecifiers,
	pruneObjectProperties,
	pruneRegistry,
	pruneSchema,
	pruneStarExports,
	removeParameterProps,
	replaceStringUnionType,
	sanitizeCloudflareConfigAst,
	stripRouteCallsAst,
} from "./typescript-source";

const BANNED_AUTHOR_VALUES = [
	"d9972c1e-73c5-4d0b-8a37-649f06b46fee",
	"104dbf8a6fae459682493aee112b46ed",
	"e3299b6523b3e90e23ce76f0004eda78",
	"poco-ai.workers.dev",
] as const;

/** Normalizes an output directory basename into a Cloudflare-safe worker slug. */
export function deriveProjectSlug(rawName: string): string {
	const slug = rawName
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug || "my-app";
}

/** Removes `import` statements whose module matches `shouldRemove`. */
export function removeImports(
	source: string,
	shouldRemove: (module: string) => boolean,
): { source: string; removedNames: string[] } {
	const statements = parseImports(source);
	const removedNames: string[] = [];
	let result = source;
	for (const statement of [...statements].reverse()) {
		if (!shouldRemove(statement.module)) continue;
		removedNames.push(...statement.localNames);
		result = result.slice(0, statement.start) + result.slice(statement.end);
	}
	return { source: result, removedNames };
}

/** Removes `.route(...)` chain calls that reference a removed import (AST-based). */
export function stripRouteCalls(
	source: string,
	removedNames: readonly string[],
): string {
	return stripRouteCallsAst(source, removedNames);
}

const readOut = (outDir: string, relativePath: string): string =>
	readFileSync(path.join(outDir, relativePath), "utf8");

const writeOut = (
	outDir: string,
	relativePath: string,
	content: string,
): void => {
	writeFileSync(path.join(outDir, relativePath), content);
};

function disabledFeatureIds(preset: ResolvedSelection): string[] {
	return preset.allFeatures
		.filter((feature) => !preset.enabled.has(feature.id))
		.map((feature) => feature.id);
}

function rewriteApiManifest(outDir: string, preset: ResolvedSelection): void {
	const relativePath = "apps/api/src/manifest.ts";
	const disabled = new Set(disabledFeatureIds(preset));
	const removed = removeImports(readOut(outDir, relativePath), (module) => {
		const id = module.match(/^\.\/features\/([a-z0-9-]+)\/module$/)?.[1];
		return id !== undefined && disabled.has(id);
	});
	const source = pruneRegistry(
		removed.source,
		new Set(["FEATURE_MODULES", "ENABLED_FEATURES"]),
		new Set([...disabled, ...removed.removedNames]),
	);
	writeOut(outDir, relativePath, source);
}

function rewriteApiApp(outDir: string, preset: ResolvedSelection): void {
	const relativePath = "apps/api/src/app.ts";
	let source = stripFeatureMarkers(readOut(outDir, relativePath), "//", preset);
	if (!preset.enabled.has("mcp")) {
		source = removeImports(
			source,
			(module) => module === "./features/mcp/config",
		).source;
	}
	writeOut(outDir, relativePath, source);
}

function rewriteApiRoutes(outDir: string, preset: ResolvedSelection): void {
	const relativePath = "apps/api/src/routes.ts";
	let source = readOut(outDir, relativePath);
	const disabled = disabledFeatureIds(preset);
	const featureModules = (module: string): string | null =>
		module.match(/^\.\/features\/([a-z0-9-]+)\//)?.[1] ?? null;
	const removed = removeImports(source, (module) => {
		const id = featureModules(module);
		return Boolean(id && disabled.includes(id));
	});
	source = stripRouteCallsAst(removed.source, removed.removedNames);

	if (disabled.includes("mcp")) {
		source = removeParameterProps(source, new Set(["mcp"]));
	}
	writeOut(outDir, relativePath, source);
}

function rewriteWebRegistry(outDir: string, preset: ResolvedSelection): void {
	const relativePath = "apps/web/src/features/registry.ts";
	const disabled = new Set(disabledFeatureIds(preset));
	const removed = removeImports(readOut(outDir, relativePath), (module) => {
		const id = module.match(/^\.\/([a-z0-9-]+)\/web$/)?.[1];
		return id !== undefined && disabled.has(id);
	});
	writeOut(
		outDir,
		relativePath,
		pruneRegistry(
			removed.source,
			new Set(["WEB_FEATURES"]),
			new Set(removed.removedNames),
		),
	);
	const publicPath = "apps/web/src/features/public-registry.ts";
	const contributions = readOut(outDir, publicPath);
	writeOut(
		outDir,
		publicPath,
		stripFeatureMarkers(contributions, "//", preset),
	);
}

function rewriteI18nAggregators(
	outDir: string,
	preset: ResolvedSelection,
): void {
	const namespaces = new Set<string>();
	for (const id of disabledFeatureIds(preset)) {
		for (const namespace of i18nNamespaces(id)) {
			namespaces.add(namespace);
		}
	}
	for (const language of ["en", "zh"]) {
		const relativePath = `apps/web/src/i18n/locales/${language}.ts`;
		const removed = removeImports(readOut(outDir, relativePath), (module) =>
			[...namespaces].some(
				(namespace) => module === `./${language}/${namespace}`,
			),
		);
		writeOut(
			outDir,
			relativePath,
			pruneObjectProperties(removed.source, new Set(removed.removedNames)),
		);
	}
}

function rewriteSharedIndex(outDir: string, preset: ResolvedSelection): void {
	const relativePath = "packages/shared/src/index.ts";
	const patterns = disabledClaimPatternsFor(preset);
	const source = pruneStarExports(readOut(outDir, relativePath), (module) => {
		if (!module.startsWith("./")) return false;
		const target = `packages/shared/src/${module.slice(2)}.ts`;
		return patterns.some((pattern) => pattern.test(target));
	});
	writeOut(outDir, relativePath, source);
}

function disabledClaimPatternsFor(preset: ResolvedSelection): RegExp[] {
	const patterns: RegExp[] = [];
	for (const id of disabledFeatureIds(preset)) {
		const feature = preset.allFeatures.find((entry) => entry.id === id);
		if (!feature) continue;
		for (const claim of feature.claims) patterns.push(globToRegExp(claim));
	}
	return patterns;
}

function rewriteApiSchema(outDir: string, preset: ResolvedSelection): void {
	const disabled = disabledFeatureIds(preset);
	const tableKeys = new Set(disabled.flatMap(featureTableKeys));
	const defineRelative = "apps/api/src/db/define-schema.ts";
	const removed = removeImports(readOut(outDir, defineRelative), (module) => {
		const id = module.match(/^\.\.\/features\/([a-z0-9-]+)\/schema$/)?.[1];
		return id !== undefined && disabled.includes(id);
	});
	const factories = new Set(removed.removedNames);
	writeOut(
		outDir,
		defineRelative,
		pruneSchema(removed.source, factories, tableKeys),
	);
	for (const name of ["schema", "schema.sqlite", "schema.pg", "auth-schema"]) {
		const relativePath = `apps/api/src/db/${name}.ts`;
		writeOut(
			outDir,
			relativePath,
			pruneSchema(readOut(outDir, relativePath), factories, tableKeys),
		);
	}
}

function rewriteWebTypes(outDir: string, preset: ResolvedSelection): void {
	const relativePath = "apps/web/src/features/web-types.ts";
	let source = readOut(outDir, relativePath);

	const sidebarTo: string[] = [];
	const sidebarLabels: string[] = [];
	const settingsTo: string[] = [];
	const adminTo: string[] = [];
	const mobileTo: string[] = [];

	const coreSidebar = existsSync(
		path.join(outDir, "apps/web/src/components/org-sidebar-nav.ts"),
	)
		? readOut(outDir, "apps/web/src/components/org-sidebar-nav.ts")
		: "";
	const coreSettings = readOut(
		outDir,
		"apps/web/src/components/org-settings-nav.ts",
	);
	const coreAdmin = readOut(
		outDir,
		"apps/web/src/components/platform-layout.tsx",
	);
	const coreMobile = readOut(
		outDir,
		"apps/web/src/components/mobile-tab-bar.tsx",
	);

	sidebarTo.push(
		...extractConstArrayLiterals(coreSidebar, "CORE_SIDEBAR_NAV", "to"),
	);
	settingsTo.push(
		...extractConstArrayLiterals(coreSettings, "CORE_SETTINGS_NAV", "to"),
	);
	adminTo.push(...extractConstArrayLiterals(coreAdmin, "CORE_ADMIN_NAV", "to"));
	mobileTo.push(
		...extractConstArrayLiterals(coreMobile, "CORE_MOBILE_TABS", "to"),
	);

	for (const id of registryOrder()) {
		if (!preset.enabled.has(id)) continue;
		const candidates = [
			`apps/web/src/features/${id}/web.ts`,
			`apps/web/src/features/${id}/web.tsx`,
		];
		const relative = candidates.find((candidate) =>
			existsSync(path.join(outDir, candidate)),
		);
		if (!relative) continue;
		const webSource = readOut(outDir, relative);
		sidebarTo.push(...extractFieldArrayLiterals(webSource, "nav", "to"));
		sidebarLabels.push(
			...extractFieldArrayLiterals(webSource, "nav", "labelKey"),
		);
		settingsTo.push(
			...extractFieldArrayLiterals(webSource, "settingsNav", "to"),
		);
		adminTo.push(...extractFieldArrayLiterals(webSource, "adminNav", "to"));
		mobileTo.push(...extractFieldArrayLiterals(webSource, "mobileTabs", "to"));
	}

	source = replaceStringUnionType(source, "OrgSidebarNavTo", sidebarTo);
	source = replaceStringUnionType(
		source,
		"OrgSidebarNavLabelKey",
		sidebarLabels,
	);
	source = replaceStringUnionType(source, "SettingsNavTo", settingsTo);
	source = replaceStringUnionType(source, "AdminNavTo", adminTo);
	source = replaceStringUnionType(source, "MobileTabTo", mobileTo);
	writeOut(outDir, relativePath, source);
}

function markerRegexes(commentPrefix: string): {
	startRe: RegExp;
	endRe: RegExp;
} {
	const suffix = commentPrefix === "<!--" ? "\\s*-->" : "";
	const escaped = commentPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return {
		startRe: new RegExp(
			`^\\s*${escaped} @feature:([a-z0-9-]+):start${suffix}\\s*$`,
		),
		endRe: new RegExp(
			`^\\s*${escaped} @feature:([a-z0-9-]+):end${suffix}\\s*$`,
		),
	};
}

/**
 * Fails when a feature marker is unbalanced or nested: an unterminated start
 * would silently delete the rest of the file.
 */
function assertMarkerPairs(source: string, commentPrefix: string): void {
	const { startRe, endRe } = markerRegexes(commentPrefix);
	const open: string[] = [];
	for (const line of source.split("\n")) {
		const start = line.match(startRe);
		if (start) {
			if (open.length > 0) {
				throw new Error(
					`nested feature marker "${start[1]}" (inside ${open.join(", ")})`,
				);
			}
			open.push(start[1]);
			continue;
		}
		const end = line.match(endRe);
		if (end) {
			const last = open.pop();
			if (last !== end[1]) {
				throw new Error(
					`unbalanced feature marker "${end[1]}" (open: ${last ?? "none"})`,
				);
			}
		}
	}
	if (open.length > 0) {
		throw new Error(`unterminated feature marker "${open[0]}"`);
	}
}

export function stripFeatureMarkers(
	source: string,
	commentPrefix: string,
	preset: ResolvedSelection,
): string {
	assertMarkerPairs(source, commentPrefix);
	const { startRe, endRe } = markerRegexes(commentPrefix);
	const output: string[] = [];
	let skip = false;
	for (const line of source.split("\n")) {
		const start = line.match(startRe);
		if (start) {
			skip = !preset.enabled.has(start[1]);
			continue;
		}
		const end = line.match(endRe);
		if (end) {
			skip = false;
			continue;
		}
		if (!skip) output.push(line);
	}
	return output.join("\n");
}

function assertNoAuthorValues(filePath: string, source: string): void {
	for (const needle of BANNED_AUTHOR_VALUES) {
		if (source.includes(needle)) {
			throw new Error(
				`${filePath} still contains template-author value "${needle}"`,
			);
		}
	}
}

export function rewriteCloudflareConfig(
	outDir: string,
	preset: ResolvedSelection,
	projectName?: string,
): void {
	const slug = deriveProjectSlug(projectName ?? path.basename(outDir));

	const apiRelative = "apps/api/cloudflare.config.ts";
	let apiSource = stripFeatureMarkers(
		readOut(outDir, apiRelative),
		"//",
		preset,
	);
	apiSource = sanitizeCloudflareConfigAst(apiSource, {
		workerName: `${slug}-api`,
		d1Name: `${slug}-db`,
		queueName: `${slug}-webhooks`,
		dlqName: `${slug}-webhooks-dlq`,
		s3Bucket: `${slug}-attachments`,
	});
	const inspected = inspectCloudflareConfig(apiSource);
	if (
		!preset.enabled.has("webhooks") &&
		(inspected.hasQueueTrigger || inspected.envKeys.includes("WEBHOOK_QUEUE"))
	) {
		throw new Error(
			"apps/api/cloudflare.config.ts still declares queue config without webhooks",
		);
	}
	if (!preset.enabled.has("mcp")) {
		for (const name of inspected.envKeys) {
			if (name.startsWith("MCP_")) {
				throw new Error(
					`apps/api/cloudflare.config.ts still declares ${name} without mcp`,
				);
			}
		}
	}
	if (!preset.enabled.has("attachments")) {
		for (const name of inspected.envKeys) {
			if (name.startsWith("S3_")) {
				throw new Error(
					`apps/api/cloudflare.config.ts still declares ${name} without attachments`,
				);
			}
		}
	}
	if (!preset.enabled.has("ai")) {
		for (const name of inspected.envKeys) {
			if (name.startsWith("RATE_LIMITER_AI_") || name.startsWith("AI_")) {
				throw new Error(
					`apps/api/cloudflare.config.ts still declares ${name} without ai`,
				);
			}
		}
	}
	assertNoAuthorValues(apiRelative, apiSource);
	writeOut(outDir, apiRelative, apiSource);

	const webRelative = "apps/web/cloudflare.config.ts";
	let webSource = stripFeatureMarkers(
		readOut(outDir, webRelative),
		"//",
		preset,
	);
	webSource = sanitizeCloudflareConfigAst(webSource, {
		workerName: `${slug}-web`,
	});
	assertNoAuthorValues(webRelative, webSource);
	writeOut(outDir, webRelative, webSource);
}

export function rewriteEnvironmentExamples(
	outDir: string,
	preset: ResolvedSelection,
): void {
	for (const relativePath of [
		"apps/api/.dev.vars.example",
		"apps/api/env.server.example",
		"docker-compose.yml",
	]) {
		const source = stripFeatureMarkers(
			readOut(outDir, relativePath),
			"#",
			preset,
		);
		// Collapse runs of blank lines left behind by removed sections.
		writeOut(outDir, relativePath, source.replace(/\n{3,}/g, "\n\n"));
	}
}

function rewriteReadme(outDir: string, preset: ResolvedSelection): void {
	const relativePath = "README.md";
	const source = stripFeatureMarkers(
		readOut(outDir, relativePath),
		"<!--",
		preset,
	);
	const header =
		preset.mode === "custom"
			? `> Generated from [react-hono-template](https://github.com/poco-ai/react-hono-template) with a custom selection (${preset.features.length} features on the minimal base).\n\n`
			: `> Generated from [react-hono-template](https://github.com/poco-ai/react-hono-template) preset \`${preset.name}\`.\n\n`;
	const allowedDocs = new Set(preset.decl.docs ?? []);
	const lines = source.split("\n").filter((line) => {
		if (line.includes("poco-ai.workers.dev")) return false;
		if (line.startsWith("[![") && line.includes("img.shields.io")) return false;
		const row = line.match(/^\| \[[^\]]+\]\((docs\/[^)]+)\)/);
		if (row && !allowedDocs.has(row[1])) return false;
		return true;
	});
	writeOut(outDir, relativePath, `${header}${lines.join("\n")}`);
}

function rewriteRootPackage(outDir: string): void {
	const relativePath = "package.json";
	const parsed = JSON.parse(readOut(outDir, relativePath)) as {
		scripts?: Record<string, string>;
		workspaces?: string[];
	};
	if (parsed.scripts) {
		delete parsed.scripts["create-app"];
		// The generated project has no packages/create-app: drop the
		// selection-resolution tests from its test script.
		if (parsed.scripts.test) {
			const segments = parsed.scripts.test
				.split("&&")
				.map((segment) => segment.trim())
				.filter(
					(segment) =>
						segment !== "" && !segment.includes("packages/create-app"),
				);
			if (segments.length > 0) parsed.scripts.test = segments.join(" && ");
		}
	}
	if (parsed.workspaces) {
		parsed.workspaces = parsed.workspaces.filter(
			(entry) => entry !== "presets",
		);
	}
	writeOut(outDir, relativePath, `${JSON.stringify(parsed, null, "\t")}\n`);
}

function rewriteApiTsconfig(outDir: string): void {
	const relativePath = "apps/api/tsconfig.json";
	const parsed = JSON.parse(readOut(outDir, relativePath)) as {
		include?: string[];
	};
	if (parsed.include) {
		parsed.include = parsed.include.filter(
			(entry) => entry !== "../../presets/**/*.ts",
		);
	}
	writeOut(outDir, relativePath, `${JSON.stringify(parsed, null, "\t")}\n`);
}

const TEST_REQUIREMENTS: Record<string, string[]> = {
	"packages/shared/tests/api-key-scopes.test.ts": ["api-keys"],
	"packages/shared/tests/oauth-client.test.ts": ["oauth-provider"],
	"packages/shared/tests/webhook-url.test.ts": ["webhooks"],
	"apps/api/tests/search-capabilities.test.ts": ["capabilities"],
	"apps/api/tests/routes.test.ts": ["attachments"],
	"apps/api/tests/cleanup.test.ts": ["attachments", "webhooks", "recurrences"],
	"apps/api/tests/redis-ports.test.ts": ["webhooks"],
	"apps/api/tests/remote-auth.test.ts": ["oauth-provider"],
	"apps/api/tests/shared-billing.test.ts": ["billing"],
	// Tests /api/orgs/:orgId/mcp/info and /mcp body limits via createApp({ mcpEnv }).
	"apps/api/tests/phase2-security.test.ts": ["mcp"],
	"apps/web/tests/feature-cache.test.ts": [
		"attachments",
		"webhooks",
		"billing",
		"api-keys",
	],
	"apps/web/tests/feature-requests.test.ts": ["attachments", "webhooks"],
	// The palette expectations pin the full merged order, so the test needs
	// every feature that contributes an entry (a custom selection can keep
	// ai while trimming e.g. public-api, which drops the api-docs action).
	"apps/web/tests/command-palette-actions.test.ts": [
		"ai",
		"api-keys",
		"webhooks",
		"billing",
		"public-api",
	],
	"apps/web/tests/issue-route-state.test.ts": ["cycles"],
	"apps/web/tests/phase4-frontend.test.ts": ["billing"],
};

function walkTestFiles(rootDir: string, relativeBase: string): string[] {
	if (!existsSync(rootDir)) return [];
	const files: string[] = [];
	for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
		const relative = `${relativeBase}/${entry.name}`;
		const absolute = path.join(rootDir, entry.name);
		if (entry.isDirectory()) {
			files.push(...walkTestFiles(absolute, relative));
		} else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
			files.push(relative);
		}
	}
	return files;
}

function importsDisabledFeature(
	source: string,
	relativePath: string,
	disabled: ReadonlySet<string>,
): boolean {
	for (const specifier of parseModuleSpecifiers(source, relativePath)) {
		if (/(?:^|\/)presets(?:\/|$)/.test(specifier)) return true;
		const match = specifier.match(/(?:^|\/)features\/([a-z0-9-]+)(?:\/|$)/);
		if (match && disabled.has(match[1])) return true;
	}
	return false;
}

export function rewriteTests(
	outDir: string,
	preset: ResolvedSelection,
): number {
	const smokePath = "apps/api/tests/postgres-smoke.impl.ts";
	if (existsSync(path.join(outDir, smokePath))) {
		writeOut(
			outDir,
			smokePath,
			stripFeatureMarkers(readOut(outDir, smokePath), "//", preset),
		);
	}
	const disabled = new Set(disabledFeatureIds(preset));
	let deleted = 0;
	for (const testsDir of [
		"apps/api/tests",
		"apps/web/tests",
		"packages/shared/tests",
	]) {
		const files = walkTestFiles(path.join(outDir, testsDir), testsDir);
		for (const relativePath of files) {
			const absolutePath = path.join(outDir, relativePath);
			const content = readFileSync(absolutePath, "utf8");
			const required = TEST_REQUIREMENTS[relativePath] ?? [];
			const missing = required.some((id) => !preset.enabled.has(id));
			const touchedDisabled = importsDisabledFeature(
				content,
				relativePath,
				disabled,
			);
			if (!missing && !touchedDisabled) continue;
			unlinkSync(absolutePath);
			deleted++;
		}
	}
	return deleted;
}

function rewriteDockerfile(outDir: string): void {
	const relativePath = "apps/api/Dockerfile";
	const source = readOut(outDir, relativePath);
	const stripped = source
		.split("\n")
		.filter(
			(line) =>
				!/^COPY\s+(?:packages\/create-app|presets)\/package\.json\b/.test(
					line.trim(),
				),
		)
		.join("\n");
	if (
		stripped.includes("packages/create-app/package.json") ||
		stripped.includes("presets/package.json")
	) {
		throw new Error(
			`${relativePath} still references template-only workspace manifests`,
		);
	}
	writeOut(outDir, relativePath, stripped);
}

export { rewriteDockerfile };

export function rewriteAggregators(
	outDir: string,
	preset: ResolvedSelection,
	projectName?: string,
): void {
	rewriteApiManifest(outDir, preset);
	rewriteApiApp(outDir, preset);
	rewriteApiRoutes(outDir, preset);
	rewriteWebRegistry(outDir, preset);
	rewriteI18nAggregators(outDir, preset);
	rewriteSharedIndex(outDir, preset);
	rewriteApiSchema(outDir, preset);
	rewriteWebTypes(outDir, preset);
	rewriteCloudflareConfig(outDir, preset, projectName);
	rewriteEnvironmentExamples(outDir, preset);
	rewriteDockerfile(outDir);
	rewriteReadme(outDir, preset);
	rewriteRootPackage(outDir);
	rewriteApiTsconfig(outDir);
	rewriteTests(outDir, preset);
}
