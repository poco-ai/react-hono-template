import type { AiRateLimitersPort } from "../ports/platform";
import type { PlanRateLimiters, RateLimiter } from "../rate-limit";

const noopRateLimiter: RateLimiter = {
	limit: async () => ({ success: true }),
};

/** Permissive rate limiters for single-instance deployments without Redis. */
export const createNoopRateLimiters = (): {
	api: PlanRateLimiters;
	ai: AiRateLimitersPort;
} => ({
	api: { free: noopRateLimiter, pro: noopRateLimiter },
	ai: { free: noopRateLimiter, pro: noopRateLimiter },
});
