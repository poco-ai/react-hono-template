import { PLANS } from "@workspace/shared";
import type { AiRateLimitersPort } from "../ports/platform";
import {
	type PlanRateLimiters,
	RATE_LIMIT_WINDOW_MS,
	type RateLimiter,
} from "../rate-limit";

const DEFAULT_MAX_ENTRIES = 10_000;

type BucketEntry = {
	count: number;
	expiresAt: number;
};

/**
 * Bounded in-memory fixed-window rate limiter for single-instance Bun servers
 * without Redis. Sweeps expired buckets when approaching capacity and evicts
 * oldest entries if still full so memory stays bounded.
 */
export const createBoundedRateLimiter = (
	limit: number,
	windowMs = RATE_LIMIT_WINDOW_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
): RateLimiter => {
	const buckets = new Map<string, BucketEntry>();

	const sweepExpired = (now: number) => {
		for (const [key, entry] of buckets) {
			if (entry.expiresAt <= now) {
				buckets.delete(key);
			}
		}
	};

	return {
		limit: async ({ key }) => {
			const now = Date.now();
			const existing = buckets.get(key);
			if (existing && existing.expiresAt > now) {
				existing.count += 1;
				return { success: existing.count <= limit };
			}
			if (existing) {
				buckets.delete(key);
			}
			if (buckets.size >= maxEntries) {
				sweepExpired(now);
			}
			while (buckets.size >= maxEntries) {
				const oldestKey = buckets.keys().next().value;
				if (oldestKey === undefined) break;
				buckets.delete(oldestKey);
			}
			buckets.set(key, { count: 1, expiresAt: now + windowMs });
			return { success: limit >= 1 };
		},
	};
};

/** Bounded in-memory rate limiters aligned with `PLANS` for Redis-free servers. */
export const createBoundedRateLimiters = (
	maxEntries = DEFAULT_MAX_ENTRIES,
): {
	api: PlanRateLimiters;
	ai: AiRateLimitersPort;
} => ({
	api: {
		free: createBoundedRateLimiter(
			PLANS.free.apiRateLimit,
			RATE_LIMIT_WINDOW_MS,
			maxEntries,
		),
		pro: createBoundedRateLimiter(
			PLANS.pro.apiRateLimit,
			RATE_LIMIT_WINDOW_MS,
			maxEntries,
		),
	},
	ai: {
		free: createBoundedRateLimiter(
			PLANS.free.aiRequestsPerMinute,
			RATE_LIMIT_WINDOW_MS,
			maxEntries,
		),
		pro: createBoundedRateLimiter(
			PLANS.pro.aiRequestsPerMinute,
			RATE_LIMIT_WINDOW_MS,
			maxEntries,
		),
	},
});
