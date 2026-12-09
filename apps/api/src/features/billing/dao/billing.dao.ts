import { isPlanName } from "@workspace/shared";
import { desc, eq } from "drizzle-orm";
import type { AuditEventInsert } from "../../../core/dao/audit.dao";
import { isUniqueConstraintViolation } from "../../../core/lib/db-errors";
import { runBatch } from "../../../db/run-batch";
import {
	auditEvents,
	stripeWebhookEvents,
	subscriptions,
} from "../../../db/schema";
import type { Database } from "../../../db/types";
import type {
	SubscriptionDto,
	SubscriptionPatch,
} from "../dto/subscription.dto";

type SubscriptionRow = typeof subscriptions.$inferSelect;

const toDto = (row: SubscriptionRow): SubscriptionDto => ({
	orgId: row.orgId,
	plan: isPlanName(row.plan) ? row.plan : "free",
	status: row.status,
	stripeCustomerId: row.stripeCustomerId,
	stripeSubscriptionId: row.stripeSubscriptionId,
	seats: row.seats,
	currentPeriodEnd: row.currentPeriodEnd
		? row.currentPeriodEnd.toISOString()
		: null,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
});

const freeDefault = (orgId: string): SubscriptionDto => ({
	orgId,
	plan: "free",
	status: "active",
	stripeCustomerId: null,
	stripeSubscriptionId: null,
	seats: 0,
	currentPeriodEnd: null,
	createdAt: new Date(0).toISOString(),
	updatedAt: new Date(0).toISOString(),
});

const upsertSubscription = (
	db: Database,
	orgId: string,
	patch: SubscriptionPatch,
) => {
	const values = Object.fromEntries(
		Object.entries(patch).filter(([, value]) => value !== undefined),
	);
	return db
		.insert(subscriptions)
		.values({ orgId, ...values })
		.onConflictDoUpdate({
			target: subscriptions.orgId,
			set: { ...values, updatedAt: new Date() },
		});
};

export const createBillingDao = (db: Database) => ({
	/**
	 * Inserts or updates the subscription row in a single statement — the
	 * write paths never need a separate ensure round trip, and mock/stripe
	 * syncs stay idempotent when the row does not exist yet.
	 */
	upsert: async (
		orgId: string,
		patch: SubscriptionPatch,
	): Promise<SubscriptionDto> => {
		const [row] = await upsertSubscription(db, orgId, patch).returning();
		return toDto(row);
	},

	findByOrg: async (orgId: string): Promise<SubscriptionDto> => {
		const [row] = await db
			.select()
			.from(subscriptions)
			.where(eq(subscriptions.orgId, orgId))
			.limit(1);
		return row ? toDto(row) : freeDefault(orgId);
	},

	findByStripeCustomer: async (
		customerId: string,
	): Promise<SubscriptionDto | null> => {
		const [row] = await db
			.select()
			.from(subscriptions)
			.where(eq(subscriptions.stripeCustomerId, customerId))
			.limit(1);
		return row ? toDto(row) : null;
	},

	findStripeEvent: async (id: string) => {
		const [row] = await db
			.select({ orgId: stripeWebhookEvents.orgId })
			.from(stripeWebhookEvents)
			.where(eq(stripeWebhookEvents.eventId, id))
			.limit(1);
		return row;
	},

	findStripeEventOrg: async (subscriptionId: string) => {
		const [row] = await db
			.select({ orgId: stripeWebhookEvents.orgId })
			.from(stripeWebhookEvents)
			.where(eq(stripeWebhookEvents.subscriptionId, subscriptionId))
			.limit(1);
		return row?.orgId;
	},

	stripeRevision: async (orgId: string) => {
		const [row] = await db
			.select({ revision: stripeWebhookEvents.revision })
			.from(stripeWebhookEvents)
			.where(eq(stripeWebhookEvents.orgId, orgId))
			.orderBy(desc(stripeWebhookEvents.revision))
			.limit(1);
		return row?.revision ?? 0;
	},

	// The unique (org, revision) guards the Stripe snapshot against any other
	// reconciliation that committed while our HTTP request was in flight.
	applyStripeEvent: async (
		event: typeof stripeWebhookEvents.$inferInsert,
		patch?: SubscriptionPatch,
		audit?: AuditEventInsert,
	) => {
		try {
			await runBatch(db, (tx) => [
				tx.insert(stripeWebhookEvents).values(event),
				...(patch ? [upsertSubscription(tx, event.orgId, patch)] : []),
				...(audit ? [tx.insert(auditEvents).values(audit)] : []),
			]);
		} catch (error) {
			if (!isUniqueConstraintViolation(error)) throw error;
			return false;
		}
		return true;
	},
});

export type BillingDao = ReturnType<typeof createBillingDao>;
