import { lookup } from "node:dns/promises";
import { resolveServerDialect, type SqlDialect } from "../../db/dialect";
import { openPostgresDatabase } from "../../db/postgres";
import { openSqliteDatabase } from "../../db/sqlite";
import { createMemoryCache } from "../lib/local/cache";
import { createBoundedRateLimiters } from "../lib/local/rate-limit";
import { startLocalScheduledLoop } from "../lib/local/scheduler";
import { logger } from "../lib/logger";
import type { PlatformEnv } from "../lib/ports/platform";
import type { WebhookDeliveryQueueTarget } from "../lib/ports/webhooks";
import { createRedisCache } from "../lib/redis/cache";
import { createRedisClient, type RedisLike } from "../lib/redis/client";
import { createPlanRateLimiters } from "../lib/redis/rate-limit";
import { startScheduledLoop } from "../lib/redis/scheduler";
import {
	createRedisWebhookQueue,
	startWebhookLoop,
} from "../lib/redis/webhook-queue";
import {
	featurePlatform,
	type PlatformContributor,
	sharedPlatformConfig,
	validatePlatformSecurity,
} from "./shared";
import type { AppPlatform } from "./types";

type ServerEnv = Record<string, string | undefined>;

const required = (env: ServerEnv, name: string) => {
	const value = env[name]?.trim();
	if (!value) {
		throw new Error(`${name} is required to start the Bun server`);
	}
	return value;
};

export type ServerBackgroundTargets = {
	webhookDelivery?: WebhookDeliveryQueueTarget;
	runScheduled: () => Promise<void>;
};

export type ServerRuntime = {
	platform: AppPlatform;
	redis: RedisLike | null;
	startBackground: (targets: ServerBackgroundTargets) => () => Promise<void>;
	close: () => Promise<void>;
};

const openServerDatabase = (dialect: SqlDialect, env: ServerEnv) =>
	dialect === "sqlite"
		? openSqliteDatabase(env.DATABASE_URL)
		: openPostgresDatabase(required(env, "DATABASE_URL"));

const createServerInfra = (env: ServerEnv) => {
	const redisUrl = env.REDIS_URL?.trim();
	if (redisUrl) {
		const redis = createRedisClient(redisUrl);
		const limiters = createPlanRateLimiters(redis);
		return {
			redis,
			cache: createRedisCache(redis),
			webhookQueue: createRedisWebhookQueue(redis),
			aiRateLimiters: limiters.ai,
			apiRateLimiters: limiters.api,
			startBackground: (targets: ServerBackgroundTargets) => {
				const stopWebhook = targets.webhookDelivery
					? startWebhookLoop(redis, targets.webhookDelivery)
					: async () => {};
				const stopCron = startScheduledLoop(redis, targets.runScheduled);
				return async () => {
					await Promise.all([stopWebhook(), stopCron()]);
				};
			},
			close: () => redis.quit(),
		};
	}

	logger.info(
		"REDIS_URL not set — running in single-instance mode (in-memory cache, in-memory rate limiting, in-process webhooks)",
		{ component: "server" },
	);
	const limiters = createBoundedRateLimiters();
	return {
		redis: null,
		cache: createMemoryCache(),
		webhookQueue: null,
		aiRateLimiters: limiters.ai,
		apiRateLimiters: limiters.api,
		startBackground: (targets: ServerBackgroundTargets) =>
			startLocalScheduledLoop(targets.runScheduled),
		close: async () => {},
	};
};

/**
 * Process environment → platform. Call only after `setSqlDialect(dialect)`
 * matches `SQL_DIALECT`.
 */
export const platformFromProcess = (
	env: ServerEnv,
	modules: readonly PlatformContributor[] = [],
): ServerRuntime => {
	const dialect = resolveServerDialect(env.SQL_DIALECT);
	const authSecret = required(env, "BETTER_AUTH_SECRET");
	const platformEnv = env as unknown as PlatformEnv;
	validatePlatformSecurity(platformEnv, authSecret);
	const contributed = featurePlatform(platformEnv, modules);
	const sharedConfig = sharedPlatformConfig(platformEnv);
	const resolveWebhookHost = async (hostname: string): Promise<string[]> => {
		const records = await lookup(hostname, { all: true, verbatim: true });
		return records.map((record) => record.address);
	};

	const database = openServerDatabase(dialect, env);
	let infra: ReturnType<typeof createServerInfra>;
	try {
		infra = createServerInfra(env);
	} catch (error) {
		void database.close().catch(() => {});
		throw error;
	}

	return {
		redis: infra.redis,
		startBackground: infra.startBackground,
		platform: {
			runtime: "server",
			dialect,
			db: database.db,
			cache: infra.cache,
			...contributed,
			// Self-host delivery either goes through the Redis queue loop or falls
			// back to in-process dispatch when `webhookQueue` is null.
			webhookQueue: infra.webhookQueue,
			aiRateLimiters: infra.aiRateLimiters,
			apiRateLimiters: infra.apiRateLimiters,
			resolveWebhookHost,
			readinessCheck: async () => {
				const checks: Record<string, boolean> = {};
				try {
					await database.ping();
					checks.db = true;
				} catch (error) {
					logger.error("database readiness check failed", {
						component: "readiness",
						err: error,
					});
					checks.db = false;
				}
				if (infra.redis) {
					try {
						if (infra.redis.ping) {
							const reply = await infra.redis.ping();
							checks.redis = reply.toUpperCase() === "PONG";
						} else {
							await infra.redis.get("healthz:ping");
							checks.redis = true;
						}
					} catch (error) {
						logger.error("redis readiness check failed", {
							component: "readiness",
							err: error,
						});
						checks.redis = false;
					}
				}
				return checks;
			},
			authSecret,
			...sharedConfig,
		},
		close: async () => {
			let firstError: unknown;
			try {
				await infra.close();
			} catch (error) {
				firstError = error;
			}
			try {
				await database.close();
			} catch (error) {
				firstError ??= error;
			}
			if (firstError !== undefined) {
				throw firstError;
			}
		},
	};
};
