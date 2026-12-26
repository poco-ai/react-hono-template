import type { SchemaKit } from "../../db/kit";
import {
	alertStates,
	type Channel,
	channels,
	type Digest,
	deliveryStates,
	messageKinds,
	rules,
} from "./model";

export const defineOpsAlertsTables = (kit: SchemaKit) => {
	const { sqliteTable, text, integer, index, uniqueIndex, timestampDefault } =
		kit;
	const time = (name: string) => integer(name, { mode: "timestamp_ms" });

	const opsAlertRules = sqliteTable("ops_alert_rules", {
		rule: text("rule", { enum: rules }).primaryKey(),
		enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
		targets: text("targets", { mode: "json" }).$type<Channel[]>().notNull(),
		checkedAt: time("checked_at"),
		updatedAt: time("updated_at").default(timestampDefault).notNull(),
	});

	const opsAlerts = sqliteTable(
		"ops_alerts",
		{
			id: text("id").primaryKey(),
			rule: text("rule", { enum: rules }).notNull(),
			// Set to null on closure for recurring signals. Single occurrence audit
			// events and daily reports retain their key to deduplicate cron replays.
			dedupeKey: text("dedupe_key"),
			severity: text("severity", { enum: ["P1", "P2", "info"] }).notNull(),
			state: text("state", { enum: alertStates }).notNull().default("open"),
			targets: text("targets", { mode: "json" }).$type<Channel[]>(),
			notifiedAt: time("notified_at"),
			subject: text("subject"),
			digest: text("digest", { mode: "json" }).$type<Digest>(),
			occurrences: integer("occurrences").notNull().default(1),
			ownerId: text("owner_id").references(kit.ref("user", "id"), {
				onDelete: "set null",
			}),
			mutedUntil: time("muted_until"),
			resolvedAt: time("resolved_at"),
			createdAt: time("created_at").default(timestampDefault).notNull(),
			lastSeenAt: time("last_seen_at").default(timestampDefault).notNull(),
		},
		(t) => [
			uniqueIndex("ops_alerts_dedupe_idx").on(t.dedupeKey),
			index("ops_alerts_state_created_idx").on(t.state, t.createdAt),
			index("ops_alerts_last_seen_idx").on(t.lastSeenAt),
		],
	);

	const opsAlertDeliveries = sqliteTable(
		"ops_alert_deliveries",
		{
			id: text("id").primaryKey(),
			alertId: text("alert_id").references(() => opsAlerts.id, {
				onDelete: "cascade",
			}),
			channel: text("channel", { enum: channels }).notNull(),
			kind: text("kind", { enum: messageKinds }).notNull(),
			status: text("status", { enum: deliveryStates })
				.notNull()
				.default("pending"),
			attempts: integer("attempts").notNull().default(0),
			responseStatus: integer("response_status"),
			nextAttemptAt: time("next_attempt_at")
				.default(timestampDefault)
				.notNull(),
			createdAt: time("created_at").default(timestampDefault).notNull(),
			updatedAt: time("updated_at").default(timestampDefault).notNull(),
		},
		(t) => [
			uniqueIndex("ops_alert_delivery_target_idx").on(
				t.alertId,
				t.channel,
				t.kind,
			),
			index("ops_alert_delivery_next_idx").on(t.status, t.nextAttemptAt),
			index("ops_alert_delivery_updated_idx").on(t.updatedAt),
		],
	);

	return { opsAlerts, opsAlertRules, opsAlertDeliveries };
};
