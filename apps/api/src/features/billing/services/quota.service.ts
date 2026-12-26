import {
	ApiError,
	ApiErrorCode,
	type AuditActorType,
	billableBytes,
	creditsForQuantity,
	defaultMeterPolicy,
	isQuotaMode,
	METERS,
	type MeterId,
	type MeterPolicy,
	type PlanName,
	periodKeyFor,
	planDraw,
} from "@workspace/shared";
import { logger } from "../../../core/lib/logger";
import type { CleanupHandler } from "../../../core/lib/ports/cleanup";
import type { PlanNameSource } from "../../../core/lib/ports/plan";
import type {
	QuotaDimensionsPort,
	QuotaUsageRecord,
	QuotaUsageSink,
} from "../../../core/lib/ports/quota";
import type { AuditService } from "../../../core/services/audit.service";
import type {
	QuotaDao,
	QuotaReservationRow,
	SettleHoldBuilder,
} from "../dao/quota.dao";

/** Held reservations older than 2 hours are reconciled by the cleanup job. */
export const STALE_RESERVATION_TTL_MS = 2 * 60 * 60 * 1000;
const STALE_RESERVATION_CLEANUP_LIMIT = 100;
const STALE_RESERVATION_MAX_PAGES = 10;

/**
 * Periodic cleanup contribution of the billing feature: reconciles orphaned
 * `held` quota reservations whose owner crashed before settling or releasing.
 * Storage holds settle if the object was registered, otherwise release.
 * Walks pages with a `(updatedAt, id)` cursor so drifted rows cannot starve
 * newer holds; counts only reservations that actually settled or released.
 */
export const createQuotaCleanupHandler =
	({
		quotaDao,
		quotaService,
		storageExists,
	}: {
		quotaDao: Pick<QuotaDao, "listStaleHeld">;
		quotaService: Pick<QuotaService, "settle" | "release"> &
			Partial<Pick<QuotaService, "settleWithOutcome" | "releaseWithOutcome">>;
		storageExists?: (key: string) => Promise<boolean>;
	}): CleanupHandler =>
	async (now) => {
		const cutoff = new Date(now.getTime() - STALE_RESERVATION_TTL_MS);
		let reconciledReservations = 0;
		let cursor: { updatedAt: Date; id: string } | undefined;
		for (let page = 0; page < STALE_RESERVATION_MAX_PAGES; page++) {
			const stale = await quotaDao.listStaleHeld(
				cutoff,
				STALE_RESERVATION_CLEANUP_LIMIT,
				cursor,
			);
			if (stale.length === 0) break;
			for (const reservation of stale) {
				try {
					let reconciled: boolean;
					if (reservation.idempotencyKey.startsWith("storage:")) {
						const key = reservation.idempotencyKey.slice("storage:".length);
						const exists = storageExists ? await storageExists(key) : false;
						if (exists) {
							if (quotaService.settleWithOutcome) {
								reconciled = await quotaService.settleWithOutcome({
									orgId: reservation.orgId,
									idempotencyKey: reservation.idempotencyKey,
									actualQuantity: 0,
									consumeAll: true,
								});
							} else {
								await quotaService.settle({
									orgId: reservation.orgId,
									idempotencyKey: reservation.idempotencyKey,
									actualQuantity: 0,
									consumeAll: true,
								});
								reconciled = true;
							}
						} else if (quotaService.releaseWithOutcome) {
							reconciled = await quotaService.releaseWithOutcome({
								orgId: reservation.orgId,
								idempotencyKey: reservation.idempotencyKey,
							});
						} else {
							await quotaService.release({
								orgId: reservation.orgId,
								idempotencyKey: reservation.idempotencyKey,
							});
							reconciled = true;
						}
					} else if (quotaService.releaseWithOutcome) {
						reconciled = await quotaService.releaseWithOutcome({
							orgId: reservation.orgId,
							idempotencyKey: reservation.idempotencyKey,
						});
					} else {
						await quotaService.release({
							orgId: reservation.orgId,
							idempotencyKey: reservation.idempotencyKey,
						});
						reconciled = true;
					}
					if (reconciled) {
						reconciledReservations += 1;
					} else {
						logger.warn(
							"stale quota reservation skipped (precondition failed or already finalized)",
							{ component: "cleanup", reservationId: reservation.id },
						);
					}
				} catch (error) {
					logger.error("stale quota reservation reconcile failed", {
						component: "cleanup",
						reservationId: reservation.id,
						err: error,
					});
				}
			}
			if (stale.length < STALE_RESERVATION_CLEANUP_LIMIT) break;
			const last = stale[stale.length - 1];
			cursor = { updatedAt: last.updatedAt, id: last.id };
		}
		return { reconciledReservations };
	};

