import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { getFeature, REPO_ROOT } from "./manifest";
import { parseImports, schemaFactoryInfo } from "./typescript-source";

export function featureTableKeys(id: string): string[] {
	const schemaPath = path.join(
		REPO_ROOT,
		"apps/api/src/features",
		id,
		"schema.ts",
	);
	return existsSync(schemaPath)
		? schemaFactoryInfo(schemaPath, readFileSync(schemaPath, "utf8")).keys
		: [];
}

export function i18nNamespaces(id: string): string[] {
	const namespaces = new Set<string>();
	for (const claim of getFeature(id).claims) {
		const match = claim.match(/^apps\/web\/src\/i18n\/locales\/en\/(.+)\.ts$/);
		if (match) namespaces.add(match[1]);
	}
	return [...namespaces];
}

export function registryOrder(): string[] {
	const registry = path.join(REPO_ROOT, "apps/web/src/features/registry.ts");
	return parseImports(readFileSync(registry, "utf8")).flatMap(({ module }) => {
		const match = module.match(/^\.\/([a-z0-9-]+)\/web$/);
		return match ? [match[1]] : [];
	});
}
