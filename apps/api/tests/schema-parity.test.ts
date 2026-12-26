import assert from "node:assert/strict";
import { test } from "node:test";
import { getTableConfig as pgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as sqliteTableConfig } from "drizzle-orm/sqlite-core";
import { defineSchema } from "../src/db/define-schema";
import { resolveServerDialect } from "../src/db/dialect";

type ColumnConfig = {
	name: string;
	notNull: boolean;
	primary: boolean;
	getSQLType: () => string;
};

type IndexConfig = {
	config: {
		name: string;
		unique: boolean;
		columns: unknown[];
	};
};

type ForeignKeyConfig = {
	onDelete?: string;
	reference: () => {
		columns: { name: string }[];
		foreignColumns: { name: string }[];
		foreignTable: unknown;
	};
};

type TableConfig = {
	name: string;
	columns: ColumnConfig[];
	indexes: IndexConfig[];
	uniqueConstraints: { name?: string }[];
	foreignKeys: ForeignKeyConfig[];
};

const describeTable = (
	table: unknown,
	dialect: "sqlite" | "postgres",
): TableConfig | null => {
	try {
		if (dialect === "sqlite") {
			return sqliteTableConfig(table as never) as unknown as TableConfig;
		}
		return pgTableConfig(table as never) as unknown as TableConfig;
	} catch {
		return null;
	}
};

const names = (values: { name?: string }[]) =>
	values.map((value) => value.name ?? "").sort();

const indexNames = (indexes: IndexConfig[]) =>
	indexes.map((index) => index.config.name).sort();

const normalizeSqlType = (
	dialect: "sqlite" | "postgres",
	columnName: string,
	rawType: string,
) => {
	const type = rawType.toLowerCase();
	if (dialect === "postgres") {
		if (type === "boolean") return "bool";
		if (type === "bigint") return "int64";
		if (type === "integer") return "int32";
		if (type === "text") return "text";
		return type;
	}
	// SQLite stores booleans, timestamps, INT32, and INT64 as `integer`.
	if (type === "integer") {
		return `integer:${columnName}`;
	}
	return type;
};

const describeForeignKeys = (
	dialect: "sqlite" | "postgres",
	fks: ForeignKeyConfig[],
) =>
	fks
		.map((fk) => {
			const ref = fk.reference();
			const targetTable = describeTable(ref.foreignTable, dialect)?.name ?? "?";
			const from = ref.columns.map((c) => c.name).join(",");
			const to = ref.foreignColumns.map((c) => c.name).join(",");
			return `${from}->${targetTable}(${to}):${fk.onDelete ?? "no action"}`;
		})
		.sort();

const indexSummary = (indexes: IndexConfig[]) =>
	indexes
		.map((index) => ({
			name: index.config.name,
			unique: Boolean(index.config.unique),
			columnCount: index.config.columns.length,
		}))
		.sort((a, b) => a.name.localeCompare(b.name));

