import { MIN_CACHE_TTL_SECONDS } from "../kv/json-cache";
import type { CacheSetOptions, CacheStore } from "../kv/types";
import { logger } from "../logger";

type CacheEntry = {
	value: unknown;
	expiresAt: number | null;
};

const DEFAULT_MAX_ENTRIES = 1000;

/** Bounded in-memory cache store for single-instance deployments without Redis. */
export const createMemoryCache = (
	maxEntries = DEFAULT_MAX_ENTRIES,
	options?: { minTtlSeconds?: number },
): CacheStore => {
	const minTtlSeconds = options?.minTtlSeconds ?? MIN_CACHE_TTL_SECONDS;
	const store = new Map<string, CacheEntry>();

	const isExpired = (entry: CacheEntry, now: number) =>
		entry.expiresAt !== null && now >= entry.expiresAt;

	const prune = (now: number) => {
		for (const [key, entry] of store) {
			if (isExpired(entry, now)) store.delete(key);
		}
		while (store.size >= maxEntries) {
			const oldest = store.keys().next();
			if (oldest.done) break;
			store.delete(oldest.value);
		}
	};

	return {
		get: async <T>(key: string) => {
			const entry = store.get(key);
			if (!entry) return null;
			if (isExpired(entry, Date.now())) {
				store.delete(key);
				return null;
			}
			// Refresh insertion order for LRU eviction.
			store.delete(key);
			store.set(key, entry);
			return structuredClone(entry.value) as T;
		},
		set: async <T>(key: string, value: T, options?: CacheSetOptions) => {
			if (maxEntries <= 0 || value === undefined) return false;
			let expiresAt: number | null = null;
			if (options?.ttlSeconds !== undefined) {
				if (!Number.isFinite(options.ttlSeconds)) {
					logger.warn("invalid ttlSeconds", { component: "cache:memory", key });
					return false;
				}
				if (options.ttlSeconds <= 0) {
					store.delete(key);
					return true;
				}
				const ttlSeconds = Math.max(options.ttlSeconds, minTtlSeconds);
				expiresAt = Date.now() + ttlSeconds * 1000;
			}

			let cloned: unknown;
			try {
				cloned = structuredClone(value);
			} catch (error) {
				logger.warn("clone failed", {
					component: "cache:memory",
					key,
					err: error,
				});
				return false;
			}

			if (!store.has(key) && store.size >= maxEntries) {
				prune(Date.now());
			}
			store.delete(key);
			store.set(key, { value: cloned, expiresAt });
			return true;
		},
		delete: async (key: string) => {
			store.delete(key);
			return true;
		},
	};
};
