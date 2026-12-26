import assert from "node:assert/strict";
import { test } from "node:test";
import { PLANS } from "@workspace/shared";
import cloudflareConfig from "../cloudflare.config";
import {
	WEBHOOK_MAX_ATTEMPTS,
	WEBHOOK_RETRY_DELAY_MS,
} from "../src/core/lib/ports/webhooks";
import { RATE_LIMIT_WINDOW_MS } from "../src/core/lib/rate-limit";
import { SCHEDULED_INTERVAL_MS } from "../src/core/lib/redis/scheduler";

type EnvEntry = {
	type?: string;
	value?: unknown;
	simple?: { limit?: number; period?: number };
};
const workerEnv: Record<string, EnvEntry | undefined> =
	cloudflareConfig.worker?.env ?? {};

const textBindingValue = (name: string): unknown => {
	const entry = workerEnv[name];
	if (entry?.type === "text" || entry?.type === "json") return entry.value;
	return undefined;
};

const isEnabledValue = (value: unknown) => value === true || value === "true";

test("production worker config never enables local-only shortcuts", () => {
	for (const name of [
		"BILLING_MOCK_MODE",
		"AUTH_ALLOW_INSECURE_LOGGING",
		"ALLOW_FIRST_USER_ADMIN",
		"MCP_DCR_ENABLED",
		"OAUTH_DCR_ENABLED",
	]) {
		assert.equal(
			isEnabledValue(textBindingValue(name)),
			false,
			`${name} must stay disabled in the deployed worker config`,
		);
	}
});

test("the local-only guard catches string and boolean true", () => {
	assert.equal(isEnabledValue("true"), true);
	assert.equal(isEnabledValue(true), true);
	assert.equal(isEnabledValue(false), false);
	assert.equal(isEnabledValue("false"), false);
});

const optionalRateLimitFor = (name: string) => {
	const entry = workerEnv[name];
	if (entry?.type !== "rate-limit") {
		return undefined;
	}
	return entry.simple;
};

const rateLimitFor = (name: string) => {
	const value = optionalRateLimitFor(name);
	assert.ok(
		value?.limit !== undefined,
		`missing ${name} in cloudflare.config.ts`,
	);
	return value;
};

test("cloudflare rate limits stay aligned with PLANS", () => {
	assert.equal(
		rateLimitFor("RATE_LIMITER_FREE").limit,
		PLANS.free.apiRateLimit,
	);
	assert.equal(rateLimitFor("RATE_LIMITER_PRO").limit, PLANS.pro.apiRateLimit);
	const aiLimiters = optionalRateLimitFor("RATE_LIMITER_AI_FREE") !== undefined;
	if (aiLimiters) {
		assert.equal(
			rateLimitFor("RATE_LIMITER_AI_FREE").limit,
			PLANS.free.aiRequestsPerMinute,
		);
		assert.equal(
			rateLimitFor("RATE_LIMITER_AI_PRO").limit,
			PLANS.pro.aiRequestsPerMinute,
		);
	}
	for (const name of [
		"RATE_LIMITER_FREE",
		"RATE_LIMITER_PRO",
		...(aiLimiters ? ["RATE_LIMITER_AI_FREE", "RATE_LIMITER_AI_PRO"] : []),
	]) {
		const simple = rateLimitFor(name);
		assert.ok(simple.period !== undefined, `missing period for ${name}`);
		assert.equal(simple.period * 1000, RATE_LIMIT_WINDOW_MS);
	}
});

test("webhook retry and cron interval match the worker config", () => {
	const triggers: ReadonlyArray<{
		type?: string;
		maxRetries?: number;
		retryDelay?: number;
		schedule?: string;
	}> = cloudflareConfig.worker?.triggers ?? [];
	// A trimmed preset may not deploy the queue consumer or binding at all.
	const consumer = triggers.find((entry) => entry.type === "queue");
	if (consumer || workerEnv.WEBHOOK_QUEUE) {
		assert.ok(
			consumer,
			"WEBHOOK_QUEUE binding requires a queue trigger in cloudflare.config.ts",
		);
		assert.ok(
			workerEnv.WEBHOOK_QUEUE,
			"queue trigger requires a WEBHOOK_QUEUE binding in cloudflare.config.ts",
		);
		assert.equal(consumer.maxRetries, 2);
		assert.ok(consumer.retryDelay !== undefined);
		assert.equal(consumer.retryDelay * 1000, WEBHOOK_RETRY_DELAY_MS);
	}
	assert.equal(WEBHOOK_MAX_ATTEMPTS, 3);
	const hasCron = triggers.some(
		(entry) => entry.type === "scheduled" && entry.schedule === "*/15 * * * *",
	);
	assert.ok(hasCron);
	assert.equal(SCHEDULED_INTERVAL_MS, 15 * 60 * 1000);
});
