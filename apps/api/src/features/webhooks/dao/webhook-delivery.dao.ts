import { and, count, desc, eq, lt, ne } from "drizzle-orm";
import { runBatch } from "../../../db/run-batch";
import { webhookDeliveries } from "../../../db/schema";
import type { Database } from "../../../db/types";
import type {
	ListWebhookDeliveriesDto,
	WebhookDeliveryDto,
} from "../dto/webhook.dto";

type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

const toDeliveryDto = (row: WebhookDeliveryRow): WebhookDeliveryDto => ({
	...row,
	lastAttemptAt: row.lastAttemptAt ? row.lastAttemptAt.toISOString() : null,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
});

export type WebhookDeliveryInsert = {
	id: string;
	orgId: string;
	webhookId: string;
	event: string;
	payload: string;
	status: string;
};

export type WebhookDeliveryAttemptPatch = {
	attempts: number;
	status: string;
	responseStatus: number | null;
	lastError: string | null;
	lastAttemptAt: Date;
};

export const createWebhookDeliveryDao = (db: Database) => ({
	create: async (data: WebhookDeliveryInsert): Promise<WebhookDeliveryDto> => {
		const [row] = await db.insert(webhookDeliveries).values(data).returning();
		return toDeliveryDto(row);
	},

	findById: async (
		orgId: string,
		id: string,
	): Promise<WebhookDeliveryDto | null> => {
		const [row] = await db
			.select()
			.from(webhookDeliveries)
			.where(
				and(eq(webhookDeliveries.orgId, orgId), eq(webhookDeliveries.id, id)),
			)
			.limit(1);
		return row ? toDeliveryDto(row) : null;
	},

	findByIdUnscoped: async (id: string): Promise<WebhookDeliveryDto | null> => {
		const [row] = await db
			.select()
			.from(webhookDeliveries)
			.where(eq(webhookDeliveries.id, id))
			.limit(1);
		return row ? toDeliveryDto(row) : null;
	},

	/**
	 * Fails pending deliveries that stopped making progress. `updatedAt` moves
	 * on every claim/attempt, so a queue retry in flight is never swept up,
	 * while a crash between claim and POST is reclaimed after the timeout.
	 */
	failAbandoned: async (
		olderThan: Date,
		now: Date,
		lastError: string,
	): Promise<number> => {
		const rows = await db
			.update(webhookDeliveries)
			.set({
				status: "failed",
				lastError,
				lastAttemptAt: now,
			})
			.where(
				and(
					eq(webhookDeliveries.status, "pending"),
					lt(webhookDeliveries.updatedAt, olderThan),
				),
			)
			.returning({ id: webhookDeliveries.id });
		return rows.length;
	},

	/**
	 * Atomically claims one queue attempt before the HTTP call.
	 *
	 * Returns false when the delivery already succeeded or when this attempt
	 * number was already claimed (`attempts` is written first), i.e. the
	 * message is a duplicate caused by at-least-once queue delivery. The
	 * conditional UPDATE keeps the check-and-set in a single statement so two
	 * concurrent consumers cannot both POST.
	 */
	claimAttempt: async (id: string, attempt: number): Promise<boolean> => {
		const rows = await db
			.update(webhookDeliveries)
			.set({
				attempts: attempt,
				status: "pending",
				updatedAt: new Date(),
			})
			.where(
				and(
					eq(webhookDeliveries.id, id),
					lt(webhookDeliveries.attempts, attempt),
					ne(webhookDeliveries.status, "success"),
				),
			)
			.returning({ id: webhookDeliveries.id });
		return rows.length > 0;
	},

	recordAttempt: async (
		id: string,
		patch: WebhookDeliveryAttemptPatch,
	): Promise<void> => {
		await db
			.update(webhookDeliveries)
			.set(patch)
			.where(
				and(
					eq(webhookDeliveries.id, id),
					eq(webhookDeliveries.attempts, patch.attempts),
				),
			);
	},

	resetForRedelivery: async (orgId: string, id: string): Promise<boolean> => {
		const rows = await db
			.update(webhookDeliveries)
			.set({ status: "pending", attempts: 0, lastError: null })
			.where(
				and(eq(webhookDeliveries.orgId, orgId), eq(webhookDeliveries.id, id)),
			)
			.returning({ id: webhookDeliveries.id });
		return rows.length > 0;
	},

	listByWebhook: async (
		orgId: string,
		webhookId: string,
		page: number,
		pageSize: number,
	): Promise<ListWebhookDeliveriesDto> => {
		const where = and(
			eq(webhookDeliveries.orgId, orgId),
			eq(webhookDeliveries.webhookId, webhookId),
		);
		const [rows, totals] = await runBatch(db, (tx) => [
			tx
				.select()
				.from(webhookDeliveries)
				.where(where)
				.orderBy(desc(webhookDeliveries.createdAt))
				.limit(pageSize)
				.offset((page - 1) * pageSize),
			tx.select({ value: count() }).from(webhookDeliveries).where(where),
		]);
		return {
			items: rows.map(toDeliveryDto),
			total: totals[0]?.value ?? 0,
			page,
			pageSize,
		};
	},

	listByOrg: async (
		orgId: string,
		page: number,
		pageSize: number,
	): Promise<ListWebhookDeliveriesDto> => {
		const where = eq(webhookDeliveries.orgId, orgId);
		const [rows, totals] = await runBatch(db, (tx) => [
			tx
				.select()
				.from(webhookDeliveries)
				.where(where)
				.orderBy(desc(webhookDeliveries.createdAt))
				.limit(pageSize)
				.offset((page - 1) * pageSize),
			tx.select({ value: count() }).from(webhookDeliveries).where(where),
		]);
		return {
			items: rows.map(toDeliveryDto),
			total: totals[0]?.value ?? 0,
			page,
			pageSize,
		};
	},
});

export type WebhookDeliveryDao = ReturnType<typeof createWebhookDeliveryDao>;
