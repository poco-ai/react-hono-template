import ts from "@typescript/typescript6";

const parseSource = (name: string, source: string) =>
	ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);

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
): string {
	const file = parseSource("aggregate.ts", source);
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
		return ts.createPrinter().printFile(result.transformed[0]);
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
		if (ts.isNamedExports(node)) {
			return ts.factory.updateNamedExports(
				node,
				node.elements.filter(
					(item) => !tables.has((item.propertyName ?? item.name).text),
				),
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
