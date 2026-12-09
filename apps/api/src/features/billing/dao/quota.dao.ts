import { and, eq, type SQL, sql } from "drizzle-orm";
import {
	type AuditEventInsert,
	auditInsertWhenStatement,
} from "../../../core/dao/audit.dao";
import { sqlNow } from "../../../core/lib/sql-dialect";
import { runBatch } from "../../../db/run-batch";
import {
	auditEvents,
	creditBalances,
	quotaPolicies,
	quotaReservations,
	usageBalances,
	usageLedger,
} from "../../../db/schema";
import type { Database } from "../../../db/types";

export type UsageBalanceRow = {
	granted: number;
	consumed: number;
	reserved: number;
};

export type CreditBalanceRow = {
	balance: number;
	reserved: number;
};

export type ReservationStatus = "held" | "settled" | "released";

export type QuotaReservationRow = {
	id: string;
	orgId: string;
	meter: string;
	periodKey: string;
	estimated: number;
	settled: number | null;
	meterHeld: number;
	creditsHeld: number;
	status: ReservationStatus;
	idempotencyKey: string;
	settleToken: string | null;
	actorId: string | null;
};

export type QuotaPolicyRow = {
	orgId: string;
	meter: string;
	mode: string;
	included: number;
	creditRate: number;
};

const reservationFrom = (
	row: typeof quotaReservations.$inferSelect,
): QuotaReservationRow => ({
	id: row.id,
	orgId: row.orgId,
	meter: row.meter,
	periodKey: row.periodKey,
	estimated: row.estimated,
	settled: row.settled,
	meterHeld: row.meterHeld,
	creditsHeld: row.creditsHeld,
	status: row.status as ReservationStatus,
	idempotencyKey: row.idempotencyKey,
	settleToken: row.settleToken,
	actorId: row.actorId,
});

const tokenMatches = (reservationId: string, token: string) =>
	sql`(SELECT settle_token FROM quota_reservations WHERE id = ${reservationId}) = ${token}`;

export type LedgerInsert = {
	id: string;
	orgId: string;
	meter: string;
	quantity: number;
	creditsDelta: number;
	actorType: string | null;
	actorId: string | null;
	sourceType: string;
	sourceId: string | null;
	dimensions: Record<string, unknown> | null;
	idempotencyKey: string;
	periodKey: string | null;
};

type ReservationInsert = {
	orgId: string;
	meter: string;
	periodKey: string;
	estimated: number;
	meterHeld: number;
	creditsHeld: number;
	idempotencyKey: string;
	actorId: string | null;
	dimensions: Record<string, unknown> | null;
};

const lockCreditBalance = (tx: Database, orgId: string) =>
	tx
		.insert(creditBalances)
		.values({ orgId })
		.onConflictDoUpdate({
			target: creditBalances.orgId,
			set: { reserved: sql`${creditBalances.reserved}` },
		});

const insertLedgerWhen = (tx: Database, row: LedgerInsert, condition: SQL) =>
	tx.insert(usageLedger).select(sql`
		SELECT ${row.id}, ${row.orgId}, ${row.meter}, ${row.quantity}, ${row.creditsDelta},
			${row.actorType}, ${row.actorId}, ${row.sourceType}, ${row.sourceId},
			${row.dimensions ? JSON.stringify(row.dimensions) : null}, ${row.idempotencyKey},
			${row.periodKey}, ${sqlNow()}
		WHERE ${condition}
	`);

