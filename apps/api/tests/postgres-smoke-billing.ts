import assert from "node:assert/strict";
import { PLANS } from "@workspace/shared";
import type { BillingDao } from "../src/features/billing/dao/billing.dao";
import type { QuotaService } from "../src/features/billing/services/quota.service";

export async function verifyBilling(
	quota: QuotaService,
	billing: BillingDao,
	orgId: string,
) {
	const request = {
		orgId,
		meter: "ai.tokens" as const,
		quantity: PLANS.free.aiMonthlyTokens,
		idempotencyKey: "replay",
	};
	const [first, replay] = await Promise.all([
		quota.authorize(request),
		quota.authorize(request),
	]);
	assert.equal(first.id, replay.id);
	await quota.release(request);
	const rivals = await Promise.allSettled(
		["a", "b"].map((idempotencyKey) =>
			quota.authorize({ ...request, idempotencyKey }),
		),
	);
	assert.equal(
		rivals.filter((result) => result.status === "fulfilled").length,
		1,
	);
	const change = {
		orgId,
		amount: 5,
		reason: "smoke",
		idempotencyKey: "grant",
		actor: { actorType: "system" as const },
	};
	await Promise.all([quota.adjustCredits(change), quota.adjustCredits(change)]);
	assert.equal((await quota.overview(orgId)).credits.balance, 5);
	const receipt = {
		eventId: `evt-${orgId}`,
		orgId,
		subscriptionId: "smoke",
		revision: 1,
	};
	assert.equal(await billing.applyStripeEvent(receipt, { plan: "pro" }), true);
	assert.equal(
		await billing.applyStripeEvent(
			{ ...receipt, eventId: `other-${orgId}` },
			{ plan: "free" },
		),
		false,
	);
	assert.equal((await billing.findByOrg(orgId)).plan, "pro");
}
