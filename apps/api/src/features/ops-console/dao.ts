import { and, asc, count, desc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { queryRows } from "../../core/lib/sql-dialect";
import {
	account,
	member,
	organization,
	session,
	subscriptions,
	user,
} from "../../db/schema";
import type { Database } from "../../db/types";

const DAY = 86_400_000;
const PAGE_SIZE = 12;

type TimelineRow = {
	entry: string;
	at_ms: number | string;
	action: string;
	result: string;
};

export type TimelineInput = {
	userId?: string;
	orgId?: string;
	cursor?: string;
};

// Millisecond bigint timestamps on both dialects. Only return aggregate buckets
// for complete UTC days; compare each day to the matching day one window ago.
async function trend(db: Database, days: 7 | 28, now: Date) {
	const end = Math.floor(now.getTime() / DAY);
	const daily = async (table: typeof user | typeof organization) => {
		const day = sql`cast(${table.createdAt} / 86400000 as integer)`;
		const rows = await db
			.select({ day: day.mapWith(Number), n: count() })
			.from(table)
			.where(
				and(
					gte(table.createdAt, new Date((end - 2 * days) * DAY)),
					lt(table.createdAt, new Date(end * DAY)),
				),
			)
			.groupBy(day);
		const counts = new Map(rows.map((row) => [row.day, row.n]));
		return Array.from({ length: days }, (_, i) => ({
			date: new Date((end - days + i) * DAY).toISOString().slice(0, 10),
			value: counts.get(end - days + i) ?? 0,
			previous: counts.get(end - 2 * days + i) ?? 0,
		}));
	};
	const [users, orgs] = await Promise.all([daily(user), daily(organization)]);
	return { users, orgs, asOf: now.toISOString() };
}

// The union projects only event kinds and timestamps. Audit payloads, member
// names, issue content and session identifiers never enter this result.
async function timeline(
	db: Database,
	{ userId, orgId, cursor }: TimelineInput,
	includeAudit: boolean,
) {
	const userScope = userId ? sql`user_id = ${userId}` : sql`1=1`;
	const orgScope = orgId ? sql`organization_id = ${orgId}` : sql`1=0`;
	const sources = [
		userId
			? sql`select '0:' || id as entry, created_at as at_ms, 'signup' as action, 'success' as result from "user" where id = ${userId}`
			: sql`select '0:' || id as entry, created_at as at_ms, 'orgCreated' as action, 'success' as result from organization where id = ${orgId}`,
		sql`select '1:' || id, created_at, 'joined', 'success' from member where ${orgScope} and ${userScope}`,
	];
	if (orgId) {
		sources.push(sql`select '2:' || id, created_at, action, 'success'
			from activities where org_id = ${orgId}
			${userId ? sql`and actor_id = ${userId}` : sql.empty()}`);
	}
	if (includeAudit) {
		const scope = userId
			? sql`(org_id is null ${orgId ? sql`or org_id = ${orgId}` : sql.empty()})
				and ((actor_type = 'user' and actor_id = ${userId}) or (target_type = 'user' and target_id = ${userId}))`
			: sql`org_id = ${orgId}`;
		sources.push(
			sql`select '3:' || id, created_at, action, result from audit_events where ${scope}`,
		);
	}
	const boundary = cursor
		? sql`where (at_ms, entry) < (${Number(cursor.slice(0, cursor.indexOf(":")))}, ${cursor.slice(cursor.indexOf(":") + 1)})`
		: sql.empty();
	const rows = await queryRows<TimelineRow>(
		db,
		sql`
		select * from (${sql.join(sources, sql` union all `)}) as events ${boundary}
		order by at_ms desc, entry desc limit ${PAGE_SIZE + 1}`,
	);
	const last = rows[PAGE_SIZE - 1];
	return {
		items: rows.slice(0, PAGE_SIZE).map((row) => ({
			id: row.entry,
			at: new Date(Number(row.at_ms)).toISOString(),
			action: row.action,
			denied: row.result === "denied",
		})),
		next:
			last && rows.length > PAGE_SIZE ? `${last.at_ms}:${last.entry}` : null,
	};
}

export const createConsoleReader = (db: Database) => ({
	trend: (days: 7 | 28, now: Date) => trend(db, days, now),
	timeline: (input: TimelineInput, includeAudit: boolean) =>
		timeline(db, input, includeAudit),
	account: async (id: string) => {
		const [[last], providers] = await Promise.all([
			db
				.select({ createdAt: session.createdAt })
				.from(session)
				.where(and(eq(session.userId, id), isNull(session.impersonatedBy)))
				.orderBy(desc(session.createdAt))
				.limit(1),
			db
				.selectDistinct({ provider: account.providerId })
				.from(account)
				.where(eq(account.userId, id))
				.limit(10),
		]);
		return {
			lastSession: last?.createdAt.toISOString() ?? null,
			providers: providers.map((p) => p.provider),
		};
	},
	orgMembers: async (orgId: string, page: number) => {
		const [items, [total]] = await Promise.all([
			db
				.select({
					id: user.id,
					name: user.name,
					role: member.role,
					joined: member.createdAt,
				})
				.from(member)
				.innerJoin(user, eq(user.id, member.userId))
				.where(eq(member.organizationId, orgId))
				.orderBy(asc(member.createdAt), asc(member.id))
				.limit(PAGE_SIZE)
				.offset((page - 1) * PAGE_SIZE),
			db
				.select({ n: count() })
				.from(member)
				.where(eq(member.organizationId, orgId)),
		]);
		return { items, total: total?.n ?? 0, page, pageSize: PAGE_SIZE };
	},
	subscription: async (orgId: string) => {
		const [row] = await db
			.select({
				updatedAt: subscriptions.updatedAt,
				status: subscriptions.status,
				ref: subscriptions.stripeSubscriptionId,
			})
			.from(subscriptions)
			.where(eq(subscriptions.orgId, orgId))
			.limit(1);
		return {
			status: row?.status ?? null,
			updatedAt: row?.updatedAt.toISOString() ?? null,
			stripe: Boolean(row?.ref),
		};
	},
});
