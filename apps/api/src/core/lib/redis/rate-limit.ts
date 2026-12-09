import { PLANS } from "@workspace/shared";
import type { AiRateLimitersPort } from "../ports/platform";
import {
	type PlanRateLimiters,
	RATE_LIMIT_WINDOW_MS,
	type RateLimiter,
} from "../rate-limit";
import type { RedisLike } from "./client";

/** Fixed window counter. The limit lives in `PLANS`, not in a binding. */
export const createRedisRateLimiter = (
	redis: Pick<RedisLike, "incr" | "pexpire">,
	limit: number,
	namespace: string,
	windowMs = RATE_LIMIT_WINDOW_MS,
): RateLimiter => ({
	limit: async ({ key }) => {
		const bucket = `rl:${namespace}:${Math.floor(Date.now() / windowMs)}:${key}`;
		const count = await redis.incr(bucket);
		if (count === 1) {
			await redis.pexpire(bucket, windowMs);
		}
		return { success: count <= limit };
	},
});

export const createPlanRateLimiters = (
	redis: Pick<RedisLike, "incr" | "pexpire">,
): { api: PlanRateLimiters; ai: AiRateLimitersPort } => ({
	api: {
		free: createRedisRateLimiter(redis, PLANS.free.apiRateLimit, "api:free"),
		pro: createRedisRateLimiter(redis, PLANS.pro.apiRateLimit, "api:pro"),
	},
	ai: {
		free: createRedisRateLimiter(
			redis,
			PLANS.free.aiRequestsPerMinute,
			"ai:free",
		),
		pro: createRedisRateLimiter(redis, PLANS.pro.aiRequestsPerMinute, "ai:pro"),
	},
});
