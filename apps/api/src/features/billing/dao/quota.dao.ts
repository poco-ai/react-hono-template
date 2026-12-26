import { and, asc, eq, gt, lt, or, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
	type AuditEventInsert,
	auditInsertWhenStatement,
} from "../../../core/dao/audit.dao";
import { sqlCast, sqlNow } from "../../../core/lib/sql-dialect";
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
	updatedAt: Date;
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
	updatedAt: row.updatedAt,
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
	tx.insert(usageLedger).select(
		tx
			.select({
				id: sqlCast(row.id, "text").as("id"),
				orgId: sqlCast(row.orgId, "text").as("org_id"),
				meter: sqlCast(row.meter, "text").as("meter"),
				quantity: sqlCast(row.quantity, "bigint").as("quantity"),
				creditsDelta: sqlCast(row.creditsDelta, "bigint").as("credits_delta"),
				actorType: sqlCast(row.actorType, "text").as("actor_type"),
				actorId: sqlCast(row.actorId, "text").as("actor_id"),
				sourceType: sqlCast(row.sourceType, "text").as("source_type"),
				sourceId: sqlCast(row.sourceId, "text").as("source_id"),
				dimensions: sqlCast(
					row.dimensions ? JSON.stringify(row.dimensions) : null,
					"text",
				).as("dimensions"),
				idempotencyKey: sqlCast(row.idempotencyKey, "text").as(
					"idempotency_key",
				),
				periodKey: sqlCast(row.periodKey, "text").as("period_key"),
				createdAt: sqlNow().as("created_at"),
			})
			.from(sql`(select 1) as _`)
			.where(condition),
	);

export type FinalizeReservationInput = {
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
};

/**
 * Builds the atomic finalize statements on `tx`. Lock order is always
 * `credit_balances -> quota_reservations -> usage_balances`, matching `reserve`
 * and `applyCreditChange` so PostgreSQL cannot deadlock (40P01). Balance
 * preconditions live in the status-flip WHERE clause so drifted balances never
 * silently flip a reservation to settled/released.
 */
export const buildFinalizeReservationStatements = (
	tx: Database,
	input: FinalizeReservationInput,
	token: string,
	extraGuard?: SQL,
): BatchItem<"sqlite">[] => {
	const hasCredits = input.creditsHeld > 0 || input.creditsUsed > 0;
	const hasMeter = input.meterHeld > 0 || input.meterUsed > 0;
	// Reservations enforce `balance - reserved >= creditsHeld` up front.
	// Final settlement must always be able to debit already-spent overage
	// (potentially driving balance negative so subsequent reserves fail).
	const creditPrecondition = hasCredits
		? sql`EXISTS (
				SELECT 1 FROM ${creditBalances}
				WHERE ${creditBalances.orgId} = ${input.orgId}
					AND ${creditBalances.reserved} >= ${input.creditsHeld}
			)`
		: sql`1 = 1`;
	const meterPrecondition = hasMeter
		? sql`EXISTS (
				SELECT 1 FROM ${usageBalances}
				WHERE ${usageBalances.orgId} = ${input.orgId}
					AND ${usageBalances.meter} = ${input.meter}
					AND ${usageBalances.periodKey} = ${input.periodKey}
					AND ${usageBalances.reserved} >= ${input.meterHeld}
			)`
		: sql`1 = 1`;
	const statements: BatchItem<"sqlite">[] = [
		lockCreditBalance(tx, input.orgId),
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
					creditPrecondition,
					meterPrecondition,
					extraGuard,
				),
			),
	];
	if (hasCredits) {
		statements.push(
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
						tokenMatches(input.reservationId, token),
					),
				),
		);
	}
	if (hasMeter) {
		statements.push(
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
		);
	}
	statements.push(
		insertLedgerWhen(
			tx,
			input.ledger,
			tokenMatches(input.reservationId, token),
		),
	);
	return statements;
};

