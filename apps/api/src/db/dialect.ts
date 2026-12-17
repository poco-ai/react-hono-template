export type SqlDialect = "sqlite" | "postgres";

let current: SqlDialect = "sqlite";

export const getSqlDialect = (): SqlDialect => current;

/** Selects the schema and SQL helpers for this process. */
export const setSqlDialect = (dialect: SqlDialect): void => {
	current = dialect;
};

/** Resolves `SQL_DIALECT` for the Bun server entry, defaulting to postgres. */
export const resolveServerDialect = (value: string | undefined): SqlDialect => {
	const raw = value?.trim() || "postgres";
	if (raw === "postgres" || raw === "sqlite") {
		return raw;
	}
	throw new Error(`Unknown SQL_DIALECT "${raw}". Expected sqlite or postgres.`);
};
