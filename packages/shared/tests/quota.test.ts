import assert from "node:assert/strict";
import { test } from "node:test";
import {
	adjustCreditsSchema,
	billableBytes,
	creditsForQuantity,
	defaultMeterPolicy,
	GAUGE_PERIOD_KEY,
	isMeterId,
	isQuotaMode,
	monthPeriodKey,
	periodKeyFor,
	planDraw,
	updateQuotaPolicySchema,
} from "../src/quota";

test("period keys and meter guards", () => {
	assert.equal(isMeterId("ai.tokens"), true);
	assert.equal(isMeterId("storage.bytes"), true);
	assert.equal(isMeterId("other"), false);
	assert.equal(isQuotaMode("independent"), true);
	assert.equal(isQuotaMode("pooled"), true);
	assert.equal(isQuotaMode("hybrid"), true);
	assert.equal(isQuotaMode("invalid"), false);

	const date = new Date("2026-03-01T00:00:00.000Z");
	assert.equal(monthPeriodKey(date), "2026-03");
	assert.equal(periodKeyFor("ai.tokens", date), "2026-03");
	assert.equal(periodKeyFor("storage.bytes", date), GAUGE_PERIOD_KEY);

	assert.equal(defaultMeterPolicy("free", "ai.tokens").mode, "independent");
	assert.equal(defaultMeterPolicy("pro", "storage.bytes").mode, "independent");
});

test("creditsForQuantity rounds up and returns 0 on non-positive inputs", () => {
	assert.equal(creditsForQuantity(0, 1000), 0);
	assert.equal(creditsForQuantity(-5, 1000), 0);
	assert.equal(creditsForQuantity(500, 0), 0);
	assert.equal(creditsForQuantity(1000, 1000), 1);
	assert.equal(creditsForQuantity(1001, 1000), 2);
});

test("billableBytes honors independent, pooled, hybrid, and unlimited policies", () => {
	assert.equal(
		billableBytes(5000, { mode: "independent", included: 100, creditRate: 10 }),
		0,
	);
	assert.equal(
		billableBytes(5000, { mode: "pooled", included: 100, creditRate: 10 }),
		5000,
	);
	assert.equal(
		billableBytes(5000, { mode: "hybrid", included: 1000, creditRate: 10 }),
		4000,
	);
	assert.equal(
		billableBytes(500, { mode: "hybrid", included: 1000, creditRate: 10 }),
		0,
	);
	assert.equal(
		billableBytes(5000, { mode: "hybrid", included: -1, creditRate: 10 }),
		0,
	);
	assert.equal(
		billableBytes(-50, { mode: "pooled", included: 0, creditRate: 10 }),
		0,
	);
});

test("planDraw splits usage across included balance and credit pool", () => {
	assert.deepEqual(
		planDraw({
			mode: "independent",
			included: 100,
			creditRate: 10,
			consumed: 40,
			reserved: 10,
			creditsAvailable: 99,
			quantity: 50,
		}),
		{ ok: true, meterHold: 50, creditsHold: 0 },
	);
	assert.deepEqual(
		planDraw({
			mode: "independent",
			included: 100,
			creditRate: 10,
			consumed: 40,
			reserved: 11,
			creditsAvailable: 99,
			quantity: 50,
		}),
		{ ok: false },
	);
	assert.deepEqual(
		planDraw({
			mode: "pooled",
			included: 100,
			creditRate: 100,
			consumed: 0,
			reserved: 0,
			creditsAvailable: 2,
			quantity: 150,
		}),
		{ ok: true, meterHold: 0, creditsHold: 2 },
	);
	assert.deepEqual(
		planDraw({
			mode: "pooled",
			included: 100,
			creditRate: 0,
			consumed: 0,
			reserved: 0,
			creditsAvailable: 100,
			quantity: 10,
		}),
		{ ok: false },
	);
	assert.deepEqual(
		planDraw({
			mode: "hybrid",
			included: 100,
			creditRate: 10,
			consumed: 80,
			reserved: 0,
			creditsAvailable: 3,
			quantity: 45,
		}),
		{ ok: true, meterHold: 20, creditsHold: 3 },
	);
	assert.deepEqual(
		planDraw({
			mode: "hybrid",
			included: 100,
			creditRate: 10,
			consumed: 80,
			reserved: 0,
			creditsAvailable: 2,
			quantity: 45,
		}),
		{ ok: false },
	);
	assert.deepEqual(
		planDraw({
			mode: "hybrid",
			included: -1,
			creditRate: 10,
			consumed: 1_000_000,
			reserved: 0,
			creditsAvailable: 0,
			quantity: 500,
		}),
		{ ok: true, meterHold: 500, creditsHold: 0 },
	);
	assert.deepEqual(
		planDraw({
			mode: "independent",
			included: 0,
			creditRate: 10,
			consumed: 0,
			reserved: 0,
			creditsAvailable: 0,
			quantity: 0,
		}),
		{ ok: true, meterHold: 0, creditsHold: 0 },
	);
});

test("quota schemas enforce integer safe bounds and non-zero credit adjustments", () => {
	assert.equal(
		updateQuotaPolicySchema.safeParse({
			meter: "ai.tokens",
			mode: "hybrid",
			included: -1,
			creditRate: 1000,
		}).success,
		true,
	);
	assert.equal(
		updateQuotaPolicySchema.safeParse({
			meter: "ai.tokens",
			mode: "hybrid",
			included: Number.MAX_SAFE_INTEGER + 1,
			creditRate: 1000,
		}).success,
		false,
	);
	assert.equal(
		updateQuotaPolicySchema.safeParse({
			meter: "ai.tokens",
			mode: "hybrid",
			included: 100,
			creditRate: 0,
		}).success,
		false,
	);
	assert.equal(
		adjustCreditsSchema.safeParse({ amount: 0, reason: "noop" }).success,
		false,
	);
	assert.equal(
		adjustCreditsSchema.safeParse({
			amount: -100,
			reason: "correction",
			idempotencyKey: "key-12345678",
		}).success,
		true,
	);
	assert.equal(
		adjustCreditsSchema.safeParse({
			amount: 10,
			reason: "short key",
			idempotencyKey: "short",
		}).success,
		false,
	);
	assert.equal(
		adjustCreditsSchema.safeParse({
			amount: Number.MAX_SAFE_INTEGER + 1,
			reason: "overflow",
		}).success,
		false,
	);
});
