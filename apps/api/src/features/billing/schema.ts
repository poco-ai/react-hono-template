import { sql } from "drizzle-orm";
import type { SchemaKit } from "../../db/kit";

/** Quota policy, balances, ledger and reservations. */
export const defineBillingTables = (kit: SchemaKit) => {
	const {
		sqliteTable,
		text,
		integer,
		bigint,
		index,
		uniqueIndex,
		primaryKey,
		timestampDefault,
	} = kit;

	/**
	 * Sparse org override of a meter's price card. Missing rows use the plan
	 * catalog in `@workspace/shared`.
	 */
	const quotaPolicies = sqliteTable(
		"quota_policies",
		{
			orgId: text("org_id")
				.notNull()
				.references(kit.ref("organization", "id"), { onDelete: "cascade" }),
			meter: text("meter").notNull(),
			mode: text("mode").notNull(),
			included: bigint("included").notNull(),
			creditRate: bigint("credit_rate").notNull(),
			updatedBy: text("updated_by").references(kit.ref("user", "id"), {
				onDelete: "set null",
			}),
			updatedAt: integer("updated_at", { mode: "timestamp_ms" })
				.default(timestampDefault)
				.$onUpdate(() => /* @__PURE__ */ new Date())
				.notNull(),
		},
		(table) => [
			primaryKey({ columns: [table.orgId, table.meter] }),
			index("quotaPolicies_orgId_idx").on(table.orgId),
		],
	);

	/** Included-balance counter for one meter and period. */
	const usageBalances = sqliteTable(
		"usage_balances",
		{
			orgId: text("org_id")
				.notNull()
				.references(kit.ref("organization", "id"), { onDelete: "cascade" }),
			meter: text("meter").notNull(),
			periodKey: text("period_key").notNull(),
			granted: bigint("granted").notNull().default(0),
			consumed: bigint("consumed").notNull().default(0),
			reserved: bigint("reserved").notNull().default(0),
		},
		(table) => [
			primaryKey({
				columns: [table.orgId, table.meter, table.periodKey],
			}),
		],
	);

	/** Shared credit pool. Grants do not reset with the calendar month. */
	const creditBalances = sqliteTable("credit_balances", {
		orgId: text("org_id")
			.primaryKey()
			.references(kit.ref("organization", "id"), { onDelete: "cascade" }),
		balance: bigint("balance").notNull().default(0),
		reserved: bigint("reserved").notNull().default(0),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(timestampDefault)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	});

	const usageLedger = sqliteTable(
		"usage_ledger",
		{
			id: text("id").primaryKey(),
			orgId: text("org_id")
				.notNull()
				.references(kit.ref("organization", "id"), { onDelete: "cascade" }),
			meter: text("meter").notNull(),
			quantity: bigint("quantity").notNull(),
			creditsDelta: bigint("credits_delta").notNull().default(0),
			actorType: text("actor_type"),
			actorId: text("actor_id"),
			sourceType: text("source_type").notNull(),
			sourceId: text("source_id"),
			dimensions: text("dimensions", { mode: "json" }).$type<
				Record<string, unknown>
			>(),
			idempotencyKey: text("idempotency_key").notNull(),
			periodKey: text("period_key"),
			createdAt: integer("created_at", { mode: "timestamp_ms" })
				.default(timestampDefault)
				.notNull(),
		},
		(table) => [
			uniqueIndex("usageLedger_orgId_idempotencyKey_uq").on(
				table.orgId,
				table.idempotencyKey,
			),
			index("usageLedger_orgId_createdAt_idx").on(
				table.orgId,
				sql`${table.createdAt} desc`,
			),
		],
	);

	const quotaReservations = sqliteTable(
		"quota_reservations",
		{
			id: text("id").primaryKey(),
			orgId: text("org_id")
				.notNull()
				.references(kit.ref("organization", "id"), { onDelete: "cascade" }),
			meter: text("meter").notNull(),
			periodKey: text("period_key").notNull(),
			estimated: bigint("estimated").notNull(),
			settled: bigint("settled"),
			meterHeld: bigint("meter_held").notNull().default(0),
			creditsHeld: bigint("credits_held").notNull().default(0),
			status: text("status").notNull().default("held"),
			idempotencyKey: text("idempotency_key").notNull(),
			/** Set when a settle/release batch wins, so the rest of that batch can match it. */
			settleToken: text("settle_token"),
			actorId: text("actor_id"),
			dimensions: text("dimensions", { mode: "json" }).$type<
				Record<string, unknown>
			>(),
			createdAt: integer("created_at", { mode: "timestamp_ms" })
				.default(timestampDefault)
				.notNull(),
			updatedAt: integer("updated_at", { mode: "timestamp_ms" })
				.default(timestampDefault)
				.$onUpdate(() => /* @__PURE__ */ new Date())
				.notNull(),
		},
		(table) => [
			uniqueIndex("quotaReservations_orgId_idempotencyKey_uq").on(
				table.orgId,
				table.idempotencyKey,
			),
			index("quotaReservations_orgId_status_idx").on(table.orgId, table.status),
			index("quotaReservations_status_updatedAt_idx").on(
				table.status,
				table.updatedAt,
			),
		],
	);

	const stripeWebhookEvents = sqliteTable(
		"stripe_webhook_events",
		{
			eventId: text("event_id").primaryKey(),
			orgId: text("org_id")
				.notNull()
				.references(kit.ref("organization", "id"), { onDelete: "cascade" }),
			subscriptionId: text("subscription_id").notNull(),
			revision: integer("revision").notNull(),
			createdAt: integer("created_at", { mode: "timestamp_ms" }),
		},
		(table) => [
			uniqueIndex("stripeWebhookEvents_org_revision_uq").on(
				table.orgId,
				table.revision,
			),
			index("stripeWebhookEvents_subscription_idx").on(table.subscriptionId),
			index("stripeWebhookEvents_createdAt_idx").on(table.createdAt),
		],
	);

	return {
		stripeWebhookEvents,
		quotaPolicies,
		usageBalances,
		creditBalances,
		usageLedger,
		quotaReservations,
	};
};
