import {
	and,
	asc,
	count,
	eq,
	gte,
	inArray,
	isNull,
	lt,
	ne,
	notExists,
	or,
	sql,
} from "drizzle-orm";
import {
	auditEvents,
	opsAlertRules,
	opsAlerts,
	organization,
	user,
} from "../../db/schema";
import type { Database } from "../../db/types";
import { type AlertConfig, digestPeriod } from "./config";
import type { Digest, Rule } from "./model";

const dayMs = 86_400_000;
const sensitiveActions = [
	"admin.user.role_changed",
	"admin.org.frozen",
	"admin.audit.exported",
	"ops.settings.publish",
	"ops.settings.revoke",
];
type RuleState = typeof opsAlertRules.$inferSelect;
export type Signal = {
	rule: Rule;
	key: string;
	subject?: string;
	digest?: Digest;
};
export type CountStalled = (since: Date, before: Date) => Promise<number>;

export const securityPrefix = (environment: string) =>
	`${environment}:security:`;

export async function checkSources(
	db: Database,
	now: Date,
	rules: RuleState[],
	{ timeZone, environment }: AlertConfig,
	countStalled?: CountStalled,
) {
	const signals: Signal[] = [];
	for (const item of rules) {
		if (!item.enabled || item.rule === "posthog") continue;
		const since = new Date(
			Math.max(
				item.checkedAt?.getTime() ?? now.getTime() - dayMs,
				item.updatedAt.getTime(),
			),
		);
		let until = now;
		switch (item.rule) {
			case "security": {
				const changes = await db
					.select({
						id: auditEvents.id,
						action: auditEvents.action,
						at: auditEvents.createdAt,
					})
					.from(auditEvents)
					.where(
						and(
							inArray(auditEvents.action, sensitiveActions),
							gte(auditEvents.createdAt, since),
							lt(auditEvents.createdAt, now),
							// Concurrent actions can share a millisecond. Keep the lower
							// boundary inclusive and skip already ingested audit IDs.
							notExists(
								db
									.select({ id: opsAlerts.id })
									.from(opsAlerts)
									.where(
										eq(
											opsAlerts.dedupeKey,
											sql`${securityPrefix(environment)} || ${auditEvents.id}`,
										),
									),
							),
						),
					)
					.orderBy(asc(auditEvents.createdAt), asc(auditEvents.id))
					.limit(25);
				for (const row of changes)
					signals.push({ rule: item.rule, key: row.id, subject: row.action });
				if (changes.length === 25) until = changes[24].at;
				break;
			}
			case "delivery": {
				if (!countStalled) continue;
				const amount = await countStalled(
					since,
					new Date(now.getTime() - 15 * 60_000),
				);
				if (amount > 0)
					signals.push({
						rule: item.rule,
						key: "webhooks",
						subject: String(amount),
					});
				break;
			}
			case "digest": {
				const period = digestPeriod(now, timeZone);
				if (!period || digestPeriod(since, timeZone)?.day === period.day) break;
				const { from, to, day } = period;
				const [users, orgs, open] = await Promise.all([
					db
						.select({ n: count() })
						.from(user)
						.where(and(gte(user.createdAt, from), lt(user.createdAt, to))),
					db
						.select({ n: count() })
						.from(organization)
						.where(
							and(
								gte(organization.createdAt, from),
								lt(organization.createdAt, to),
							),
						),
					db
						.select({ n: count() })
						.from(opsAlerts)
						.where(ne(opsAlerts.state, "resolved")),
				]);
				signals.push({
					rule: item.rule,
					key: day,
					digest: { day, users: users[0].n, orgs: orgs[0].n, open: open[0].n },
				});
				break;
			}
		}
		item.checkedAt = until;
	}
	return signals;
}

export function ruleDefaults(rule: Rule, now: Date): RuleState {
	return {
		rule,
		enabled: true,
		targets: [],
		checkedAt: null,
		updatedAt: new Date(now.getTime() - dayMs),
	};
}

export const checkpoint = (db: Database, rule: RuleState) => {
	const checkedAt = rule.checkedAt;
	if (!checkedAt) return;
	return db
		.insert(opsAlertRules)
		.values(rule)
		.onConflictDoUpdate({
			target: opsAlertRules.rule,
			set: { checkedAt },
			setWhere: and(
				eq(opsAlertRules.updatedAt, rule.updatedAt),
				or(
					isNull(opsAlertRules.checkedAt),
					lt(opsAlertRules.checkedAt, checkedAt),
				),
			),
		});
};
