import { ApiError, ApiErrorCode } from "@workspace/shared";
import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	inArray,
	isNull,
	lt,
	lte,
	ne,
	notExists,
	or,
	sql,
} from "drizzle-orm";
import type { BackgroundFn } from "../../core/lib/background";
import { timingSafeEqualString } from "../../core/lib/crypto";
import type { sendOpsMessage } from "../../core/lib/ops-channels";
import type { AuditService } from "../../core/services/audit.service";
import {
	opsAlerts as alerts,
	opsAlertDeliveries as deliveries,
	opsAlertRules as policies,
} from "../../db/schema";
import type { Database } from "../../db/types";
import {
	type CountStalled,
	checkpoint,
	checkSources,
	ruleDefaults,
	type Signal,
	securityPrefix,
} from "./checks";
import type { AlertConfig } from "./config";
import { createDeliveries } from "./deliveries";
import {
	type AlertAction,
	type Channel,
	channels,
	type Rule,
	rules,
} from "./model";
import { parseSignal } from "./posthog";

type Options = {
	db: Database;
	audit: Pick<AuditService, "record">;
	config: AlertConfig;
	appWebUrl: string;
	send?: typeof sendOpsMessage;
	countStalled?: CountStalled;
};

export const createOpsAlertsService = ({
	db,
	audit,
	config,
	appWebUrl,
	send,
	countStalled,
}: Options) => {
	const outbox = createDeliveries(db, config, appWebUrl, send);
	const available = (rule: Rule) => rule !== "delivery" || !!countStalled;
	const readRules = async (now: Date) => {
		const saved = await db.select().from(policies);
		return rules
			.filter(available)
			.map(
				(rule) => saved.find((x) => x.rule === rule) ?? ruleDefaults(rule, now),
			);
	};

	const emit = async (event: Signal, targets: Channel[], now: Date) => {
		const { rule, key, subject, digest } = event;
		const recurring = rule === "posthog" || rule === "delivery";
		const id = crypto.randomUUID();
		const recipients = config.enabled ? targets : [];
		const insert = db.insert(alerts).values({
			id,
			rule,
			subject,
			digest,
			targets: recipients,
			notifiedAt: recipients.length ? null : now,
			severity: rule === "digest" ? "info" : rule === "posthog" ? "P2" : "P1",
			dedupeKey:
				rule === "security"
					? securityPrefix(config.environment) + key
					: JSON.stringify([config.environment, rule, key]),
			...(digest ? { state: "resolved", resolvedAt: now } : {}),
			createdAt: now,
			lastSeenAt: now,
		});
		const [row] = await (recurring
			? insert.onConflictDoUpdate({
					target: alerts.dedupeKey,
					set: {
						occurrences: sql`${alerts.occurrences}+1`,
						lastSeenAt: now,
						subject,
					},
				})
			: insert.onConflictDoNothing()
		).returning();
		if (row?.id === id && recipients.length)
			await outbox.enqueue(row, "initial", now);
	};

	const auditChange = (
		actorId: string,
		action: AlertAction | "rule" | "test" | "retry",
		targetId: string,
		after?: Record<string, unknown>,
	) =>
		audit.record({
			actorType: "user",
			actorId,
			action: `ops.alert.${action}`,
			orgId: null,
			targetType: "ops_alert",
			targetId,
			after,
		});

	return {
		overview: async (
			actorId: string,
			filter: "all" | "active" | "mine" | "resolved",
			page: number,
		) => {
			const where =
				filter === "resolved"
					? eq(alerts.state, "resolved")
					: filter === "mine"
						? and(eq(alerts.ownerId, actorId), ne(alerts.state, "resolved"))
						: filter === "active"
							? ne(alerts.state, "resolved")
							: undefined;
			const [items, counts, recent, routing, targets] = await Promise.all([
				db
					.select()
					.from(alerts)
					.where(where)
					.orderBy(desc(alerts.lastSeenAt), desc(alerts.id))
					.limit(21)
					.offset((page - 1) * 20),
				db
					.select({ state: alerts.state, n: count() })
					.from(alerts)
					.groupBy(alerts.state),
				db
					.select()
					.from(deliveries)
					.orderBy(desc(deliveries.updatedAt))
					.limit(50),
				readRules(new Date()),
				Promise.all(
					channels.map(async (channel) => ({
						channel,
						ready: !!(await config.resolve(channel)),
					})),
				),
			]);
			return {
				items: items
					.slice(0, 20)
					.map(({ dedupeKey: _key, notifiedAt: _at, ownerId, ...item }) => ({
						...item,
						mine: ownerId === actorId,
						assigned: !!ownerId,
					})),
				hasMore: items.length > 20,
				counts,
				deliveries: recent,
				rules: routing,
				targets,
				environment: config.environment,
				timeZone: config.timeZone,
				enabled: config.enabled,
				posthog: !!config.posthog,
			};
		},

		changeRule: async (
			actorId: string,
			input: { rule: Rule; enabled: boolean; targets: Channel[] },
		) => {
			const { rule, targets } = input;
			if (!available(rule))
				throw new ApiError(ApiErrorCode.NOT_FOUND, "Rule unavailable");
			const [existing] = await db
				.select()
				.from(policies)
				.where(eq(policies.rule, rule))
				.limit(1);
			const added = targets.filter(
				(channel) => !existing?.targets.includes(channel),
			);
			if ((await Promise.all(added.map(config.resolve))).some((c) => !c))
				throw new ApiError(ApiErrorCode.CONFLICT, "Channel unavailable");
			const values = { ...input, updatedAt: new Date() };
			await db
				.insert(policies)
				.values(values)
				.onConflictDoUpdate({ target: policies.rule, set: values });
			await auditChange(actorId, "rule", rule, input);
		},

		change: async (
			actorId: string,
			id: string,
			action: AlertAction,
			background: BackgroundFn,
		) => {
			const now = new Date();
			const [item] = await db
				.select()
				.from(alerts)
				.where(eq(alerts.id, id))
				.limit(1);
			if (!item) throw new ApiError(ApiErrorCode.NOT_FOUND, "Alert missing");
			const isOwner = item.ownerId === actorId;
			const allowed = {
				claim:
					item.state === "open" || (!item.ownerId && item.state !== "resolved"),
				silence: item.state !== "resolved" && (isOwner || !item.ownerId),
				verify: item.state === "claimed" && isOwner,
				resolve: item.state === "verifying" && isOwner,
			};
			if (!allowed[action])
				throw new ApiError(ApiErrorCode.CONFLICT, "Alert state changed");
			const patches = {
				claim: { state: "claimed", ownerId: actorId },
				silence: {
					mutedUntil:
						item.mutedUntil && item.mutedUntil > now
							? null
							: new Date(now.getTime() + 3600_000),
				},
				verify: { state: "verifying" },
				resolve: {
					state: "resolved",
					resolvedAt: now,
					notifiedAt: null,
					mutedUntil: null,
					dedupeKey: item.rule === "security" ? item.dedupeKey : null,
				},
			} as const;
			const [saved] = await db
				.update(alerts)
				.set(patches[action])
				.where(
					and(
						eq(alerts.id, id),
						eq(alerts.state, item.state),
						eq(alerts.occurrences, item.occurrences),
						item.mutedUntil
							? eq(alerts.mutedUntil, item.mutedUntil)
							: isNull(alerts.mutedUntil),
						item.ownerId
							? eq(alerts.ownerId, item.ownerId)
							: isNull(alerts.ownerId),
					),
				)
				.returning();
			if (!saved)
				throw new ApiError(ApiErrorCode.CONFLICT, "Alert state changed");
			await auditChange(actorId, action, id, {
				state: saved.state,
				mutedUntil: saved.mutedUntil?.toISOString() ?? null,
			});
			if (action === "resolve") {
				await outbox.enqueue(saved, "recovery", now);
				background(() => outbox.flush(now, id));
			}
			if (action === "silence" && !saved.mutedUntil && item.mutedUntil) {
				await db
					.update(deliveries)
					.set({ nextAttemptAt: now })
					.where(
						and(
							eq(deliveries.alertId, id),
							inArray(deliveries.status, ["pending", "retry"]),
							eq(deliveries.nextAttemptAt, item.mutedUntil),
						),
					);
				background(() => outbox.flush(now, id));
			}
		},

		test: async (actorId: string, channel: Channel) => {
			await auditChange(actorId, "test", channel);
			const result = await outbox.test(channel);
			await auditChange(actorId, "test", channel, result);
			return result;
		},
		retry: async (actorId: string, id: string, background: BackgroundFn) => {
			const alertId = await outbox.retry(id);
			await auditChange(actorId, "retry", id);
			background(() => outbox.flush(new Date(), alertId));
		},

		authorize: async (bearer: string) =>
			!!config.posthog &&
			(await timingSafeEqualString(bearer, `Bearer ${config.posthog.token}`)),
		ingest: async (body: unknown, background: BackgroundFn) => {
			const signals =
				config.posthog && (await parseSignal(body, config.posthog.ids));
			if (!signals)
				throw new ApiError(ApiErrorCode.VALIDATION, "Invalid alert envelope");
			const now = new Date();
			const rule = (await readRules(now)).find((r) => r.rule === "posthog");
			if (!rule?.enabled) return;
			for (const signal of signals) {
				if (signal.event === "updated") continue;
				await emit(
					{
						rule: "posthog",
						key: signal.key,
						subject: `${signal.event} · ${signal.configId}`,
					},
					rule.targets,
					now,
				);
			}
			if (rule.targets.length) background(() => outbox.flush(now));
		},

		run: async (now: Date) => {
			const active = await readRules(now);
			const events = await checkSources(db, now, active, config, countStalled);
			for (const event of events)
				await emit(
					event,
					active.find((r) => r.rule === event.rule)?.targets ?? [],
					now,
				);
			for (const rule of active)
				if (rule.enabled && rule.rule !== "posthog") await checkpoint(db, rule);
			const pending = await db
				.select()
				.from(alerts)
				.where(isNull(alerts.notifiedAt))
				.limit(25);
			for (const item of pending)
				await outbox.enqueue(
					item,
					item.state === "resolved" && !item.digest ? "recovery" : "initial",
					now,
				);
			const sent = (kind: "initial" | "escalation") =>
				db
					.select({ id: deliveries.id })
					.from(deliveries)
					.where(
						and(
							eq(deliveries.alertId, alerts.id),
							eq(deliveries.kind, kind),
							kind === "initial"
								? eq(deliveries.status, "accepted")
								: undefined,
						),
					);
			const late = await db
				.select()
				.from(alerts)
				.where(
					and(
						eq(alerts.state, "open"),
						eq(alerts.severity, "P1"),
						lte(alerts.createdAt, new Date(now.getTime() - 1800_000)),
						exists(sent("initial")),
						notExists(sent("escalation")),
					),
				)
				.orderBy(asc(alerts.createdAt))
				.limit(25);
			for (const item of late)
				if (item.targets?.length) await outbox.enqueue(item, "escalation", now);
			await outbox.expire(now);
			await outbox.flush(now);
		},

		cleanup: async (now: Date) => {
			const old = (days: number) => new Date(now.getTime() - days * 86_400_000);
			const messages = await db
				.delete(deliveries)
				.where(
					inArray(
						deliveries.id,
						db
							.select({ id: deliveries.id })
							.from(deliveries)
							.where(
								and(
									lt(deliveries.updatedAt, old(30)),
									or(
										isNull(deliveries.alertId),
										inArray(
											deliveries.alertId,
											db
												.select({ id: alerts.id })
												.from(alerts)
												.where(eq(alerts.state, "resolved")),
										),
									),
								),
							)
							.limit(500),
					),
				)
				.returning({ id: deliveries.id });
			const events = await db
				.delete(alerts)
				.where(
					inArray(
						alerts.id,
						db
							.select({ id: alerts.id })
							.from(alerts)
							.where(lt(alerts.resolvedAt, old(90)))
							.limit(500),
					),
				)
				.returning({ id: alerts.id });
			return { opsAlerts: events.length, opsAlertDeliveries: messages.length };
		},
	};
};

export type OpsAlertsService = ReturnType<typeof createOpsAlertsService>;