export type QuotaActor = {
	actorType: AuditActorType;
	actorId?: string | null;
};

export type QuotaDimensions = QuotaDimensionsPort;

const storageQuota = () =>
	new ApiError(
		ApiErrorCode.STORAGE_QUOTA_EXCEEDED,
		"Organization storage quota exceeded",
	);

const aiQuota = (plan: PlanName) =>
	new ApiError(
		ApiErrorCode.AI_QUOTA_EXCEEDED,
		`Monthly AI token quota exceeded on the ${plan} plan.`,
	);

const splitActual = (input: {
	actual: number;
	meterHeld: number;
	mode: MeterPolicy["mode"];
	creditRate: number;
}) => {
	const actual = Math.max(0, Math.trunc(input.actual));
	// Never silently waive overage beyond the reservation hold:
	// - independent meters record the full actual consumption
	// - pooled meters bill every credit for the actual usage
	// - hybrid meters consume up to the held included units and bill the rest
	//   to credits (allowing negative balance to block subsequent reservations)
	if (input.mode === "independent") {
		return { actual, meterUsed: actual, creditsUsed: 0 };
	}
	if (input.mode === "pooled") {
		return {
			actual,
			meterUsed: 0,
			creditsUsed: creditsForQuantity(actual, input.creditRate),
		};
	}
	const meterUsed = Math.min(input.meterHeld, actual);
	const remainder = actual - meterUsed;
	const creditsUsed =
		remainder <= 0 ? 0 : creditsForQuantity(remainder, input.creditRate);
	return { actual, meterUsed, creditsUsed };
};

