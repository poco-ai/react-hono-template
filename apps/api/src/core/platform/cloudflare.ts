import { drizzle } from "drizzle-orm/d1";
import { authRelations } from "../../db/auth-schema";
import { createKvCache } from "../lib/kv/cache";
import { logger } from "../lib/logger";
import type { PlatformEnv } from "../lib/ports/platform";
import {
	featurePlatform,
	type PlatformContributor,
	sharedPlatformConfig,
	validatePlatformSecurity,
} from "./shared";
import type { AppPlatform } from "./types";

/** Worker bindings → platform. This is the only Cloudflare-shaped adapter. */
export const platformFromBindings = (
	env: Env,
	modules: readonly PlatformContributor[] = [],
): AppPlatform => {
	const platformEnv = env as unknown as PlatformEnv;
	validatePlatformSecurity(platformEnv, env.BETTER_AUTH_SECRET);
	const authSecret = env.BETTER_AUTH_SECRET;
	if (!authSecret) {
		throw new Error("BETTER_AUTH_SECRET is required");
	}
	const db = drizzle(env.DB, { relations: authRelations });

	return {
		runtime: "cloudflare",
		dialect: "sqlite",
		db,
		cache: createKvCache(env.KV),
		apiRateLimiters: {
			free: env.RATE_LIMITER_FREE,
			pro: env.RATE_LIMITER_PRO,
		},
		readinessCheck: async () => {
			try {
				await env.DB.prepare("SELECT 1").first();
				return { db: true };
			} catch (error) {
				logger.error("d1 readiness check failed", {
					component: "readiness",
					err: error,
				});
				return { db: false };
			}
		},
		authSecret,
		...featurePlatform(platformEnv, modules),
		...sharedPlatformConfig(platformEnv),
	};
};
