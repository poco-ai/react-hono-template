import { composeModules } from "./core/compose";
import type { CacheStore } from "./core/lib/kv/types";
import type {
	AiProviderConfigPort,
	AiRateLimitersPort,
	AnalyticsEnvConfigPort,
	McpEnvConfigPort,
	OauthProviderEnvConfigPort,
	OpsAlertsEnvConfigPort,
	OpsSettingsEnvConfigPort,
	StorageAdapter,
	StripeSetupPort,
	SupportViewEnvConfigPort,
	WebhookJobQueuePort,
} from "./core/lib/ports/platform";
import type { PlanRateLimiters } from "./core/lib/rate-limit";
import type { ResolvedBillingModeConfig } from "./core/lib/remote-billing";
import type { Database } from "./db/types";
import { FEATURE_MODULES } from "./manifest";

export type { PlanRateLimiters, RateLimiter } from "./core/lib/rate-limit";

/**
 * Thin facade over the module composition (Phase 2b): the service graph is
 * assembled by `composeModules` from the feature modules listed in
 * `src/manifest.ts`. Kept as an export so existing consumers (tests, the
 * public API sub-app, MCP endpoint) keep their `Dependencies` typing.
 */
export const createDependencies = ({
	db,
	storage,
	cache,
	stripeSetup,
	billingMockEnabled,
	billingMode,
	webhookQueue = null,
	aiConfig = {},
	aiRateLimiters,
	apiRateLimiters,
	appWebUrl = "http://localhost:5173",
	resolvePublicApiUrl = (requestUrl: string) => new URL(requestUrl).origin,
	allowFirstUserAdmin = false,
	mcpEnv,
	oauthProviderEnv,
	analyticsConfig,
	supportViewEnv,
	opsAlertsEnv,
	opsSettingsEnv,
	runtime,
}: {
	db: Database;
	storage: StorageAdapter | null;
	cache: CacheStore;
	stripeSetup: StripeSetupPort;
	billingMockEnabled: boolean;
	billingMode?: ResolvedBillingModeConfig;
	webhookQueue?: WebhookJobQueuePort | null;
	aiConfig?: AiProviderConfigPort;
	aiRateLimiters?: AiRateLimitersPort;
	apiRateLimiters?: PlanRateLimiters;
	appWebUrl?: string;
	resolvePublicApiUrl?: (requestUrl: string) => string;
	allowFirstUserAdmin?: boolean;
	mcpEnv?: McpEnvConfigPort;
	oauthProviderEnv?: OauthProviderEnvConfigPort;
	analyticsConfig?: AnalyticsEnvConfigPort;
	supportViewEnv?: SupportViewEnvConfigPort;
	opsAlertsEnv?: OpsAlertsEnvConfigPort;
	opsSettingsEnv?: OpsSettingsEnvConfigPort;
	runtime?: "cloudflare" | "server";
}) =>
	composeModules(
		{
			db,
			storage,
			cache,
			stripeSetup,
			billingMockEnabled,
			billingMode,
			webhookQueue,
			aiConfig,
			aiRateLimiters,
			apiRateLimiters,
			appWebUrl,
			resolvePublicApiUrl,
			allowFirstUserAdmin,
			mcpEnv,
			oauthProviderEnv,
			analyticsConfig,
			supportViewEnv,
			opsAlertsEnv,
			opsSettingsEnv,
			runtime,
		},
		FEATURE_MODULES,
	).dependencies;

export type Dependencies = ReturnType<typeof createDependencies>;