export const createQuotaService = ({
	dao,
	plans,
	audit,
	usageSinks = [],
	now = () => new Date(),
}: {
	dao: QuotaDao;
	plans: PlanNameSource;
	audit?: Pick<AuditService, "prepare">;
	/**
	 * Usage sinks run after a settle wins its finalize (exactly once per
	 * reservation). The ai feature registers one that records daily usage.
	 */
	usageSinks?: QuotaUsageSink[];
	now?: () => Date;
}) => {
	const resolvePolicy = async (
		orgId: string,
		meter: MeterId,
	): Promise<{ plan: PlanName; policy: MeterPolicy }> => {
		const plan = await plans.getPlanForOrg(orgId);
		const override = await dao.findPolicy(orgId, meter);
		if (
			override &&
			isQuotaMode(override.mode) &&
			Number.isInteger(override.included) &&
			Number.isInteger(override.creditRate) &&
			override.creditRate > 0
		) {
			return {
				plan,
				policy: {
					mode: override.mode,
					included: override.included,
					creditRate: override.creditRate,
				},
			};
		}
		return { plan, policy: defaultMeterPolicy(plan, meter) };
	};

	const reserve = (input: {
		orgId: string;
		meter: MeterId;
		periodKey: string;
		quantity: number;
		meterHold: number;
		creditsHold: number;
		idempotencyKey: string;
		actor?: QuotaActor;
		dimensions?: QuotaDimensions;
	}) =>
		dao.reserve({
			orgId: input.orgId,
			meter: input.meter,
			periodKey: input.periodKey,
			estimated: input.quantity,
			meterHeld: input.meterHold,
			creditsHeld: input.creditsHold,
			idempotencyKey: input.idempotencyKey,
			actorId: input.actor?.actorId ?? null,
			dimensions: input.dimensions ?? null,
		});

	const finalize = async (
		reservation: QuotaReservationRow,
		input: {
			status: "settled" | "released";
			settled: number | null;
			meterUsed: number;
			creditsUsed: number;
			sourceType: string;
			quantity: number;
			creditsDelta: number;
		},
	): Promise<boolean> => {
		if (reservation.status !== "held") return false;
		return dao.finalizeReservation({
			reservationId: reservation.id,
			orgId: reservation.orgId,
			meter: reservation.meter,
			periodKey: reservation.periodKey,
			status: input.status,
			settled: input.settled,
			meterHeld: reservation.meterHeld,
			meterUsed: input.meterUsed,
			creditsHeld: reservation.creditsHeld,
			creditsUsed: input.creditsUsed,
			ledger: {
				id: crypto.randomUUID(),
				orgId: reservation.orgId,
				meter: reservation.meter,
				quantity: input.quantity,
				creditsDelta: input.creditsDelta,
				actorType: null,
				actorId: reservation.actorId,
				sourceType: input.sourceType,
				sourceId: reservation.id,
				dimensions: null,
				idempotencyKey: `${input.sourceType}:${reservation.id}`,
				periodKey: reservation.periodKey,
			},
		});
	};

	const settleWithOutcome = async (input: {
		orgId: string;
		idempotencyKey: string;
		actualQuantity: number;
		/** Charge the whole hold. Storage uses this because the hold is a credit delta, not the byte count. */
		consumeAll?: boolean;
		aiUsage?: {
			userId: string;
			inputTokens: number;
			outputTokens: number;
			toolCalls: number;
		};
	}): Promise<boolean> => {
		const reservation = await dao.findReservationByKey(
			input.orgId,
			input.idempotencyKey,
		);
		if (reservation?.status !== "held") return false;
		const { policy } = await resolvePolicy(
			input.orgId,
			reservation.meter as MeterId,
		);
		const split = input.consumeAll
			? {
					actual: reservation.estimated,
					meterUsed: reservation.meterHeld,
					creditsUsed: reservation.creditsHeld,
				}
			: splitActual({
					actual: input.actualQuantity,
					meterHeld: reservation.meterHeld,
					mode: policy.mode,
					creditRate: policy.creditRate,
				});
		const won = await finalize(reservation, {
			status: "settled",
			settled: split.actual,
			meterUsed: split.meterUsed,
			creditsUsed: split.creditsUsed,
			sourceType: "settle",
			quantity: split.actual,
			creditsDelta: -split.creditsUsed,
		});
		// Usage is recorded only when this call won the finalize, so a
		// replayed settle never double-counts.
		if (!won) return false;
		if (input.aiUsage && usageSinks.length > 0) {
			const usage: QuotaUsageRecord = {
				userId: input.aiUsage.userId,
				inputTokens: input.aiUsage.inputTokens,
				outputTokens: input.aiUsage.outputTokens,
				toolCalls: input.aiUsage.toolCalls,
			};
			for (const sink of usageSinks) {
				await sink(input.orgId, usage);
			}
		}
		return true;
	};

	return {
		resolvePolicy,

		overview: async (orgId: string, storageBytes = 0) => {
			const meters = await Promise.all(
				(Object.keys(METERS) as MeterId[]).map(async (meter) => {
					const { policy } = await resolvePolicy(orgId, meter);
					const periodKey = periodKeyFor(meter, now());
					const balance = await dao.readUsageBalance(orgId, meter, periodKey);
					const definition = METERS[meter];
					const used =
						definition.aggregation === "gauge"
							? storageBytes
							: (balance?.consumed ?? 0);
					return {
						meter,
						mode: policy.mode,
						unit: definition.unit,
						included: policy.included,
						used,
						reserved:
							definition.aggregation === "gauge" ? 0 : (balance?.reserved ?? 0),
						creditRate: policy.creditRate,
					};
				}),
			);
			const credits = (await dao.readCreditBalance(orgId)) ?? {
				balance: 0,
				reserved: 0,
			};
			return {
				meters,
				credits: {
					balance: credits.balance,
					reserved: credits.reserved,
					available: credits.balance - credits.reserved,
				},
			};
		},

		authorize: async (input: {
			orgId: string;
			meter: MeterId;
			quantity: number;
			idempotencyKey: string;
			actor?: QuotaActor;
			dimensions?: QuotaDimensions;
		}): Promise<QuotaReservationRow> => {
			const previous = await dao.findReservationByKey(
				input.orgId,
				input.idempotencyKey,
			);
			if (previous) return previous;
			const quantity = Math.max(0, Math.trunc(input.quantity));
			const periodKey = periodKeyFor(input.meter, now());
			const { plan, policy } = await resolvePolicy(input.orgId, input.meter);
			await dao.ensureUsageBalance(
				input.orgId,
				input.meter,
				periodKey,
				policy.included,
			);
			// Hybrid reservations may need to draw more credits when a concurrent
			// request consumes some included units between the read and the write.
			for (let attempt = 0; attempt < 3; attempt++) {
				const [usage, credit] = await Promise.all([
					dao.readUsageBalance(input.orgId, input.meter, periodKey),
					dao.readCreditBalance(input.orgId),
				]);
				const draw = planDraw({
					mode: policy.mode,
					included: policy.included,
					creditRate: policy.creditRate,
					consumed: usage?.consumed ?? 0,
					reserved: usage?.reserved ?? 0,
					creditsAvailable: (credit?.balance ?? 0) - (credit?.reserved ?? 0),
					quantity,
				});
				if (!draw.ok) {
					// A concurrent replay may have reserved the last available unit.
					const raced = await dao.findReservationByKey(
						input.orgId,
						input.idempotencyKey,
					);
					if (raced) return raced;
					throw aiQuota(plan);
				}
				const reservation = await reserve({
					...input,
					periodKey,
					quantity,
					meterHold: draw.meterHold,
					creditsHold: draw.creditsHold,
				});
				if (reservation) return reservation;
				if (policy.mode !== "hybrid") throw aiQuota(plan);
			}
			throw new ApiError(
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"Quota balances changed concurrently, retry",
			);
		},

		/**
		 * Gauge check for storage. Independent mode compares the live stock with
		 * the included bytes. Pooled and hybrid modes reserve credits for the
		 * billable delta; the pending-upload row remains the byte hold.
		 */
		authorizeStorage: async (input: {
			orgId: string;
			currentBytes: number;
			incomingBytes: number;
			idempotencyKey: string;
			actor?: QuotaActor;
		}): Promise<QuotaReservationRow | null> => {
			const previous = await dao.findReservationByKey(
				input.orgId,
				input.idempotencyKey,
			);
			if (previous) return previous;
			const { policy } = await resolvePolicy(input.orgId, "storage.bytes");
			const current = Math.max(0, Math.trunc(input.currentBytes));
			const incoming = Math.max(0, Math.trunc(input.incomingBytes));
			const projected = current + incoming;
			if (policy.mode === "independent") {
				if (policy.included >= 0 && projected > policy.included) {
					throw storageQuota();
				}
				return null;
			}
			const credits = Math.max(
				0,
				creditsForQuantity(
					billableBytes(projected, policy),
					policy.creditRate,
				) -
					creditsForQuantity(billableBytes(current, policy), policy.creditRate),
			);
			if (credits <= 0) return null;
			const reservation = await reserve({
				orgId: input.orgId,
				meter: "storage.bytes",
				periodKey: periodKeyFor("storage.bytes", now()),
				quantity: incoming,
				meterHold: 0,
				creditsHold: credits,
				idempotencyKey: input.idempotencyKey,
				actor: input.actor,
			});
			if (!reservation) throw storageQuota();
			return reservation;
		},

		settleWithOutcome,

		settle: async (input: {
			orgId: string;
			idempotencyKey: string;
			actualQuantity: number;
			/** Charge the whole hold. Storage uses this because the hold is a credit delta, not the byte count. */
			consumeAll?: boolean;
			aiUsage?: {
				userId: string;
				inputTokens: number;
				outputTokens: number;
				toolCalls: number;
			};
		}): Promise<void> => {
			await settleWithOutcome(input);
		},

		/**
		 * Prepares atomic settlement statements for a held reservation so
		 * callers (e.g. attachment registration) can commit the hold settle in
		 * the same `runBatch` as the business row insert.
		 */
		prepareSettleHoldStatements: (
			orgId: string,
			idempotencyKey: string,
		): Promise<SettleHoldBuilder | null> =>
			dao.prepareSettleHoldStatements(orgId, idempotencyKey),

		releaseWithOutcome: async (input: {
			orgId: string;
			idempotencyKey: string;
		}): Promise<boolean> => {
			const reservation = await dao.findReservationByKey(
				input.orgId,
				input.idempotencyKey,
			);
			if (reservation?.status !== "held") return false;
			return finalize(reservation, {
				status: "released",
				settled: null,
				meterUsed: 0,
				creditsUsed: 0,
				sourceType: "release",
				quantity: reservation.meterHeld,
				creditsDelta: 0,
			});
		},

		release: async (input: {
			orgId: string;
			idempotencyKey: string;
		}): Promise<void> => {
			const reservation = await dao.findReservationByKey(
				input.orgId,
				input.idempotencyKey,
			);
			if (reservation?.status !== "held") return;
			await finalize(reservation, {
				status: "released",
				settled: null,
				meterUsed: 0,
				creditsUsed: 0,
				sourceType: "release",
				quantity: reservation.meterHeld,
				creditsDelta: 0,
			});
		},

		/**
		 * Moves the shared pool when a storage gauge changes outside a hold,
		 * including the refund written when an object is deleted.
		 */
		reconcileGauge: async (input: {
			orgId: string;
			previousBytes: number;
			nextBytes: number;
			sourceId: string;
			actor?: QuotaActor;
		}): Promise<void> => {
			const { policy } = await resolvePolicy(input.orgId, "storage.bytes");
			if (policy.mode === "independent") return;
			const previous = Math.max(0, Math.trunc(input.previousBytes));
			const next = Math.max(0, Math.trunc(input.nextBytes));
			const before = creditsForQuantity(
				billableBytes(previous, policy),
				policy.creditRate,
			);
			const after = creditsForQuantity(
				billableBytes(next, policy),
				policy.creditRate,
			);
			const delta = after - before;
			if (delta === 0) return;
			const idempotencyKey = `gauge:${input.sourceId}:${previous}:${next}`;
			const applied = await dao.applyCreditChange({
				orgId: input.orgId,
				meter: "storage.bytes",
				quantity: next - previous,
				creditsDelta: -delta,
				actorType: input.actor?.actorType ?? null,
				actorId: input.actor?.actorId ?? null,
				sourceType: delta > 0 ? "gauge_charge" : "gauge_refund",
				sourceId: input.sourceId,
				dimensions: null,
				idempotencyKey,
				periodKey: periodKeyFor("storage.bytes", now()),
			});
			if (!applied) throw storageQuota();
		},

		adjustCredits: async (input: {
			orgId: string;
			amount: number;
			reason: string;
			idempotencyKey: string;
			actor: QuotaActor;
		}) => {
			const applied = await dao.applyCreditChange(
				{
					orgId: input.orgId,
					meter: "credit",
					quantity: input.amount,
					creditsDelta: input.amount,
					actorType: input.actor.actorType,
					actorId: input.actor.actorId ?? null,
					sourceType: "adjustment",
					sourceId: input.reason.slice(0, 200),
					dimensions: { reason: input.reason },
					idempotencyKey: input.idempotencyKey,
					periodKey: null,
				},
				audit?.prepare({
					orgId: input.orgId,
					actorType: input.actor.actorType,
					actorId: input.actor.actorId,
					action: "quota.adjusted",
					targetType: "credit_pool",
					targetId: input.orgId,
					after: { amount: input.amount, reason: input.reason },
				}),
			);
			if (!applied)
				throw new ApiError(
					ApiErrorCode.BILLING_ERROR,
					"Credit balance cannot go below the amount already reserved",
				);
			return dao.readCreditBalance(input.orgId);
		},

		setPolicy: async (input: {
			orgId: string;
			meter: MeterId;
			policy: MeterPolicy;
			actor: QuotaActor;
		}) => {
			const previous = await dao.findPolicy(input.orgId, input.meter);
			const auditRow = audit?.prepare({
				orgId: input.orgId,
				actorType: input.actor.actorType,
				actorId: input.actor.actorId,
				action: "quota.policy_changed",
				targetType: "quota_policy",
				targetId: input.meter,
				before: previous
					? {
							mode: previous.mode,
							included: previous.included,
							creditRate: previous.creditRate,
						}
					: null,
				after: { ...input.policy },
			});
			await dao.upsertPolicy(
				{
					orgId: input.orgId,
					meter: input.meter,
					mode: input.policy.mode,
					included: input.policy.included,
					creditRate: input.policy.creditRate,
					updatedBy: input.actor.actorId ?? null,
				},
				auditRow,
			);
		},
	};
};

export type QuotaReservationMeta = {
	id: string;
	status: string;
};

type LocalQuotaService = ReturnType<typeof createQuotaService>;

export type QuotaService = Omit<
	LocalQuotaService,
	| "authorize"
	| "authorizeStorage"
	| "prepareSettleHoldStatements"
	| "releaseWithOutcome"
> & {
	prepareSettleHoldStatements?: LocalQuotaService["prepareSettleHoldStatements"];
	releaseWithOutcome?: LocalQuotaService["releaseWithOutcome"];
	authorize: (input: {
		orgId: string;
		meter: MeterId;
		quantity: number;
		idempotencyKey: string;
		actor?: QuotaActor;
		dimensions?: QuotaDimensions;
	}) => Promise<QuotaReservationMeta>;
	authorizeStorage: (input: {
		orgId: string;
		currentBytes: number;
		incomingBytes: number;
		idempotencyKey: string;
		actor?: QuotaActor;
	}) => Promise<unknown>;
};
