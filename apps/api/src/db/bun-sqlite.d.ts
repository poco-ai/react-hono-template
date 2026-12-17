/**
 * Minimal ambient typing for Bun's built-in SQLite driver used by the native
 * SQLite database module and DAO integration tests. `bun-types` is not a
 * dependency of this workspace.
 */
declare module "bun:sqlite" {
	export class Database {
		constructor(
			filename?: string,
			options?: {
				create?: boolean;
				readonly?: boolean;
				readwrite?: boolean;
			},
		);
		exec(sql: string): void;
		run(sql: string, ...params: readonly unknown[]): unknown;
		query(sql: string): {
			get(...params: readonly unknown[]): unknown;
			all(...params: readonly unknown[]): unknown[];
		};
		prepare(sql: string): unknown;
		close(): void;
	}
}
