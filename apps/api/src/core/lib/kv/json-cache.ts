import { logger } from "../logger";
import type { CacheGetOptions, CacheSetOptions, CacheStore } from "./types";

const DEFAULT_CACHE_TTL_SECONDS = 60;
export const MIN_CACHE_TTL_SECONDS = 30;

/** One TTL policy for KV's edge cache, Redis `EX`, and in-memory cache. Values below 30s are raised. */
export const clampCacheTtl = (
	seconds: number | undefined,
	fallback = DEFAULT_CACHE_TTL_SECONDS,
) => Math.max(seconds ?? fallback, MIN_CACHE_TTL_SECONDS);

export type JsonCacheIo = {
	label: string;
	read: (key: string, cacheTtlSeconds: number) => Promise<unknown>;
	write: (key: string, json: string, ttlSeconds?: number) => Promise<void>;
	remove: (key: string) => Promise<void>;
};

const parseStored = <T>(raw: unknown): T | null => {
	if (raw == null) return null;
	if (typeof raw === "string") return JSON.parse(raw) as T;
	return raw as T;
};

/**
 * JSON get/set/delete shared by KV and Redis. The backend only moves bytes;
 * parsing, the 30s minimum TTL and best-effort failures live here.
 */
export const createJsonCache = (io: JsonCacheIo): CacheStore => ({
	get: async <T>(key: string, options?: CacheGetOptions) => {
		try {
			const raw = await io.read(key, clampCacheTtl(options?.cacheTtl));
			return parseStored<T>(raw);
		} catch (error) {
			logger.warn("cache get failed", { component: io.label, key, err: error });
			return null;
		}
	},

	set: async <T>(key: string, value: T, options?: CacheSetOptions) => {
		try {
			const ttl = options?.ttlSeconds;
			if (ttl !== undefined) {
				if (!Number.isFinite(ttl)) {
					logger.warn("invalid ttlSeconds", { component: io.label, key });
					return false;
				}
				if (ttl <= 0) {
					await io.remove(key);
					return true;
				}
			}
			await io.write(
				key,
				JSON.stringify(value),
				ttl === undefined ? undefined : clampCacheTtl(ttl, ttl),
			);
			return true;
		} catch (error) {
			logger.warn("cache set failed", { component: io.label, key, err: error });
			return false;
		}
	},

	delete: async (key: string) => {
		try {
			await io.remove(key);
			return true;
		} catch (error) {
			logger.warn("cache delete failed", {
				component: io.label,
				key,
				err: error,
			});
			return false;
		}
	},
});
