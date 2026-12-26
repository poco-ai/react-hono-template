import ts from "@typescript/typescript6";

const parseSource = (name: string, source: string) =>
	ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);

const printTransformed = (file: ts.SourceFile): string =>
	ts.createPrinter().printFile(file);

/** Parse the factory's own return statement. Nested Drizzle callbacks also return objects. */
export function schemaFactoryInfo(name: string, source: string) {
	const file = parseSource(name, source);
	for (const statement of file.statements) {
		if (
			!ts.isVariableStatement(statement) ||
			!statement.modifiers?.some(
				(modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
			)
		)
			continue;
		for (const declaration of statement.declarationList.declarations) {
			const factory = declaration.name.getText(file);
			const fn = declaration.initializer;
			if (!/^define\w+Tables$/.test(factory) || !fn || !ts.isArrowFunction(fn))
				continue;
			const body = fn.body;
			let expr = ts.isBlock(body)
				? body.statements.find(ts.isReturnStatement)?.expression
				: body;
			while (expr && ts.isParenthesizedExpression(expr)) expr = expr.expression;
			if (!expr || !ts.isObjectLiteralExpression(expr))
				throw new Error(`${name}: expected table object from ${factory}`);
			const keys = expr.properties.map((property) => {
				if (
					(ts.isShorthandPropertyAssignment(property) ||
						ts.isPropertyAssignment(property)) &&
					(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
				)
					return property.name.text;
				throw new Error(`${name}: expected a named table export`);
			});
			return { factory, keys };
		}
	}
	throw new Error(`${name}: missing exported schema factory`);
}

function rewriteSyntax(
	source: string,
	edit: (node: ts.Node) => ts.Node | undefined,
	fileName = "aggregate.ts",
): string {
	const file = parseSource(fileName, source);
	const result = ts.transform(file, [
		(context) => {
			const visit: ts.Visitor = (node) => {
				const edited = edit(node);
				return edited && ts.visitEachChild(edited, visit, context);
			};
			return (root) => ts.visitEachChild(root, visit, context);
		},
	]);
	try {
		return printTransformed(result.transformed[0]);
	} finally {
		result.dispose();
	}
}

export function pruneRegistry(
	source: string,
	arrays: ReadonlySet<string>,
	entries: ReadonlySet<string>,
): string {
	if (entries.size === 0) return source;
	return rewriteSyntax(source, (node) => {
		if (!ts.isArrayLiteralExpression(node)) return node;
		let parent = node.parent;
		while (
			ts.isAsExpression(parent) ||
			ts.isSatisfiesExpression(parent) ||
			ts.isParenthesizedExpression(parent)
		)
			parent = parent.parent;
		if (
			!ts.isVariableDeclaration(parent) ||
			!ts.isIdentifier(parent.name) ||
			!arrays.has(parent.name.text)
		)
			return node;
		return ts.factory.updateArrayLiteralExpression(
			node,
			node.elements.filter(
				(entry) =>
					!(ts.isIdentifier(entry) || ts.isStringLiteral(entry)) ||
					!entries.has(entry.text),
			),
		);
	});
}

/** Remove shorthand or named properties from top-level object literals (e.g. i18n locale bundles). */
export function pruneObjectProperties(
	source: string,
	names: ReadonlySet<string>,
): string {
	if (names.size === 0) return source;
	return rewriteSyntax(source, (node) => {
		if (!ts.isObjectLiteralExpression(node)) return node;
		let parent = node.parent;
		while (
			ts.isAsExpression(parent) ||
			ts.isSatisfiesExpression(parent) ||
			ts.isParenthesizedExpression(parent)
		)
			parent = parent.parent;
		if (!ts.isVariableDeclaration(parent)) return node;
		const filtered = node.properties.filter((property) => {
			if (ts.isShorthandPropertyAssignment(property)) {
				return !names.has(property.name.text);
			}
			if (
				ts.isPropertyAssignment(property) &&
				(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
			) {
				return !names.has(property.name.text);
			}
			return true;
		});
		if (filtered.length === node.properties.length) return node;
		return ts.factory.updateObjectLiteralExpression(node, filtered);
	});
}

/** Remove a disabled factory's spread, table exports and auth re-exports. */
export function pruneSchema(
	source: string,
	factories: ReadonlySet<string>,
	tables: ReadonlySet<string>,
): string {
	if (tables.size === 0 && factories.size === 0) return source;
	return rewriteSyntax(source, (node) => {
		if (
			ts.isSpreadAssignment(node) &&
			ts.isCallExpression(node.expression) &&
			ts.isIdentifier(node.expression.expression) &&
			factories.has(node.expression.expression.text)
		)
			return undefined;
		if (
			ts.isExportDeclaration(node) &&
			node.exportClause &&
			ts.isNamedExports(node.exportClause)
		) {
			const remaining = node.exportClause.elements.filter(
				(item) => !tables.has((item.propertyName ?? item.name).text),
			);
			if (remaining.length === 0) return undefined;
			if (remaining.length === node.exportClause.elements.length) return node;
			return ts.factory.updateExportDeclaration(
				node,
				node.modifiers,
				node.isTypeOnly,
				ts.factory.updateNamedExports(node.exportClause, remaining),
				node.moduleSpecifier,
				node.attributes,
			);
		}
		if (ts.isVariableStatement(node)) {
			const declarations = node.declarationList.declarations.filter(
				({ initializer }) =>
					!initializer ||
					!ts.isPropertyAccessExpression(initializer) ||
					!ts.isIdentifier(initializer.expression) ||
					initializer.expression.text !== "built" ||
					!tables.has(initializer.name.text),
			);
			if (!declarations.length) return undefined;
			return ts.factory.updateVariableStatement(
				node,
				node.modifiers,
				ts.factory.updateVariableDeclarationList(
					node.declarationList,
					declarations,
				),
			);
		}
		return node;
	});
}

/** Removes `export * from "..."` declarations whose module matches `shouldRemove`. */
export function pruneStarExports(
	source: string,
	shouldRemove: (module: string) => boolean,
): string {
	return rewriteSyntax(source, (node) => {
		if (
			ts.isExportDeclaration(node) &&
			!node.exportClause &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier) &&
			shouldRemove(node.moduleSpecifier.text)
		) {
			return undefined;
		}
		return node;
	});
}

function containsIdentifier(
	node: ts.Node,
	names: ReadonlySet<string>,
): boolean {
	let found = false;
	const walk = (current: ts.Node) => {
		if (found) return;
		if (ts.isIdentifier(current) && names.has(current.text)) {
			found = true;
			return;
		}
		ts.forEachChild(current, walk);
	};
	walk(node);
	return found;
}

/** Removes `.route(...)` chained calls whose arguments reference any removed identifier. */
export function stripRouteCallsAst(
	source: string,
	removedNames: readonly string[],
): string {
	if (removedNames.length === 0) return source;
	const targets = new Set(removedNames);
	const file = parseSource("routes.ts", source);
	const result = ts.transform(file, [
		(context) => {
			const visit: ts.Visitor = (node) => {
				if (
					ts.isCallExpression(node) &&
					ts.isPropertyAccessExpression(node.expression) &&
					node.expression.name.text === "route" &&
					node.arguments.some((arg) => containsIdentifier(arg, targets))
				) {
					return ts.visitNode(node.expression.expression, visit);
				}
				return ts.visitEachChild(node, visit, context);
			};
			return (root) => ts.visitEachChild(root, visit, context);
		},
	]);
	try {
		return printTransformed(result.transformed[0]);
	} finally {
		result.dispose();
	}
}

/** Removes named properties from destructured object parameters and their inline type literals. */
export function removeParameterProps(
	source: string,
	propNames: ReadonlySet<string>,
): string {
	if (propNames.size === 0) return source;
	return rewriteSyntax(source, (node) => {
		if (ts.isObjectBindingPattern(node)) {
			const elements = node.elements.filter((element) => {
				const name = element.propertyName ?? element.name;
				return !(ts.isIdentifier(name) && propNames.has(name.text));
			});
			if (elements.length === node.elements.length) return node;
			return ts.factory.updateObjectBindingPattern(node, elements);
		}
		if (ts.isTypeLiteralNode(node)) {
			const members = node.members.filter((member) => {
				if (!ts.isPropertySignature(member) || !member.name) return true;
				return !(
					(ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
					propNames.has(member.name.text)
				);
			});
			if (members.length === node.members.length) return node;
			return ts.factory.updateTypeLiteralNode(
				node,
				ts.factory.createNodeArray(members),
			);
		}
		return node;
	});
}

function collectPropertyStringLiterals(
	expr: ts.Expression,
	key: string,
): string[] {
	const values: string[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isObjectLiteralExpression(node)) {
			for (const prop of node.properties) {
				if (
					ts.isPropertyAssignment(prop) &&
					(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
					prop.name.text === key &&
					ts.isStringLiteral(prop.initializer)
				) {
					values.push(prop.initializer.text);
				}
			}
			return;
		}
		ts.forEachChild(node, visit);
	};
	visit(expr);
	return values;
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
	let current = expr;
	while (
		ts.isAsExpression(current) ||
		ts.isSatisfiesExpression(current) ||
		ts.isParenthesizedExpression(current)
	) {
		current = current.expression;
	}
	return current;
}

/** Extracts string literal values of `propKey` from an exported array constant. */
export function extractConstArrayLiterals(
	source: string,
	constName: string,
	propKey: string,
): string[] {
	const file = parseSource("nav.ts", source);
	for (const statement of file.statements) {
		if (!ts.isVariableStatement(statement)) continue;
		for (const decl of statement.declarationList.declarations) {
			if (
				!ts.isIdentifier(decl.name) ||
				decl.name.text !== constName ||
				!decl.initializer
			)
				continue;
			const init = unwrapExpr(decl.initializer);
			if (ts.isArrayLiteralExpression(init)) {
				return collectPropertyStringLiterals(init, propKey);
			}
		}
	}
	return [];
}

/** Extracts string literal values of `propKey` from `field: () => [...]` inside a feature declaration. */
export function extractFieldArrayLiterals(
	source: string,
	fieldName: string,
	propKey: string,
): string[] {
	const file = parseSource("web.ts", source);
	const values: string[] = [];
	const visit = (node: ts.Node) => {
		if (
			ts.isPropertyAssignment(node) &&
			(ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
			node.name.text === fieldName &&
			ts.isArrowFunction(node.initializer)
		) {
			const body = node.initializer.body;
			const expr = ts.isBlock(body)
				? body.statements.find(ts.isReturnStatement)?.expression
				: body;
			if (expr) {
				const unwrapped = unwrapExpr(expr);
				if (ts.isArrayLiteralExpression(unwrapped)) {
					values.push(...collectPropertyStringLiterals(unwrapped, propKey));
				}
			}
			return;
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return values;
}

/** Replaces an exported string-literal union type alias with the ordered entries. */
export function replaceStringUnionType(
	source: string,
	typeName: string,
	entries: readonly string[],
): string {
	return rewriteSyntax(source, (node) => {
		if (!ts.isTypeAliasDeclaration(node) || node.name.text !== typeName) {
			return node;
		}
		const existing: string[] = [];
		if (ts.isUnionTypeNode(node.type)) {
			for (const member of node.type.types) {
				if (
					ts.isLiteralTypeNode(member) &&
					ts.isStringLiteral(member.literal)
				) {
					existing.push(member.literal.text);
				}
			}
		} else if (
			ts.isLiteralTypeNode(node.type) &&
			ts.isStringLiteral(node.type.literal)
		) {
			existing.push(node.type.literal.text);
		}
		const entrySet = new Set(entries);
		const ordered = [
			...new Set([
				...existing.filter((value) => entrySet.has(value)),
				...entries,
			]),
		];
		const nextType =
			ordered.length === 0
				? ts.factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
				: ordered.length === 1
					? ts.factory.createLiteralTypeNode(
							ts.factory.createStringLiteral(ordered[0]),
						)
					: ts.factory.createUnionTypeNode(
							ordered.map((value) =>
								ts.factory.createLiteralTypeNode(
									ts.factory.createStringLiteral(value),
								),
							),
						);
		return ts.factory.updateTypeAliasDeclaration(
			node,
			node.modifiers,
			node.name,
			node.typeParameters,
			nextType,
		);
	});
}

export function parseImports(source: string) {
	const file = parseSource("imports.ts", source);
	return file.statements.filter(ts.isImportDeclaration).flatMap((statement) => {
		if (!ts.isStringLiteral(statement.moduleSpecifier)) return [];
		const clause = statement.importClause;
		const localNames = clause?.name ? [clause.name.text] : [];
		const bindings = clause?.namedBindings;
		if (bindings && ts.isNamedImports(bindings)) {
			localNames.push(...bindings.elements.map((entry) => entry.name.text));
		} else if (bindings) {
			localNames.push(bindings.name.text);
		}
		return [
			{
				start: statement.getStart(file),
				end: statement.end,
				module: statement.moduleSpecifier.text,
				localNames,
			},
		];
	});
}

/** Collects static imports, re-exports, dynamic `import()`, and `require()` specifiers. */
export function parseModuleSpecifiers(
	source: string,
	fileName = "module.tsx",
): string[] {
	const file = parseSource(fileName, source);
	const specifiers = new Set<string>();
	const visit = (node: ts.Node) => {
		if (
			(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			specifiers.add(node.moduleSpecifier.text);
		} else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
			const first = node.arguments[0];
			if (
				(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
					(ts.isIdentifier(node.expression) &&
						node.expression.text === "require")) &&
				ts.isStringLiteral(first)
			) {
				specifiers.add(first.text);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return [...specifiers];
}

export type CloudflareConfigInspect = {
	workerName?: string;
	envKeys: string[];
	hasQueueTrigger: boolean;
};

/** Inspects a `cloudflare.config.ts` file via AST without executing it. */
export function inspectCloudflareConfig(
	source: string,
): CloudflareConfigInspect {
	const file = parseSource("cloudflare.config.ts", source);
	let workerName: string | undefined;
	const envKeys: string[] = [];
	let hasQueueTrigger = false;

	const visit = (node: ts.Node) => {
		if (
			ts.isPropertyAssignment(node) &&
			ts.isIdentifier(node.name) &&
			node.name.text === "worker" &&
			ts.isObjectLiteralExpression(node.initializer)
		) {
			for (const prop of node.initializer.properties) {
				if (
					ts.isPropertyAssignment(prop) &&
					ts.isIdentifier(prop.name) &&
					prop.name.text === "name" &&
					ts.isStringLiteral(prop.initializer)
				) {
					workerName = prop.initializer.text;
				}
				if (
					ts.isPropertyAssignment(prop) &&
					ts.isIdentifier(prop.name) &&
					prop.name.text === "env" &&
					ts.isObjectLiteralExpression(prop.initializer)
				) {
					for (const envProp of prop.initializer.properties) {
						if (
							ts.isPropertyAssignment(envProp) &&
							(ts.isIdentifier(envProp.name) ||
								ts.isStringLiteral(envProp.name))
						) {
							envKeys.push(envProp.name.text);
						}
					}
				}
				if (
					ts.isPropertyAssignment(prop) &&
					ts.isIdentifier(prop.name) &&
					prop.name.text === "triggers" &&
					ts.isArrayLiteralExpression(prop.initializer)
				) {
					for (const entry of prop.initializer.elements) {
						if (
							ts.isCallExpression(entry) &&
							ts.isPropertyAccessExpression(entry.expression) &&
							ts.isIdentifier(entry.expression.expression) &&
							entry.expression.expression.text === "triggers" &&
							entry.expression.name.text === "queue"
						) {
							hasQueueTrigger = true;
						}
					}
				}
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return { workerName, envKeys, hasQueueTrigger };
}

/** Rewrites template-author resource IDs, names, and domains inside `cloudflare.config.ts`. */
export function sanitizeCloudflareConfigAst(
	source: string,
	options: {
		workerName: string;
		d1Name?: string;
		queueName?: string;
		dlqName?: string;
		s3Bucket?: string;
	},
): string {
	return rewriteSyntax(
		source,
		(node) => {
			if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
				const propName = node.name.text;
				// worker.name
				if (
					propName === "name" &&
					ts.isStringLiteral(node.initializer) &&
					ts.isObjectLiteralExpression(node.parent) &&
					ts.isPropertyAssignment(node.parent.parent) &&
					ts.isIdentifier(node.parent.parent.name) &&
					node.parent.parent.name.text === "worker"
				) {
					return ts.factory.updatePropertyAssignment(
						node,
						node.name,
						ts.factory.createStringLiteral(options.workerName),
					);
				}
				// bindings.d1({ name, id })
				if (
					ts.isObjectLiteralExpression(node.parent) &&
					ts.isCallExpression(node.parent.parent) &&
					ts.isPropertyAccessExpression(node.parent.parent.expression) &&
					ts.isIdentifier(node.parent.parent.expression.expression) &&
					node.parent.parent.expression.expression.text === "bindings"
				) {
					const helper = node.parent.parent.expression.name.text;
					if (helper === "d1" && ts.isStringLiteral(node.initializer)) {
						if (propName === "id") {
							return ts.factory.updatePropertyAssignment(
								node,
								node.name,
								ts.factory.createStringLiteral("<REPLACE_WITH_D1_DATABASE_ID>"),
							);
						}
						if (propName === "name" && options.d1Name) {
							return ts.factory.updatePropertyAssignment(
								node,
								node.name,
								ts.factory.createStringLiteral(options.d1Name),
							);
						}
					}
					if (
						helper === "kv" &&
						propName === "id" &&
						ts.isStringLiteral(node.initializer)
					) {
						return ts.factory.updatePropertyAssignment(
							node,
							node.name,
							ts.factory.createStringLiteral("<REPLACE_WITH_KV_NAMESPACE_ID>"),
						);
					}
					if (
						helper === "queue" &&
						propName === "name" &&
						options.queueName &&
						ts.isStringLiteral(node.initializer)
					) {
						return ts.factory.updatePropertyAssignment(
							node,
							node.name,
							ts.factory.createStringLiteral(options.queueName),
						);
					}
				}
				// triggers.queue({ name, deadLetterQueue })
				if (
					ts.isObjectLiteralExpression(node.parent) &&
					ts.isCallExpression(node.parent.parent) &&
					ts.isPropertyAccessExpression(node.parent.parent.expression) &&
					ts.isIdentifier(node.parent.parent.expression.expression) &&
					node.parent.parent.expression.expression.text === "triggers" &&
					node.parent.parent.expression.name.text === "queue" &&
					ts.isStringLiteral(node.initializer)
				) {
					if (propName === "name" && options.queueName) {
						return ts.factory.updatePropertyAssignment(
							node,
							node.name,
							ts.factory.createStringLiteral(options.queueName),
						);
					}
					if (propName === "deadLetterQueue" && options.dlqName) {
						return ts.factory.updatePropertyAssignment(
							node,
							node.name,
							ts.factory.createStringLiteral(options.dlqName),
						);
					}
				}
				// env vars using bindings.text(...)
				if (
					ts.isCallExpression(node.initializer) &&
					ts.isPropertyAccessExpression(node.initializer.expression) &&
					ts.isIdentifier(node.initializer.expression.expression) &&
					node.initializer.expression.expression.text === "bindings" &&
					node.initializer.expression.name.text === "text" &&
					node.initializer.arguments.length === 1 &&
					ts.isStringLiteral(node.initializer.arguments[0])
				) {
					const rawValue = node.initializer.arguments[0].text;
					let nextValue: string | null = null;
					if (propName === "S3_ENDPOINT") {
						nextValue =
							"https://<REPLACE_WITH_ACCOUNT_ID>.r2.cloudflarestorage.com";
					} else if (propName === "S3_BUCKET" && options.s3Bucket) {
						nextValue = options.s3Bucket;
					} else if (rawValue.includes("poco-ai.workers.dev")) {
						nextValue = rawValue
							.replaceAll(
								"https://react-hono-api.poco-ai.workers.dev",
								"https://<REPLACE_WITH_API_DOMAIN>",
							)
							.replaceAll(
								"https://react-hono-web.poco-ai.workers.dev",
								"https://<REPLACE_WITH_WEB_DOMAIN>",
							)
							.replace(
								/https:\/\/[a-z0-9-]+\.poco-ai\.workers\.dev/gi,
								"https://<REPLACE_WITH_DOMAIN>",
							);
					}
					if (nextValue !== null && nextValue !== rawValue) {
						return ts.factory.updatePropertyAssignment(
							node,
							node.name,
							ts.factory.updateCallExpression(
								node.initializer,
								node.initializer.expression,
								node.initializer.typeArguments,
								[ts.factory.createStringLiteral(nextValue)],
							),
						);
					}
				}
			}
			return node;
		},
		"cloudflare.config.ts",
	);
}
