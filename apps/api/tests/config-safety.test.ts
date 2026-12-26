import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PLANS } from "@workspace/shared";
import {
	WEBHOOK_MAX_ATTEMPTS,
	WEBHOOK_RETRY_DELAY_MS,
} from "../src/core/lib/ports/webhooks";
import { RATE_LIMIT_WINDOW_MS } from "../src/core/lib/rate-limit";
import { SCHEDULED_INTERVAL_MS } from "../src/core/lib/redis/scheduler";

const wranglerRaw = readFileSync(
	fileURLToPath(new URL("../wrangler.jsonc", import.meta.url).href),
	"utf8",
);
type WranglerConfig = {
	vars?: Record<string, unknown>;
	ratelimits?: Array<{
		name: string;
		simple?: { limit?: number; period?: number };
	}>;
	queues?: {
		consumers?: Array<{ max_retries?: number; retry_delay?: number }>;
	};
	triggers?: { crons?: string[] };
};
const parseJsonc = (
	globalThis as unknown as {
		Bun: { JSONC: { parse: (text: string) => unknown } };
	}
).Bun.JSONC.parse;
const wranglerConfig = parseJsonc(wranglerRaw) as WranglerConfig;

const isEnabledValue = (value: unknown) => value === true || value === "true";

test("production worker config never enables local-only shortcuts", () => {
	const vars = wranglerConfig.vars ?? {};
	for (const name of [
		"BILLING_MOCK_MODE",
		"AUTH_ALLOW_INSECURE_LOGGING",
		"ALLOW_FIRST_USER_ADMIN",
		"MCP_DCR_ENABLED",
		"OAUTH_DCR_ENABLED",
	]) {
		assert.equal(
			isEnabledValue(vars[name]),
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

const optionalRateLimitFor = (name: string) =>
	wranglerConfig.ratelimits?.find((entry) => entry.name === name)?.simple;

const rateLimitFor = (name: string) => {
	const value = optionalRateLimitFor(name);
	assert.ok(value?.limit !== undefined, `missing ${name} in wrangler.jsonc`);
	return value;
};

test("wrangler rate limits stay aligned with PLANS", () => {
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
	// A trimmed preset may not deploy the queue consumer at all.
	const consumer = wranglerConfig.queues?.consumers?.[0];
	if (consumer) {
		assert.equal(consumer.max_retries, 2);
		assert.ok(consumer.retry_delay !== undefined);
		assert.equal(consumer.retry_delay * 1000, WEBHOOK_RETRY_DELAY_MS);
	}
	assert.equal(WEBHOOK_MAX_ATTEMPTS, 3);
	assert.ok(wranglerConfig.triggers?.crons?.includes("*/15 * * * *"));
	assert.equal(SCHEDULED_INTERVAL_MS, 15 * 60 * 1000);
});
