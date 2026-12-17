import { SCHEDULED_INTERVAL_MS, startIntervalLoop } from "../scheduler";
import type { RedisLike } from "./client";

const LOCK_KEY = "cron:scheduled";

export { SCHEDULED_INTERVAL_MS };

/**
 * Holds the lock until `ttlMs` expires so another replica cannot run the same
 * 15-minute pass. The lock is not released early.
 */
export const withRedisLock = async (
	redis: Pick<RedisLike, "set">,
	ttlMs: number,
	fn: () => Promise<void>,
): Promise<boolean> => {
	const acquired = await redis.set(LOCK_KEY, "1", "PX", ttlMs, "NX");
	if (acquired !== "OK") return false;
	await fn();
	return true;
};

export const startScheduledLoop = (
	redis: Pick<RedisLike, "set">,
	run: () => Promise<void>,
	intervalMs = SCHEDULED_INTERVAL_MS,
): (() => Promise<void>) =>
	startIntervalLoop(async () => {
		await withRedisLock(redis, Math.max(intervalMs - 1000, 1000), run);
	}, intervalMs);
