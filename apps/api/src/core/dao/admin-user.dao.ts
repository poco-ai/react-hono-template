import { and, count, desc, eq, sql } from "drizzle-orm";
import {
	session as sessionTable,
	user as userTable,
} from "../../db/auth-schema";
import { getSqlDialect } from "../../db/dialect";
import { runBatch } from "../../db/run-batch";
import type { Database } from "../../db/types";
import type {
	AdminUserDto,
	ListAdminUsersDto,
	ListAdminUsersQueryDto,
} from "../dto/admin-user.dto";
import { instrMatch } from "./search-sql";

type UserRow = typeof userTable.$inferSelect;

const toDto = (row: UserRow): AdminUserDto => ({
	id: row.id,
	name: row.name,
	email: row.email,
	image: row.image,
	emailVerified: row.emailVerified,
	role: row.role,
	banned: row.banned,
	banReason: row.banReason,
	banExpires: row.banExpires ? row.banExpires.toISOString() : null,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
});

export const createAdminUserDao = (db: Database) => ({
	/**
	 * Single conditional UPDATE: the first caller wins, concurrent callers
	 * become no-ops, so bootstrap cannot create two platform admins. On
	 * PostgreSQL, an advisory transaction lock closes the READ COMMITTED race.
	 */
	promoteFirstAdmin: async (id: string): Promise<void> => {
		const updateWith = (tx: Database) =>
			tx
				.update(userTable)
				.set({ role: "admin" })
				.where(
					and(
						eq(userTable.id, id),
						sql`not exists (
							select 1 from ${userTable} as other
							where (',' || replace(coalesce(other.role, ''), ' ', '') || ',') like '%,admin,%'
								and other.id <> ${id}
						)`,
					),
				);
		const txDb = db as unknown as {
			transaction?: <T>(
				fn: (
					tx: Database & { execute?: (query: unknown) => Promise<unknown> },
				) => Promise<T>,
			) => Promise<T>;
		};
		if (
			getSqlDialect() === "postgres" &&
			typeof txDb.transaction === "function"
		) {
			await txDb.transaction(async (tx) => {
				await tx.execute?.(sql`select pg_advisory_xact_lock(739182645)`);
				await updateWith(tx);
			});
			return;
		}
		await updateWith(db);
	},

	list: async ({
		page,
		pageSize,
		search,
	}: ListAdminUsersQueryDto): Promise<ListAdminUsersDto> => {
		const where = search
			? instrMatch(search, userTable.name, userTable.email)
			: undefined;
		const [rows, totals] = await runBatch(db, (tx) => [
			tx
				.select()
				.from(userTable)
				.where(where)
				.orderBy(desc(userTable.createdAt), desc(userTable.id))
				.limit(pageSize)
				.offset((page - 1) * pageSize),
			tx.select({ value: count() }).from(userTable).where(where),
		]);
		return {
			items: rows.map(toDto),
			total: totals[0]?.value ?? 0,
			page,
			pageSize,
		};
	},

	hasAdminUser: async (): Promise<boolean> => {
		const [row] = await db
			.select({ id: userTable.id })
			.from(userTable)
			.where(
				sql`(',' || replace(coalesce(${userTable.role}, ''), ' ', '') || ',') like '%,admin,%'`,
			)
			.limit(1);
		return row !== undefined;
	},

	findById: async (id: string): Promise<AdminUserDto | null> => {
		const [row] = await db
			.select()
			.from(userTable)
			.where(eq(userTable.id, id))
			.limit(1);
		return row ? toDto(row) : null;
	},

	updateRole: async (id: string, role: string): Promise<AdminUserDto> => {
		const [row] = await db
			.update(userTable)
			.set({ role })
			.where(eq(userTable.id, id))
			.returning();
		return toDto(row);
	},

	ban: async (
		id: string,
		data: { banReason: string | null; banExpires: Date | null },
	): Promise<AdminUserDto> => {
		const [rows] = await runBatch(db, (tx) => [
			tx
				.update(userTable)
				.set({
					banned: true,
					banReason: data.banReason,
					banExpires: data.banExpires,
				})
				.where(eq(userTable.id, id))
				.returning(),
			tx.delete(sessionTable).where(eq(sessionTable.userId, id)),
		]);
		return toDto(rows[0]);
	},

	unban: async (id: string): Promise<AdminUserDto> => {
		const [row] = await db
			.update(userTable)
			.set({ banned: false, banReason: null, banExpires: null })
			.where(eq(userTable.id, id))
			.returning();
		return toDto(row);
	},
});

export type AdminUserDao = ReturnType<typeof createAdminUserDao>;
