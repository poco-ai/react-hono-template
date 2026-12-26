import Redis from "ioredis";
import { logger } from "../logger";

/**
 * Structural Redis surface used by cache, rate limits and the webhook queue.
 * Tests can pass an in-memory fake; production uses ioredis.
 */
export type RedisLike = {
	get(key: string): Promise<string | null>;
	set(
		key: string,
		value: string,
		expiryMode: "PX",
		ttlMs: number,
		condition: "NX",
	): Promise<"OK" | null>;
	set(
		key: string,
		value: string,
		expiryMode: "EX",
		ttlSeconds: number,
	): Promise<"OK" | null>;
	set(key: string, value: string): Promise<"OK" | null>;
	del(key: string): Promise<number>;
	incr(key: string): Promise<number>;
	pexpire(key: string, ttlMs: number): Promise<number>;
	lpush(key: string, value: string): Promise<number>;
	ltrim(key: string, start: number, stop: number): Promise<unknown>;
	eval(
		script: string,
		keyCount: number,
		...args: (string | number)[]
	): Promise<unknown>;
	hgetall(key: string): Promise<Record<string, string>>;
	hdel(key: string, field: string): Promise<number>;
	ping?: () => Promise<string>;
	quit(): Promise<unknown>;
};

export const createRedisClient = (url: string): RedisLike => {
	const client = new Redis(url, {
		maxRetriesPerRequest: 2,
		enableReadyCheck: true,
	});
	client.on("error", (err) => {
		logger.warn("redis error", { component: "redis", err });
	});
	return client as unknown as RedisLike;
};
