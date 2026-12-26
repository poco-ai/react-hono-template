import { and, count, desc, eq, gte, lte, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { auditEvents } from "../../db/schema";
import type { Database } from "../../db/types";
import { sqlCast, sqlNow } from "../lib/sql-dialect";

export type AuditEventInsert = {
	id: string;
	orgId: string | null;
	actorType: string;
	actorId: string | null;
	action: string;
	targetType: string | null;
	targetId: string | null;
	result: string;
	requestId: string | null;
	ipAddress: string | null;
	userAgent: string | null;
	before: Record<string, unknown> | null;
	after: Record<string, unknown> | null;
};

export type AuditEventRow = AuditEventInsert & {
	createdAt: Date;
};

export type AuditListFilter = {
	orgId?: string;
	summaryOnly?: boolean;
	action?: string;
	actorId?: string;
	targetId?: string;
	requestId?: string;
	result?: string;
	from?: Date;
	to?: Date;
	page: number;
	pageSize: number;
};

const toRow = (row: typeof auditEvents.$inferSelect): AuditEventRow => ({
	id: row.id,
	orgId: row.orgId,
	actorType: row.actorType,
	actorId: row.actorId,
	action: row.action,
	targetType: row.targetType,
	targetId: row.targetId,
	result: row.result,
	requestId: row.requestId,
	ipAddress: row.ipAddress,
	userAgent: row.userAgent,
	before: row.before,
	after: row.after,
	createdAt: row.createdAt,
});

/**
 * Conditional audit insert for a batch whose previous statement is the write
 * being audited. `changes()` is the previous statement's row count, so a
 * delete that removes nothing does not leave an audit row behind.
 */
export const auditInsertWhenStatement = (
	db: Database,
	row: AuditEventInsert,
	condition: SQL,
): BatchItem<"sqlite"> =>
	db.insert(auditEvents).select(
		db
			.select({
				id: sqlCast(row.id, "text").as("id"),
				orgId: sqlCast(row.orgId, "text").as("org_id"),
				actorType: sqlCast(row.actorType, "text").as("actor_type"),
				actorId: sqlCast(row.actorId, "text").as("actor_id"),
				action: sqlCast(row.action, "text").as("action"),
				targetType: sqlCast(row.targetType, "text").as("target_type"),
				targetId: sqlCast(row.targetId, "text").as("target_id"),
				result: sqlCast(row.result, "text").as("result"),
				requestId: sqlCast(row.requestId, "text").as("request_id"),
				ipAddress: sqlCast(row.ipAddress, "text").as("ip_address"),
				userAgent: sqlCast(row.userAgent, "text").as("user_agent"),
				before: sqlCast(
					row.before ? JSON.stringify(row.before) : null,
					"text",
				).as("before"),
				after: sqlCast(row.after ? JSON.stringify(row.after) : null, "text").as(
					"after",
				),
				createdAt: sqlNow().as("created_at"),
			})
			.from(sql`(select 1) as _`)
			.where(condition),
	);

const filtersFor = (filter: AuditListFilter): SQL | undefined => {
	const parts: SQL[] = [];
	if (filter.orgId) parts.push(eq(auditEvents.orgId, filter.orgId));
	if (filter.action) parts.push(eq(auditEvents.action, filter.action));
	if (filter.actorId) parts.push(eq(auditEvents.actorId, filter.actorId));
	if (filter.targetId) parts.push(eq(auditEvents.targetId, filter.targetId));
	if (filter.requestId) parts.push(eq(auditEvents.requestId, filter.requestId));
	if (filter.result) parts.push(eq(auditEvents.result, filter.result));
	if (filter.from) parts.push(gte(auditEvents.createdAt, filter.from));
	if (filter.to) parts.push(lte(auditEvents.createdAt, filter.to));
	return parts.length > 0 ? and(...parts) : undefined;
};

export const createAuditDao = (db: Database) => ({
	insert: async (row: AuditEventInsert): Promise<void> => {
		await db.insert(auditEvents).values(row);
	},

	insertStatement: (row: AuditEventInsert): BatchItem<"sqlite"> =>
		db.insert(auditEvents).values(row),

	list: async (
		filter: AuditListFilter,
	): Promise<{ items: AuditEventRow[]; total: number }> => {
		const where = filtersFor(filter);
		// Exclude sensitive payloads at the database boundary for cross-tenant reads.
		const select = filter.summaryOnly
			? db.select({
					id: auditEvents.id,
					orgId: auditEvents.orgId,
					actorType: auditEvents.actorType,
					actorId: auditEvents.actorId,
					action: auditEvents.action,
					targetType: auditEvents.targetType,
					targetId: auditEvents.targetId,
					result: auditEvents.result,
					requestId: auditEvents.requestId,
					createdAt: auditEvents.createdAt,
					before: sql<null>`null`,
					after: sql<null>`null`,
					ipAddress: sql<null>`null`,
					userAgent: sql<null>`null`,
				})
			: db.select();
		const [rows, totals] = await Promise.all([
			select
				.from(auditEvents)
				.where(where)
				.orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
				.limit(filter.pageSize)
				.offset((filter.page - 1) * filter.pageSize),
			db.select({ value: count() }).from(auditEvents).where(where),
		]);
		return {
			items: rows.map(toRow),
			total: totals[0]?.value ?? 0,
		};
	},
});

export type AuditDao = ReturnType<typeof createAuditDao>;
