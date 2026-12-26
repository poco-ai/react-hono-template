import { PLANS } from "@workspace/shared";
import type { AiRateLimitersPort } from "../ports/platform";
import {
	type PlanRateLimiters,
	RATE_LIMIT_WINDOW_MS,
	type RateLimiter,
} from "../rate-limit";
import type { RedisLike } from "./client";

const FIXED_WINDOW_INCR = `
	local count = redis.call('INCR', KEYS[1])
	if count == 1 or redis.call('PTTL', KEYS[1]) == -1 then
		redis.call('PEXPIRE', KEYS[1], ARGV[1])
	end
	return count
`;

/** Fixed window counter. The limit lives in `PLANS`, not in a binding. */
export const createRedisRateLimiter = (
	redis: Pick<RedisLike, "eval">,
	limit: number,
	namespace: string,
	windowMs = RATE_LIMIT_WINDOW_MS,
): RateLimiter => ({
	limit: async ({ key }) => {
		const bucket = `rl:${namespace}:${Math.floor(Date.now() / windowMs)}:${key}`;
		const count = Number(
			await redis.eval(FIXED_WINDOW_INCR, 1, bucket, windowMs),
		);
		return { success: count <= limit };
	},
});

export const createPlanRateLimiters = (
	redis: Pick<RedisLike, "eval">,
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