export type SettleHoldBuilder = (
	tx: Database,
	guard?: SQL,
) => BatchItem<"sqlite">[];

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

		listStaleHeld: async (
			olderThan: Date,
			limit: number,
			cursor?: { updatedAt: Date; id: string },
		): Promise<QuotaReservationRow[]> => {
			const rows = await db
				.select()
				.from(quotaReservations)
				.where(
					and(
						eq(quotaReservations.status, "held"),
						lt(quotaReservations.updatedAt, olderThan),
						cursor
							? or(
									gt(quotaReservations.updatedAt, cursor.updatedAt),
									and(
										eq(quotaReservations.updatedAt, cursor.updatedAt),
										gt(quotaReservations.id, cursor.id),
									),
								)
							: undefined,
					),
				)
				.orderBy(asc(quotaReservations.updatedAt), asc(quotaReservations.id))
				.limit(limit);
			return rows.map(reservationFrom);
		},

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
					.select(
						tx
							.select({
								id: sqlCast(id, "text").as("id"),
								orgId: sqlCast(row.orgId, "text").as("org_id"),
								meter: sqlCast(row.meter, "text").as("meter"),
								periodKey: sqlCast(row.periodKey, "text").as("period_key"),
								estimated: sqlCast(row.estimated, "bigint").as("estimated"),
								settled: sqlCast(null, "bigint").as("settled"),
								meterHeld: sqlCast(row.meterHeld, "bigint").as("meter_held"),
								creditsHeld: sqlCast(row.creditsHeld, "bigint").as(
									"credits_held",
								),
								status: sql`'held'`.as("status"),
								idempotencyKey: sqlCast(row.idempotencyKey, "text").as(
									"idempotency_key",
								),
								settleToken: sqlCast(null, "text").as("settle_token"),
								actorId: sqlCast(row.actorId, "text").as("actor_id"),
								dimensions: sqlCast(
									row.dimensions ? JSON.stringify(row.dimensions) : null,
									"text",
								).as("dimensions"),
								createdAt: sqlNow().as("created_at"),
								updatedAt: sqlNow().as("updated_at"),
							})
							.from(creditBalances)
							.where(
								sql`${creditKey} AND ${creditBalances.balance} - ${creditBalances.reserved} >= ${row.creditsHeld} AND ${meterRoom}`,
							),
					)
					.onConflictDoNothing({
						target: [quotaReservations.orgId, quotaReservations.idempotencyKey],
					}),
				...(row.creditsHeld > 0
					? [
							tx
								.update(creditBalances)
								.set({
									reserved: sql`${creditBalances.reserved} + ${row.creditsHeld}`,
								})
								.where(and(creditKey, inserted)),
						]
					: []),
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

		/**
		 * Applies a credit delta guarded by `(org_id, idempotency_key)` uniqueness
		 * (key-only idempotency; callers must not reuse a key for different payloads).
		 */
		applyCreditChange: async (
			change: Omit<LedgerInsert, "id">,
			audit?: AuditEventInsert,
		): Promise<boolean> => {
			const row = { ...change, id: crypto.randomUUID() };
			const creditKey = eq(creditBalances.orgId, row.orgId);
			const available =
				row.creditsDelta < 0
					? sql`EXISTS (SELECT 1 FROM credit_balances WHERE ${creditKey}
						AND balance - reserved + ${row.creditsDelta} >= 0)`
					: sql`1 = 1`;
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
		 * One batch: lock `credit_balances`, verify balance preconditions inside
		 * the status flip that writes a token, and gate every subsequent statement
		 * on that token. A losing concurrent settle or drifted balance changes nothing.
		 */
		finalizeReservation: async (
			input: FinalizeReservationInput,
		): Promise<boolean> => {
			const token = crypto.randomUUID();
			await runBatch(db, (tx) =>
				buildFinalizeReservationStatements(tx, input, token),
			);
			const row = await findReservationById(input.reservationId);
			return row?.settleToken === token;
		},

		prepareSettleHoldStatements: async (
			orgId: string,
			idempotencyKey: string,
		): Promise<SettleHoldBuilder | null> => {
			const reservation = await findReservationByKey(orgId, idempotencyKey);
			if (reservation?.status !== "held") return null;
			const token = crypto.randomUUID();
			return (tx, guard) =>
				buildFinalizeReservationStatements(
					tx,
					{
						reservationId: reservation.id,
						orgId: reservation.orgId,
						meter: reservation.meter,
						periodKey: reservation.periodKey,
						status: "settled",
						settled: reservation.estimated,
						meterHeld: reservation.meterHeld,
						meterUsed: reservation.meterHeld,
						creditsHeld: reservation.creditsHeld,
						creditsUsed: reservation.creditsHeld,
						ledger: {
							id: crypto.randomUUID(),
							orgId: reservation.orgId,
							meter: reservation.meter,
							quantity: reservation.estimated,
							creditsDelta: -reservation.creditsHeld,
							actorType: null,
							actorId: reservation.actorId,
							sourceType: "settle",
							sourceId: reservation.id,
							dimensions: null,
							idempotencyKey: `settle:${reservation.id}`,
							periodKey: reservation.periodKey,
						},
					},
					token,
					guard,
				);
		},
	};
};

export type QuotaDao = ReturnType<typeof createQuotaDao>;
