import {
	ApiError,
	ApiErrorCode,
	defaultMeterPolicy,
	type MeterId,
	type MeterPolicy,
	type PlanName,
} from "@workspace/shared";
import type {
	QuotaUsageRecord,
	QuotaUsageSink,
} from "../../../core/lib/ports/quota";
import {
	REMOTE_BILLING_FORBIDDEN_MESSAGE,
	type RemoteBillingClient,
} from "../../../core/lib/remote-billing";
import type { QuotaService } from "./quota.service";

const remoteManagedError = () =>
	new ApiError(ApiErrorCode.FORBIDDEN, REMOTE_BILLING_FORBIDDEN_MESSAGE);

/**
 * QuotaService implementation backed by a central billing hub's
 * `/internal/billing/*` endpoints when `BILLING_MODE=remote`.
 *
 * Local admin mutations (`adjustCredits`, `setPolicy`) fail closed with 403.
 * `settleWithOutcome` / `settle` run local `usageSinks` strictly when the hub
 * reports `won: true`, so replayed settles never double-count AI daily usage.
 */
export const createRemoteQuotaService = ({
	client,
	usageSinks = [],
}: {
	client: RemoteBillingClient;
	usageSinks?: QuotaUsageSink[];
}): QuotaService => {
	const settleWithOutcome: QuotaService["settleWithOutcome"] = async (
		input,
	) => {
		const result = await client.settle(input);
		if (!result.won) return false;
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
		resolvePolicy: async (
			orgId: string,
			meter: MeterId,
		): Promise<{ plan: PlanName; policy: MeterPolicy }> => {
			const entitlements = await client.getEntitlements(orgId);
			const entry = entitlements.quota.meters.find((m) => m.meter === meter);
			if (!entry) {
				return {
					plan: entitlements.plan,
					policy: defaultMeterPolicy(entitlements.plan, meter),
				};
			}
			return {
				plan: entitlements.plan,
				policy: {
					mode: entry.mode,
					included: entry.included,
					creditRate: entry.creditRate,
				},
			};
		},

		overview: (orgId: string, storageBytes?: number) =>
			client.overview(orgId, storageBytes),

		authorize: async (input) => {
			const result = await client.authorize(input);
			return { id: result.id, status: result.status };
		},

		authorizeStorage: async (input) => {
			const result = await client.authorizeStorage(input);
			return result.reserved ? result : null;
		},

		settleWithOutcome,

		settle: async (input) => {
			await settleWithOutcome(input);
		},

		release: async (input) => {
			await client.release(input);
		},

		reconcileGauge: async (input) => {
			await client.reconcileGauge(input);
		},

		adjustCredits: async () => {
			throw remoteManagedError();
		},

		setPolicy: async () => {
			throw remoteManagedError();
		},
	};
};
