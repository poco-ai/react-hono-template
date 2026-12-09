import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";

const sourceRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../src",
);
function files(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const file = path.join(directory, entry.name);
		return entry.isDirectory()
			? files(file)
			: /\.tsx?$/.test(file) && !file.endsWith("routeTree.gen.ts")
				? [file]
				: [];
	});
}

test("views consume feature data instead of owning business requests or cache policies", {
	timeout: 30_000,
}, () => {
	const views = [
		...new Set([
			...files(path.join(sourceRoot, "pages")),
			...files(path.join(sourceRoot, "routes")),
			...files(path.join(sourceRoot, "components")),
			...files(path.join(sourceRoot, "features")).filter(
				(file) =>
					!file.endsWith("/data.ts") && !file.endsWith("/chat-provider.tsx"),
			),
		]),
	];
	for (const file of views) {
		const source = readFileSync(file, "utf8");
		const tree = ts.createSourceFile(
			file,
			source,
			ts.ScriptTarget.Latest,
			true,
		);
		function visit(node: ts.Node) {
			if (ts.isImportDeclaration(node)) {
				const module = (node.moduleSpecifier as ts.StringLiteral).text;
				assert.ok(!module.includes("lib/queries"), file);
				if (module === "@/lib/api") {
					const bindings = node.importClause?.namedBindings;
					const names =
						bindings && ts.isNamedImports(bindings)
							? bindings.elements.map((element) => element.name.text)
							: [];
					assert.ok(
						!names.includes("client"),
						`${file} must use the owning features/*/data.ts module`,
					);
				}
				if (module === "@/lib/auth-client") {
					const allowed =
						file === path.join(sourceRoot, "routes", "__root.tsx") ||
						file ===
							path.join(sourceRoot, "features", "members", "guards.ts") ||
						file.includes(`${path.sep}components${path.sep}auth${path.sep}`);
					assert.ok(
						allowed,
						`${file} must use the owning features/*/data.ts module`,
					);
				}
				if (module === "@tanstack/react-query") {
					// Note: `features/ai/chat-provider.tsx` (in the features root,
					// not components/) is the documented single owner of the chat
					// stream and may forward a queryClient to the AI data layer.
					// Files under features/*/components must stay free of these.
					assert.doesNotMatch(
						node.getText(tree),
						/\b(useMutation|useQueryClient)\b/,
						file,
					);
				}
			}
			if (ts.isPropertyAssignment(node)) {
				assert.ok(
					!["mutationFn", "queryFn", "queryKey"].includes(
						node.name.getText(tree),
					),
					file,
				);
			}
			if (
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text === "fetch"
			) {
				assert.fail(`${file} must not call fetch directly`);
			}
			if (
				ts.isCallExpression(node) &&
				ts.isPropertyAccessExpression(node.expression)
			) {
				assert.doesNotMatch(
					node.expression.name.text,
					/^\$(get|post|patch|delete|put)$|^(invalidateQueries|setQueryData|removeQueries)$/,
					file,
				);
			}
			ts.forEachChild(node, visit);
		}
		visit(tree);
	}
});

test("UI labels, inputs and global shortcuts use the shared web infrastructure", {
	timeout: 30_000,
}, () => {
	const textAttributes = new Set(["aria-label", "alt", "placeholder", "title"]);
	for (const file of files(sourceRoot)) {
		const tree = ts.createSourceFile(
			file,
			readFileSync(file, "utf8"),
			ts.ScriptTarget.Latest,
			true,
		);
		function visit(node: ts.Node) {
			if (
				ts.isJsxAttribute(node) &&
				textAttributes.has(node.name.getText(tree)) &&
				node.initializer &&
				ts.isStringLiteral(node.initializer)
			) {
				assert.doesNotMatch(
					node.initializer.text,
					/\p{L}/u,
					`${file}: translate ${node.name.getText(tree)}`,
				);
			}
			if (
				(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
				node.tagName.getText(tree) === "input"
			) {
				const type = node.attributes.properties.find(
					(attr) =>
						ts.isJsxAttribute(attr) && attr.name.getText(tree) === "type",
				);
				assert.ok(
					type &&
						ts.isJsxAttribute(type) &&
						type.initializer &&
						ts.isStringLiteral(type.initializer) &&
						["file", "hidden"].includes(type.initializer.text),
					`${file}: use Input for visible fields`,
				);
			}
			if (
				ts.isCallExpression(node) &&
				ts.isPropertyAccessExpression(node.expression) &&
				node.expression.name.text === "addEventListener" &&
				["window", "document", "globalThis"].includes(
					node.expression.expression.getText(tree),
				)
			) {
				const event = node.arguments[0];
				assert.ok(
					!event || !ts.isStringLiteral(event) || event.text !== "keydown",
					`${file}: register global shortcuts with react-hotkeys`,
				);
			}
			ts.forEachChild(node, visit);
		}
		visit(tree);
	}
});

test("feature data imports never depend on views and remain acyclic", {
	timeout: 30_000,
}, () => {
	const modules = files(path.join(sourceRoot, "features")).filter((f) =>
		f.endsWith("/data.ts"),
	);
	const dependencies = new Map<string, string[]>();
	for (const file of modules) {
		const tree = ts.createSourceFile(
			file,
			readFileSync(file, "utf8"),
			ts.ScriptTarget.Latest,
			true,
		);
		const imports = tree.statements.filter(ts.isImportDeclaration);
		const targets: string[] = [];
		for (const node of imports) {
			const module = (node.moduleSpecifier as ts.StringLiteral).text;
			assert.doesNotMatch(
				module,
				/(^|\/)(pages|routes|components)(\/|$)/,
				file,
			);
			if (node.importClause?.isTypeOnly) continue;
			if (
				node.importClause?.namedBindings &&
				ts.isNamedImports(node.importClause.namedBindings) &&
				node.importClause.namedBindings.elements.every((e) => e.isTypeOnly)
			)
				continue;
			const target = module.startsWith("@/")
				? path.resolve(sourceRoot, module.slice(2))
				: module.startsWith(".")
					? path.resolve(path.dirname(file), module)
					: undefined;
			if (target && modules.includes(`${target}.ts`))
				targets.push(`${target}.ts`);
		}
		dependencies.set(file, targets);
	}
	function visit(file: string, ancestors: string[]) {
		assert.ok(
			!ancestors.includes(file),
			`Cycle: ${[...ancestors, file].join(" → ")}`,
		);
		for (const next of dependencies.get(file) ?? [])
			visit(next, [...ancestors, file]);
	}
	for (const file of modules) visit(file, []);
});

test("shared query keys stay dependency-free", () => {
	const file = path.join(sourceRoot, "features", "keys.ts");
	const tree = ts.createSourceFile(
		file,
		readFileSync(file, "utf8"),
		ts.ScriptTarget.Latest,
		true,
	);
	const imports = tree.statements.filter(ts.isImportDeclaration);
	assert.equal(
		imports.length,
		0,
		"features/keys.ts must not import other modules",
	);
});