test("sqlite and postgres schemas share table, column, type, nullability, PK, index and FK parity", () => {
	const sqlite = defineSchema("sqlite");
	const postgres = defineSchema("postgres");
	const keys = Object.keys(sqlite).sort();
	assert.deepEqual(Object.keys(postgres).sort(), keys);

	let tables = 0;
	for (const key of keys) {
		const left = describeTable(sqlite[key as keyof typeof sqlite], "sqlite");
		const right = describeTable(
			postgres[key as keyof typeof postgres],
			"postgres",
		);
		if (!left && !right) continue;
		assert.ok(left, `${key} is a table on postgres only`);
		assert.ok(right, `${key} is a table on sqlite only`);
		tables += 1;
		assert.equal(right.name, left.name, key);
		assert.deepEqual(
			names(right.columns),
			names(left.columns),
			`${key} columns`,
		);
		const leftCols = new Map(left.columns.map((c) => [c.name, c]));
		const rightCols = new Map(right.columns.map((c) => [c.name, c]));
		for (const [colName, lCol] of leftCols) {
			const rCol = rightCols.get(colName);
			assert.ok(rCol, `${key}.${colName} missing on postgres`);
			assert.equal(rCol.notNull, lCol.notNull, `${key}.${colName} notNull`);
			assert.equal(rCol.primary, lCol.primary, `${key}.${colName} primary`);
			const lNorm = normalizeSqlType("sqlite", colName, lCol.getSQLType());
			const rNorm = normalizeSqlType("postgres", colName, rCol.getSQLType());
			if (lNorm.startsWith("integer:")) {
				assert.ok(
					rNorm === "bool" || rNorm === "int32" || rNorm === "int64",
					`${key}.${colName} expected integer/bool/bigint on postgres, got ${rNorm}`,
				);
			} else {
				assert.equal(rNorm, lNorm, `${key}.${colName} type`);
			}
		}
		assert.deepEqual(
			indexNames(right.indexes),
			indexNames(left.indexes),
			`${key} indexes`,
		);
		assert.deepEqual(
			indexSummary(right.indexes),
			indexSummary(left.indexes),
			`${key} index metadata`,
		);
		assert.deepEqual(
			names(right.uniqueConstraints),
			names(left.uniqueConstraints),
			`${key} unique constraints`,
		);
		assert.deepEqual(
			describeForeignKeys("postgres", right.foreignKeys),
			describeForeignKeys("sqlite", left.foreignKeys),
			`${key} foreign keys`,
		);
	}
	assert.ok(tables > 10);
});

test("billing byte/token/credit columns use bigint (int64) on postgres", () => {
	const pg = defineSchema("postgres") as Record<string, unknown>;
	if (!("quotaPolicies" in pg)) return;
	const expectedInt64: Array<[string, string[]]> = [
		["quotaPolicies", ["included", "credit_rate"]],
		["usageBalances", ["granted", "consumed", "reserved"]],
		["creditBalances", ["balance", "reserved"]],
		["usageLedger", ["quantity", "credits_delta"]],
		[
			"quotaReservations",
			["estimated", "settled", "meter_held", "credits_held"],
		],
	];
	for (const [tableKey, cols] of expectedInt64) {
		const table = pg[tableKey] as Parameters<typeof pgTableConfig>[0];
		const config = describeTable(table, "postgres");
		assert.ok(config, `${tableKey} must exist`);
		const byName = new Map(config.columns.map((c) => [c.name, c]));
		for (const col of cols) {
			assert.equal(
				byName.get(col)?.getSQLType().toLowerCase(),
				"bigint",
				`${tableKey}.${col} must be bigint on postgres`,
			);
		}
	}
});

test("cross-slice foreign keys survive the schema spread order", () => {
	// `issues.cycleId` is a deferred `kit.ref("cycles", "id")` foreign key,
	// registered only when the cycles tables are spread before issues. This
	// pins the aggregator order so a reorder cannot silently drop the FK.
	const built = defineSchema("sqlite") as unknown as Record<
		string,
		Parameters<typeof sqliteTableConfig>[0]
	>;
	// Trimmed presets may drop either slice; the invariants below only apply
	// when both tables exist (the template ships them together).
	if (!("issues" in built) || !("cycles" in built)) return;
	const foreignKeys = sqliteTableConfig(built.issues).foreignKeys;
	const cycleFk = foreignKeys.find(
		(fk) => fk.reference().foreignTable === built.cycles,
	);
	assert.ok(cycleFk, "issues must keep its cycle foreign key");
	assert.equal(cycleFk.onDelete, "set null");
});

test("resolveServerDialect accepts postgres and sqlite and rejects unknown dialects", () => {
	assert.equal(resolveServerDialect(undefined), "postgres");
	assert.equal(resolveServerDialect("postgres"), "postgres");
	assert.equal(resolveServerDialect("sqlite"), "sqlite");
	assert.throws(() => resolveServerDialect("mysql"), /Unknown SQL_DIALECT/);
	assert.throws(() => resolveServerDialect("oracle"), /Unknown SQL_DIALECT/);
});
