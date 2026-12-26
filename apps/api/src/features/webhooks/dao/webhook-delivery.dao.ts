import {
	and,
	count,
	desc,
	eq,
	gte,
	inArray,
	isNull,
	lt,
	ne,
	or,
} from "drizzle-orm";
import { ABANDONED_DELIVERY_AGE_MS } from "../../../core/lib/ports/webhooks";
import { runBatch } from "../../../db/run-batch";
import { webhookDeliveries } from "../../../db/schema";
import type { Database } from "../../../db/types";
import type {
	ListWebhookDeliveriesDto,
	WebhookDeliveryDto,
} from "../dto/webhook.dto";

type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

const toDeliveryDto = (row: WebhookDeliveryRow): WebhookDeliveryDto => {
	const { attemptToken: _attemptToken, ...rest } = row;
	return {
		...rest,
		lastAttemptAt: row.lastAttemptAt ? row.lastAttemptAt.toISOString() : null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
};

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
	attemptToken?: string | null;
	status: string;
	responseStatus: number | null;
	lastError: string | null;
	lastAttemptAt: Date;
};

export const createWebhookDeliveryDao = (db: Database) => ({
	/** Aggregated health signal only. Never expose customer payloads or destinations. */
	countStalled: async (since: Date, pendingBefore: Date) => {
		const [row] = await db
			.select({ value: count() })
			.from(webhookDeliveries)
			.where(
				or(
					and(
						eq(webhookDeliveries.status, "failed"),
						gte(webhookDeliveries.updatedAt, since),
					),
					and(
						eq(webhookDeliveries.status, "pending"),
						lt(webhookDeliveries.updatedAt, pendingBefore),
					),
				),
			);
		return row?.value ?? 0;
	},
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
	 * message is a duplicate caused by at-least-once queue delivery. Writing
	 * `attemptToken` fences off stale workers across manual redeliveries.
	 */
	claimAttempt: async (
		id: string,
		attempt: number,
		attemptToken?: string,
	): Promise<boolean> => {
		const rows = await db
			.update(webhookDeliveries)
			.set({
				attempts: attempt,
				attemptToken: attemptToken ?? crypto.randomUUID(),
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
	): Promise<boolean> => {
		const { attemptToken, ...fields } = patch;
		const rows = await db
			.update(webhookDeliveries)
			.set(fields)
			.where(
				and(
					eq(webhookDeliveries.id, id),
					eq(webhookDeliveries.attempts, patch.attempts),
					attemptToken !== undefined
						? attemptToken === null
							? isNull(webhookDeliveries.attemptToken)
							: eq(webhookDeliveries.attemptToken, attemptToken)
						: undefined,
				),
			)
			.returning({ id: webhookDeliveries.id });
		return rows.length > 0;
	},

	/**
	 * Resets a delivery for manual redelivery and clears `attemptToken` so any
	 * stale worker cannot overwrite the new run. Refuses while an attempt is
	 * actively in flight (within the abandoned-delivery window).
	 */
	resetForRedelivery: async (
		orgId: string,
		id: string,
		now: Date = new Date(),
	): Promise<boolean> => {
		const staleBefore = new Date(now.getTime() - ABANDONED_DELIVERY_AGE_MS);
		const rows = await db
			.update(webhookDeliveries)
			.set({
				status: "pending",
				attempts: 0,
				attemptToken: null,
				lastError: null,
				updatedAt: now,
			})
			.where(
				and(
					eq(webhookDeliveries.orgId, orgId),
					eq(webhookDeliveries.id, id),
					or(
						ne(webhookDeliveries.status, "pending"),
						eq(webhookDeliveries.attempts, 0),
						lt(webhookDeliveries.updatedAt, staleBefore),
					),
				),
			)
			.returning({ id: webhookDeliveries.id });
		return rows.length > 0;
	},

	/** Bounded retention delete for old webhook delivery logs. */
	deleteOlderThan: async (before: Date, limit: number): Promise<number> => {
		const rows = await db
			.delete(webhookDeliveries)
			.where(
				inArray(
					webhookDeliveries.id,
					db
						.select({ id: webhookDeliveries.id })
						.from(webhookDeliveries)
						.where(lt(webhookDeliveries.createdAt, before))
						.limit(limit),
				),
			)
			.returning({ id: webhookDeliveries.id });
		return rows.length;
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
				.orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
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
				.orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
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
