import { ApiError, ApiErrorCode } from "@workspace/shared";
import { and, asc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { sendOpsMessage } from "../../core/lib/ops-channels";
import { runBatch } from "../../db/run-batch";
import {
	opsAlerts as alerts,
	opsAlertDeliveries as deliveries,
	opsAlertRules as rules,
} from "../../db/schema";
import type { Database } from "../../db/types";
import type { AlertConfig } from "./config";
import type { Channel } from "./model";

type Alert = typeof alerts.$inferSelect;
type Delivery = typeof deliveries.$inferSelect;
type Notice = Exclude<Delivery["kind"], "test">;

const MAX_ATTEMPTS = 3;
const labels = {
	security: "Sensitive admin activity",
	posthog: "PostHog alert",
	delivery: "Webhook delivery issue",
	digest: "Daily report",
};

export function createDeliveries(
	db: Database,
	config: AlertConfig,
	appWebUrl: string,
	send = sendOpsMessage,
) {
	const message = (item: Alert, kind: Notice) => {
		const stats = item.digest;
		const summary = stats
			? `${stats.day} · ${stats.users} new users · ${stats.orgs} new organizations · ${stats.open} unresolved`
			: `${labels[item.rule]} · ${item.id.slice(0, 8)}`;
		const heading =
			kind === "recovery"
				? "Recovered"
				: kind === "escalation"
					? "Unclaimed for 30m"
					: item.severity;
		return `[${config.environment}] ${heading} · ${summary}\n${new URL("/admin/alerts", appWebUrl).href}`;
	};

	// Alert rows are the outbox. Even a failed enqueue can be rebuilt from the
	// immutable target list. Unique keys keep concurrent/replayed jobs harmless.
	const enqueue = async (item: Alert, kind: Notice, now: Date) => {
		let targets = item.targets ?? [];
		if (kind !== "initial") {
			const sent = await db
				.select({ channel: deliveries.channel, status: deliveries.status })
				.from(deliveries)
				.where(
					and(
						eq(deliveries.alertId, item.id),
						eq(deliveries.kind, "initial"),
						inArray(deliveries.status, ["sending", "accepted"]),
					),
				);
			// Let a concurrent initial delivery finish before deciding who
			// should receive follow-ups. Cron will revisit the incident.
			if (sent.some((row) => row.status === "sending")) return;
			targets = targets.filter((target) =>
				sent.some((record) => record.channel === target),
			);
		}
		await runBatch(db, (tx) => [
			...(targets.length
				? [
						tx
							.insert(deliveries)
							.values(
								targets.map((channel) => ({
									id: crypto.randomUUID(),
									alertId: item.id,
									channel,
									kind,
									createdAt: now,
									updatedAt: now,
									nextAttemptAt: now,
								})),
							)
							.onConflictDoNothing(),
					]
				: []),
			...(kind === "escalation"
				? []
				: [
						tx
							.update(alerts)
							.set({ notifiedAt: now })
							.where(and(eq(alerts.id, item.id), eq(alerts.state, item.state))),
					]),
		]);
	};

	async function process(batch: Delivery[], now: Date) {
		for (const row of batch) {
			if (!row.alertId) continue;
			const [item] = await db
				.select()
				.from(alerts)
				.where(eq(alerts.id, row.alertId))
				.limit(1);
			if (!item) continue;
			const [rule] = await db
				.select()
				.from(rules)
				.where(eq(rules.rule, item.rule))
				.limit(1);
			const obsolete =
				(item.rule !== "digest" &&
					(row.kind === "recovery") !== (item.state === "resolved")) ||
				(row.kind === "escalation" && item.state !== "open");
			const current = and(
				eq(deliveries.id, row.id),
				eq(deliveries.status, row.status),
				eq(deliveries.attempts, row.attempts),
				eq(deliveries.nextAttemptAt, row.nextAttemptAt),
			);
			if (
				!config.enabled ||
				!rule?.enabled ||
				!rule.targets.includes(row.channel) ||
				obsolete ||
				row.kind === "test"
			) {
				await db
					.update(deliveries)
					.set({ status: "canceled", updatedAt: now })
					.where(current);
				continue;
			}
			if (item.mutedUntil && item.mutedUntil > now) {
				await db
					.update(deliveries)
					.set({ nextAttemptAt: item.mutedUntil })
					.where(current);
				continue;
			}
			// One claim per attempt, with the attempt counter fencing late workers.
			const [claimed] = await db
				.update(deliveries)
				.set({
					status: "sending",
					attempts: sql`${deliveries.attempts}+1`,
					updatedAt: now,
				})
				.where(current)
				.returning();
			if (!claimed) continue;
			const credentials = await config.resolve(row.channel);
			const outcome = credentials
				? await send(row.channel, credentials, message(item, row.kind))
				: { status: "failed" as const };
			const status =
				outcome.status === "retry" && claimed.attempts >= MAX_ATTEMPTS
					? "failed"
					: outcome.status;
			const delay = Math.max(
				Math.min(outcome.retryAfter ?? 0, 86400),
				60 * 2 ** Math.min(claimed.attempts, MAX_ATTEMPTS),
			);
			await db
				.update(deliveries)
				.set({
					status,
					responseStatus: outcome.code ?? null,
					nextAttemptAt: new Date(now.getTime() + delay * 1000),
					updatedAt: now,
				})
				.where(
					and(
						eq(deliveries.id, row.id),
						eq(deliveries.status, "sending"),
						eq(deliveries.attempts, claimed.attempts),
					),
				);
		}
	}

	const flush = async (now: Date, alertId?: string) => {
		const batch = await db
			.select()
			.from(deliveries)
			.where(
				and(
					inArray(deliveries.status, ["pending", "retry"]),
					lte(deliveries.nextAttemptAt, now),
					alertId ? eq(deliveries.alertId, alertId) : undefined,
				),
			)
			.orderBy(asc(deliveries.nextAttemptAt))
			.limit(12);
		await process(batch, now);
	};
	return {
		enqueue,
		flush,
		expire: async (now: Date) => {
			// A crashed sender may already have delivered. Any retry needs a human.
			await db
				.update(deliveries)
				.set({ status: "unknown", updatedAt: now })
				.where(
					and(
						eq(deliveries.status, "sending"),
						lt(deliveries.updatedAt, new Date(now.getTime() - 60_000)),
					),
				);
		},
		retry: async (id: string) => {
			const [row] = await db
				.update(deliveries)
				.set({
					status: "pending",
					updatedAt: new Date(),
					nextAttemptAt: new Date(),
				})
				.where(
					and(
						eq(deliveries.id, id),
						inArray(deliveries.status, ["unknown", "failed"]),
						inArray(deliveries.kind, ["initial", "recovery", "escalation"]),
					),
				)
				.returning();
			if (!row?.alertId)
				throw new ApiError(ApiErrorCode.CONFLICT, "Delivery is not retryable");
			return row.alertId;
		},
		test: async (channel: Channel) => {
			const credentials = await config.resolve(channel);
			if (!credentials)
				throw new ApiError(
					ApiErrorCode.SERVICE_UNAVAILABLE,
					"Channel unavailable",
				);
			const now = Date.now();
			// Shared throttle across workers. Test messages are never retried.
			const id = `test-${channel}-${Math.floor(now / 60_000)}`;
			const [row] = await db
				.insert(deliveries)
				.values({ id, kind: "test", channel, attempts: 1, status: "sending" })
				.onConflictDoNothing()
				.returning();
			if (!row)
				throw new ApiError(
					ApiErrorCode.RATE_LIMITED,
					"Test already sent this minute",
				);
			const result = await send(
				channel,
				credentials,
				`[TEST · ${config.environment}] Operations channel check. No action required.`,
			);
			const status = result.status === "retry" ? "failed" : result.status;
			await db
				.update(deliveries)
				.set({
					status,
					responseStatus: result.code ?? null,
					updatedAt: new Date(),
				})
				.where(eq(deliveries.id, id));
			return { status, latencyMs: Date.now() - now };
		},
	};
}
