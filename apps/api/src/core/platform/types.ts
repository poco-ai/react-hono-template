import type { SqlDialect } from "../../db/dialect";
import type { Database } from "../../db/types";
import type { EmailDeliveryConfig } from "../lib/email";
import type { CacheStore } from "../lib/kv/types";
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
} from "../lib/ports/platform";
import type { PlanRateLimiters } from "../lib/rate-limit";
import type { ResolvedAuthModeConfig } from "../lib/remote-auth";
import type { ResolvedBillingModeConfig } from "../lib/remote-billing";
import type { SocialProvidersConfig } from "../lib/social-providers";
import type { TurnstileConfig } from "../lib/turnstile";

/**
 * Everything the Hono app needs, already constructed. `createApp` does not
 * read Worker bindings or `process.env`.
 *
 * Feature-owned slots use the structural port types from
 * `core/lib/ports/platform.ts`: a trimmed preset simply leaves the defaults
 * (`null` storage/queue, disabled Stripe, empty AI/MCP env) in place, and only
 * enabled modules contribute real implementations.
 */
export type AppPlatform = {
	runtime?: "cloudflare" | "server";
	dialect: SqlDialect;
	db: Database;
	cache: CacheStore;
	storage: StorageAdapter | null;
	webhookQueue: WebhookJobQueuePort | null;
	stripeSetup: StripeSetupPort;
	billingMockEnabled: boolean;
	billingMode?: ResolvedBillingModeConfig;
	aiConfig: AiProviderConfigPort;
	aiRateLimiters?: AiRateLimitersPort;
	apiRateLimiters?: PlanRateLimiters;
	appWebUrl: string;
	resolvePublicApiUrl: (requestUrl: string) => string;
	trustedOrigins: string[];
	social: SocialProvidersConfig;
	authMode?: ResolvedAuthModeConfig;
	turnstile?: TurnstileConfig;
	mcpEnv: McpEnvConfigPort;
	oauthProviderEnv: OauthProviderEnvConfigPort;
	analyticsConfig?: AnalyticsEnvConfigPort;
	supportViewEnv?: SupportViewEnvConfigPort;
	opsAlertsEnv?: OpsAlertsEnvConfigPort;
	opsSettingsEnv?: OpsSettingsEnvConfigPort;
	authSecret: string;
	authBaseURL?: string;
	email?: EmailDeliveryConfig;
	allowFirstUserAdmin: boolean;
	allowInsecureLogging: boolean;
	trustProxyHeaders?: boolean;
	posthogSendPii?: boolean;
	resolveWebhookHost?: (hostname: string) => Promise<string[]>;
	/** Optional lightweight dependency probe invoked by `GET /readyz`. */
	readinessCheck?: () => Promise<Record<string, boolean>>;
};
