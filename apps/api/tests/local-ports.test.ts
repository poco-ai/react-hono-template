import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createMemoryCache } from "../src/core/lib/local/cache";
import {
	createBoundedRateLimiter,
	createBoundedRateLimiters,
} from "../src/core/lib/local/rate-limit";
import { startLocalScheduledLoop } from "../src/core/lib/local/scheduler";
import { platformFromProcess } from "../src/core/platform/server";

test("createMemoryCache supports get/set/delete, TTL expiry, and structuredClone isolation", async () => {
	const cache = createMemoryCache();
	const original = { nested: { count: 1 } };

	assert.equal(await cache.get("missing"), null);
	assert.equal(await cache.set("item", original), true);

	// Mutating the caller's object or the returned copy must not mutate cache state.
	original.nested.count = 99;
	const firstRead = await cache.get<typeof original>("item");
	assert.deepEqual(firstRead, { nested: { count: 1 } });
	assert.ok(firstRead);
	firstRead.nested.count = 42;
	assert.deepEqual(await cache.get("item"), { nested: { count: 1 } });

	assert.equal(await cache.delete("item"), true);
	assert.equal(await cache.get("item"), null);

	await cache.set("clamped-ttl", { ok: true }, { ttlSeconds: 0.02 });
	await delay(30);
	assert.deepEqual(await cache.get("clamped-ttl"), { ok: true });

	const shortCache = createMemoryCache(10, { minTtlSeconds: 0 });
	await shortCache.set("expiring", { ok: true }, { ttlSeconds: 0.02 });
	assert.deepEqual(await shortCache.get("expiring"), { ok: true });
	await delay(30);
	assert.equal(await shortCache.get("expiring"), null);

	await cache.set("immediate-expiry", { ok: true }, { ttlSeconds: 0 });
	assert.equal(await cache.get("immediate-expiry"), null);

	assert.equal(await cache.set("undef", undefined), false);
	assert.equal(await cache.get("undef"), null);
	assert.equal(
		await cache.set("bad-ttl", "v", { ttlSeconds: Number.NaN }),
		false,
	);
	assert.equal(await cache.set("fn", (() => {}) as unknown), false);

	const bounded = createMemoryCache(2);
	await bounded.set("a", 1);
	await bounded.set("b", 2);
	// Touch "a" so "b" becomes oldest and is evicted when "c" is inserted.
	assert.equal(await bounded.get("a"), 1);
	await bounded.set("c", 3);
	assert.equal(await bounded.get("a"), 1);
	assert.equal(await bounded.get("b"), null);
	assert.equal(await bounded.get("c"), 3);
});

test("createBoundedRateLimiters enforces fixed-window limits and bounds memory", async () => {
	const limiters = createBoundedRateLimiters();
	assert.ok(limiters.api.free);
	assert.ok(limiters.api.pro);
	assert.ok(limiters.ai.free);
	assert.ok(limiters.ai.pro);
	assert.deepEqual(await limiters.api.free.limit({ key: "k" }), {
		success: true,
	});

	const tiny = createBoundedRateLimiter(2, 50, 2);
	assert.deepEqual(await tiny.limit({ key: "a" }), { success: true });
	assert.deepEqual(await tiny.limit({ key: "a" }), { success: true });
	assert.deepEqual(await tiny.limit({ key: "a" }), { success: false });
	assert.deepEqual(await tiny.limit({ key: "b" }), { success: true });
	// Inserting "c" evicts oldest key "a" so capacity stays bounded at 2.
	assert.deepEqual(await tiny.limit({ key: "c" }), { success: true });
	assert.deepEqual(await tiny.limit({ key: "a" }), { success: true });
	await delay(60);
	assert.deepEqual(await tiny.limit({ key: "b" }), { success: true });
});

test("startLocalScheduledLoop prevents overlapping runs", async () => {
	let active = 0;
	let maxConcurrent = 0;
	let runs = 0;
	const firstStarted = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();

	const stop = startLocalScheduledLoop(async () => {
		runs += 1;
		active += 1;
		maxConcurrent = Math.max(maxConcurrent, active);
		if (runs === 1) {
			firstStarted.resolve();
			await release.promise;
		}
		active -= 1;
	}, 5);

	try {
		await firstStarted.promise;
		await delay(30);
		assert.equal(runs, 1);
		assert.equal(maxConcurrent, 1);

		release.resolve();
		await delay(20);
		assert.ok(runs >= 2);
		assert.equal(maxConcurrent, 1);
	} finally {
		release.resolve();
		await stop();
	}
});

test("platformFromProcess wires single-instance sqlite runtime without REDIS_URL", async () => {
	const runtime = platformFromProcess({
		SQL_DIALECT: "sqlite",
		DATABASE_URL: ":memory:",
		BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
	});
	try {
		assert.equal(runtime.redis, null);
		assert.equal(runtime.platform.dialect, "sqlite");
		assert.equal(runtime.platform.webhookQueue, null);
		const stop = runtime.startBackground({
			runScheduled: async () => {},
		});
		await stop();
	} finally {
		await runtime.close();
	}
});

test("platformFromProcess wires single-instance postgres runtime without REDIS_URL", async () => {
	// Deliberately do not call setSqlDialect("postgres") so process-global
	// dialect stays "sqlite" for the rest of the test suite.
	const runtime = platformFromProcess({
		SQL_DIALECT: "postgres",
		DATABASE_URL: "postgres://app:app@127.0.0.1:5432/app",
		BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
	});
	try {
		assert.equal(runtime.redis, null);
		assert.equal(runtime.platform.dialect, "postgres");
		assert.equal(runtime.platform.webhookQueue, null);
	} finally {
		await runtime.close();
	}
});
