import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import Redis from "ioredis";
import { createRedisCache } from "../src/core/lib/redis/cache";
import { createRedisRateLimiter } from "../src/core/lib/redis/rate-limit";
import { withRedisLock } from "../src/core/lib/redis/scheduler";
import {
	createRedisWebhookQueue,
	drainWebhookQueue,
	startWebhookLoop,
} from "../src/core/lib/redis/webhook-queue";
import type { WebhookDeliveryService } from "../src/features/webhooks/services/webhook-delivery.service";

class MemoryRedis {
	private strings = new Map<string, { value: string; expiresAt?: number }>();
	private live(key: string) {
		const row = this.strings.get(key);
		if (!row) return null;
		if (row.expiresAt !== undefined && row.expiresAt <= Date.now()) {
			this.strings.delete(key);
			return null;
		}
		return row;
	}

	async get(key: string) {
		return this.live(key)?.value ?? null;
	}

	async set(
		key: string,
		value: string,
		mode?: "PX" | "EX",
		ttl?: number,
		condition?: "NX",
	) {
		if (condition === "NX" && this.live(key)) return null;
		let expiresAt: number | undefined;
		if (mode === "PX" && ttl !== undefined) expiresAt = Date.now() + ttl;
		if (mode === "EX" && ttl !== undefined) expiresAt = Date.now() + ttl * 1000;
		this.strings.set(key, { value, expiresAt });
		return "OK" as const;
	}

	async del(key: string) {
		return this.strings.delete(key) ? 1 : 0;
	}

	async incr(key: string) {
		const next = Number(this.live(key)?.value ?? "0") + 1;
		const existing = this.strings.get(key);
		this.strings.set(key, {
			value: String(next),
			expiresAt: existing?.expiresAt,
		});
		return next;
	}

	async pexpire(key: string, ttlMs: number) {
		const row = this.live(key);
		if (!row) return 0;
		row.expiresAt = Date.now() + ttlMs;
		return 1;
	}

	async eval(_script: string, _keyCount: number, key: string, ttlMs: number) {
		const count = await this.incr(key);
		const row = this.live(key);
		if (count === 1 || row?.expiresAt === undefined) {
			await this.pexpire(key, ttlMs);
		}
		return count;
	}
}

test("redis cache round-trips json through the shared store", async () => {
	const cache = createRedisCache(new MemoryRedis());
	assert.equal(
		await cache.set("config:global", { theme: "dark" }, { ttlSeconds: 10 }),
		true,
	);
	assert.deepEqual(await cache.get("config:global"), { theme: "dark" });
	assert.equal(await cache.delete("config:global"), true);
	assert.equal(await cache.get("config:global"), null);
});

test("redis rate limiter closes the window after the plan limit", async () => {
	const limiter = createRedisRateLimiter(new MemoryRedis(), 2, "api:test");
	assert.equal((await limiter.limit({ key: "one" })).success, true);
	assert.equal((await limiter.limit({ key: "one" })).success, true);
	assert.equal((await limiter.limit({ key: "one" })).success, false);
	assert.equal((await limiter.limit({ key: "two" })).success, true);
});

test("redis lock is held until the ttl expires", async () => {
	const redis = new MemoryRedis();
	let runs = 0;
	assert.equal(
		await withRedisLock(redis, 60_000, async () => {
			runs += 1;
		}),
		true,
	);
	assert.equal(
		await withRedisLock(redis, 60_000, async () => {
			runs += 1;
		}),
		false,
	);
	assert.equal(runs, 1);
});

const redisUrl = process.env.REDIS_URL;
const queueRedis = (t: { after: (fn: () => Promise<void>) => void }) => {
	if (!redisUrl)
		throw new Error("REDIS_URL is required for queue integration tests");
	const redis = new Redis(redisUrl, {
		keyPrefix: `queue-test:${crypto.randomUUID()}:`,
	});
	t.after(async () => {
		try {
			await redis.del("webhook:ready", "webhook:processing", "webhook:delayed");
		} finally {
			await redis.quit();
		}
	});
	return redis;
};

test("webhook jobs are consumed from the redis list", {
	skip: !redisUrl,
}, async (t) => {
	const redis = queueRedis(t);
	const queue = createRedisWebhookQueue(redis);
	const seen: string[] = [];
	const deliveries = {
		deliverFromQueue: async (deliveryId: string) => {
			seen.push(deliveryId);
			return "success" as const;
		},
	} as unknown as WebhookDeliveryService;
	await queue.send({ deliveryId: "del-1" });
	assert.equal(await drainWebhookQueue(redis, deliveries), 1);
	assert.deepEqual(seen, ["del-1"]);
	assert.equal(await drainWebhookQueue(redis, deliveries), 0);
});

test("webhook polling avoids overlapping drains and finishes the active delivery on stop", {
	skip: !redisUrl,
}, async (t) => {
	const redis = queueRedis(t);
	const queue = createRedisWebhookQueue(redis);
	const seen: string[] = [];
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const deliveries = {
		deliverFromQueue: async (deliveryId: string) => {
			seen.push(deliveryId);
			if (deliveryId === "del-1") {
				started.resolve();
				await release.promise;
			}
			return "success" as const;
		},
	} as unknown as WebhookDeliveryService;
	await queue.send({ deliveryId: "del-1" });
	await queue.send({ deliveryId: "del-2" });
	const stop = startWebhookLoop(redis, deliveries, 1);
	try {
		await started.promise;
		await delay(20);
		assert.deepEqual(seen, ["del-1"]);

		let stopped = false;
		const stopping = stop().then(() => {
			stopped = true;
		});
		await delay(0);
		assert.equal(stopped, false);
		release.resolve();
		await stopping;
		assert.deepEqual(seen, ["del-1"]);
		assert.deepEqual(await redis.hgetall("webhook:processing"), {});
		assert.equal(await drainWebhookQueue(redis, deliveries), 1);
		assert.deepEqual(seen, ["del-1", "del-2"]);
	} finally {
		release.resolve();
		await stop();
	}
});

test("an expired processing lease survives restart and retries only once", {
	skip: !redisUrl,
}, async (t) => {
	const redis = queueRedis(t);
	const deliveryId = "interrupted";
	await redis.hset(
		"webhook:processing",
		deliveryId,
		JSON.stringify({ deliveryId, attempts: 1, claimedAt: 0 }),
	);
	const seen: number[] = [];
	const target = {
		deliverFromQueue: async (_id: string, attempt: number) => {
			seen.push(attempt);
			return attempt === 2 ? "failed" : "success";
		},
	};
	await Promise.all([
		drainWebhookQueue(redis, target),
		drainWebhookQueue(redis, target),
	]);
	assert.deepEqual(seen, [2]);
	const delayed = await redis.zrange("webhook:delayed", 0, -1);
	assert.equal(delayed.length, 1);
	await redis.zadd("webhook:delayed", 0, delayed[0]);
	await drainWebhookQueue(redis, target);
	assert.deepEqual(seen, [2, 3]);
	assert.equal(await redis.hlen("webhook:processing"), 0);
});