export const createQuotaDao = (db: Database) => {
	const findReservationByKey = async (
		orgId: string,
		idempotencyKey: string,
	): Promise<QuotaReservationRow | null> => {
		const [row] = await db
			.select()
			.from(quotaReservations)
			.where(
				and(
					eq(quotaReservations.orgId, orgId),
					eq(quotaReservations.idempotencyKey, idempotencyKey),
				),
			)
			.limit(1);
		return row ? reservationFrom(row) : null;
	};

	const findReservationById = async (
		id: string,
	): Promise<QuotaReservationRow | null> => {
		const [row] = await db
			.select()
			.from(quotaReservations)
			.where(eq(quotaReservations.id, id))
			.limit(1);
		return row ? reservationFrom(row) : null;
	};

	return {
		findPolicy: async (
			orgId: string,
			meter: string,
		): Promise<QuotaPolicyRow | null> => {
			const [row] = await db
				.select({
					orgId: quotaPolicies.orgId,
					meter: quotaPolicies.meter,
					mode: quotaPolicies.mode,
					included: quotaPolicies.included,
					creditRate: quotaPolicies.creditRate,
				})
				.from(quotaPolicies)
				.where(
					and(eq(quotaPolicies.orgId, orgId), eq(quotaPolicies.meter, meter)),
				)
				.limit(1);
			return row ?? null;
		},

		upsertPolicy: async (
			row: QuotaPolicyRow & { updatedBy: string | null },
			audit?: AuditEventInsert,
		): Promise<void> => {
			const write = (tx: Database) =>
				tx
					.insert(quotaPolicies)
					.values({
						orgId: row.orgId,
						meter: row.meter,
						mode: row.mode,
						included: row.included,
						creditRate: row.creditRate,
						updatedBy: row.updatedBy,
					})
					.onConflictDoUpdate({
						target: [quotaPolicies.orgId, quotaPolicies.meter],
						set: {
							mode: row.mode,
							included: row.included,
							creditRate: row.creditRate,
							updatedBy: row.updatedBy,
							updatedAt: new Date(),
						},
					});
			if (!audit) {
				await write(db);
				return;
			}
			await runBatch(db, (tx) => [
				write(tx),
				tx.insert(usageLedger).values({
					id: crypto.randomUUID(),
					orgId: row.orgId,
					meter: row.meter,
					quantity: 0,
					creditsDelta: 0,
					actorType: audit.actorType,
					actorId: audit.actorId,
					sourceType: "policy",
					sourceId: row.meter,
					dimensions: { mode: row.mode, included: row.included },
					idempotencyKey: `policy:${audit.id}`,
					periodKey: null,
				}),
				tx.insert(auditEvents).values(audit),
			]);
		},

		ensureUsageBalance: async (
			orgId: string,
			meter: string,
			periodKey: string,
			granted: number,
		): Promise<void> => {
			await db
				.insert(usageBalances)
				.values({ orgId, meter, periodKey, granted, consumed: 0, reserved: 0 })
				.onConflictDoUpdate({
					target: [
						usageBalances.orgId,
						usageBalances.meter,
						usageBalances.periodKey,
					],
					set: { granted },
				});
		},

		readUsageBalance: async (
			orgId: string,
			meter: string,
			periodKey: string,
		): Promise<UsageBalanceRow | null> => {
			const [row] = await db
				.select({
					granted: usageBalances.granted,
					consumed: usageBalances.consumed,
					reserved: usageBalances.reserved,
				})
				.from(usageBalances)
				.where(
					and(
						eq(usageBalances.orgId, orgId),
						eq(usageBalances.meter, meter),
						eq(usageBalances.periodKey, periodKey),
					),
				)
				.limit(1);
			return row ?? null;
		},

		readCreditBalance: async (
			orgId: string,
		): Promise<CreditBalanceRow | null> => {
			const [row] = await db
				.select({
					balance: creditBalances.balance,
					reserved: creditBalances.reserved,
				})
				.from(creditBalances)
				.where(eq(creditBalances.orgId, orgId))
				.limit(1);
			return row ?? null;
		},

		findReservationByKey,
		findReservationById,

		/**
		 * Serialize reservations on the organization's credit balance. PostgreSQL
		 * holds the write lock until commit; D1 serializes the entire batch. The
		 * random reservation id gates both increments when the insert wins.
		 */
		reserve: async (
			row: ReservationInsert,
		): Promise<QuotaReservationRow | null> => {
			const id = crypto.randomUUID();
			const meterKey = and(
				eq(usageBalances.orgId, row.orgId),
				eq(usageBalances.meter, row.meter),
				eq(usageBalances.periodKey, row.periodKey),
			);
			const creditKey = eq(creditBalances.orgId, row.orgId);
			const inserted = sql`EXISTS (SELECT 1 FROM quota_reservations WHERE id = ${id})`;
			const meterRoom =
				row.meterHeld === 0
					? sql`1 = 1`
					: sql`EXISTS (
				SELECT 1 FROM usage_balances WHERE ${meterKey}
				AND (granted < 0 OR granted - consumed - reserved >= ${row.meterHeld})
			)`;
			await runBatch(db, (tx) => [
				lockCreditBalance(tx, row.orgId),
				tx
					.insert(quotaReservations)
					.select(sql`
					SELECT ${id}, ${row.orgId}, ${row.meter}, ${row.periodKey},
						${row.estimated}, NULL, ${row.meterHeld}, ${row.creditsHeld},
						'held', ${row.idempotencyKey}, NULL, ${row.actorId},
						${row.dimensions ? JSON.stringify(row.dimensions) : null}, ${sqlNow()}, ${sqlNow()}
					FROM credit_balances
					WHERE ${creditKey} AND balance - reserved >= ${row.creditsHeld} AND ${meterRoom}
				`)
					.onConflictDoNothing({
						target: [quotaReservations.orgId, quotaReservations.idempotencyKey],
					}),
				tx
					.update(creditBalances)
					.set({
						reserved: sql`${creditBalances.reserved} + ${row.creditsHeld}`,
					})
					.where(and(creditKey, inserted)),
				...(row.meterHeld > 0
					? [
							tx
								.update(usageBalances)
								.set({
									reserved: sql`${usageBalances.reserved} + ${row.meterHeld}`,
								})
								.where(and(meterKey, inserted)),
						]
					: []),
			]);
			return findReservationByKey(row.orgId, row.idempotencyKey);
		},

		applyCreditChange: async (
			change: Omit<LedgerInsert, "id">,
			audit?: AuditEventInsert,
		): Promise<boolean> => {
			const row = { ...change, id: crypto.randomUUID() };
			const creditKey = eq(creditBalances.orgId, row.orgId);
			const available = sql`EXISTS (SELECT 1 FROM credit_balances WHERE ${creditKey}
				AND balance - reserved + ${row.creditsDelta} >= 0)`;
			const inserted = sql`EXISTS (SELECT 1 FROM usage_ledger WHERE id = ${row.id})`;
			await runBatch(db, (tx) => [
				lockCreditBalance(tx, row.orgId),
				insertLedgerWhen(tx, row, available).onConflictDoNothing({
					target: [usageLedger.orgId, usageLedger.idempotencyKey],
				}),
				tx
					.update(creditBalances)
					.set({
						balance: sql`${creditBalances.balance} + ${row.creditsDelta}`,
					})
					.where(and(creditKey, inserted)),
				...(audit ? [auditInsertWhenStatement(tx, audit, inserted)] : []),
			]);
			const [applied] = await db
				.select({ id: usageLedger.id })
				.from(usageLedger)
				.where(
					and(
						eq(usageLedger.orgId, row.orgId),
						eq(usageLedger.idempotencyKey, row.idempotencyKey),
					),
				)
				.limit(1);
			return Boolean(applied);
		},

		/**
		 * One batch: the status flip sets a token, and every following statement
		 * matches that token. A losing concurrent settle changes nothing.
		 */
		finalizeReservation: async (input: {
			reservationId: string;
			orgId: string;
			meter: string;
			periodKey: string;
			status: "settled" | "released";
			settled: number | null;
			meterHeld: number;
			meterUsed: number;
			creditsHeld: number;
			creditsUsed: number;
			ledger: LedgerInsert;
		}): Promise<boolean> => {
			const token = crypto.randomUUID();
			await runBatch(db, (tx) => [
				tx
					.update(quotaReservations)
					.set({
						status: input.status,
						settled: input.settled,
						settleToken: token,
						updatedAt: new Date(),
					})
					.where(
						and(
							eq(quotaReservations.id, input.reservationId),
							eq(quotaReservations.status, "held"),
						),
					),
				tx
					.update(creditBalances)
					.set({
						reserved: sql`${creditBalances.reserved} - ${input.creditsHeld}`,
						balance: sql`${creditBalances.balance} - ${input.creditsUsed}`,
						updatedAt: new Date(),
					})
					.where(
						and(
							eq(creditBalances.orgId, input.orgId),
							sql`${creditBalances.reserved} >= ${input.creditsHeld}`,
							sql`${creditBalances.balance} >= ${input.creditsUsed}`,
							tokenMatches(input.reservationId, token),
						),
					),
				tx
					.update(usageBalances)
					.set({
						reserved: sql`${usageBalances.reserved} - ${input.meterHeld}`,
						consumed: sql`${usageBalances.consumed} + ${input.meterUsed}`,
					})
					.where(
						and(
							eq(usageBalances.orgId, input.orgId),
							eq(usageBalances.meter, input.meter),
							eq(usageBalances.periodKey, input.periodKey),
							sql`${usageBalances.reserved} >= ${input.meterHeld}`,
							tokenMatches(input.reservationId, token),
						),
					),
				insertLedgerWhen(
					tx,
					input.ledger,
					tokenMatches(input.reservationId, token),
				),
			]);
			const row = await findReservationById(input.reservationId);
			return row?.settleToken === token;
		},
	};
};

export type QuotaDao = ReturnType<typeof createQuotaDao>;
