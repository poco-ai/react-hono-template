// Bindings and declared vars in cloudflare.config.ts come from the generated
// .cloudflare/types/index.d.ts; this file adds optional runtime vars and
// secrets set per environment that are not declared directly in the config.
interface AppEnv {
	BETTER_AUTH_SECRET?: string;
	BETTER_AUTH_URL?: string;
	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
	GOOGLE_CLIENT_ID?: string;
	GOOGLE_CLIENT_SECRET?: string;
	RESEND_API_KEY?: string;
	EMAIL_FROM?: string;
	TURNSTILE_SITE_KEY?: string;
	TURNSTILE_SECRET_KEY?: string;
	/** Local-only: log reset links and OTP codes instead of sending email. */
	AUTH_ALLOW_INSECURE_LOGGING?: string;
	/** Auth mode: `"local"` (default) or `"remote"` SSO client mode. */
	AUTH_MODE?: string;
	AUTH_REMOTE_ISSUER_URL?: string;
	AUTH_REMOTE_DISCOVERY_URL?: string;
	AUTH_REMOTE_CLIENT_ID?: string;
	AUTH_REMOTE_CLIENT_SECRET?: string;
	AUTH_REMOTE_PROVIDER_ID?: string;
	AUTH_REMOTE_PROVIDER_NAME?: string;
	AUTH_REMOTE_ACCOUNT_URL?: string;
	AUTH_REMOTE_SCOPES?: string;
	AUTH_REMOTE_ALLOW_LOCAL_LOGIN?: string;
	/** Opt-in self-serve bootstrap: the first registered user becomes admin. */
	ALLOW_FIRST_USER_ADMIN?: string;
	/** Local-only billing mock; never enable in production. */
	BILLING_MOCK_MODE?: string;
	/** Hub-side Bearer service token for `/internal/billing/*` (min 24 chars). */
	INTERNAL_SERVICE_TOKEN?: string;
	/** Billing mode: `"local"` (default) or `"remote"` hub-enforced quotas. */
	BILLING_MODE?: string;
	BILLING_REMOTE_URL?: string;
	BILLING_REMOTE_TOKEN?: string;
	BILLING_REMOTE_TIMEOUT_MS?: string;
	S3_ACCESS_KEY_ID?: string;
	S3_SECRET_ACCESS_KEY?: string;
	S3_PUBLIC_BASE_URL?: string;
	S3_SIGNING_ENDPOINT?: string;
	PUBLIC_API_URL?: string;
	STRIPE_SECRET_KEY?: string;
	STRIPE_PRICE_ID?: string;
	STRIPE_WEBHOOK_SECRET?: string;
	AI_ENABLED?: string;
	MCP_ENABLED?: string;
	AI_PROVIDER?: string;
	AI_BASE_URL?: string;
	AI_API_KEY?: string;
	AI_MODEL?: string;
	AI_MODEL_ALLOWLIST?: string;
	AI_MAX_STEPS?: string;
	AI_MAX_OUTPUT_TOKENS?: string;
	APP_WEB_URL?: string;
	TRUSTED_ORIGINS?: string;
	MCP_RESOURCE?: string;
	MCP_LOGIN_PAGE?: string;
	MCP_CONSENT_PAGE?: string;
	MCP_DCR_ENABLED?: string;
	OAUTH_PROVIDER_ENABLED?: string;
	OAUTH_LOGIN_PAGE?: string;
	OAUTH_CONSENT_PAGE?: string;
	OAUTH_DCR_ENABLED?: string;
	OAUTH_SCOPES?: string;
	POSTHOG_ENABLED?: string;
	POSTHOG_API_KEY?: string;
	POSTHOG_HOST?: string;
	POSTHOG_PERSONAL_API_KEY?: string;
	POSTHOG_API_SAMPLE_RATE?: string;
	POSTHOG_SLOW_REQUEST_MS?: string;
	POSTHOG_API_HOST?: string;
	POSTHOG_PROJECT_ID?: string;
	POSTHOG_ENDPOINT_KEY?: string;
	POSTHOG_DASHBOARD_ID?: string;
	POSTHOG_SEND_PII?: string;
	OPS_SETTINGS_KEY?: string;
	OPS_SETTINGS_PREVIOUS_KEY?: string;
	OPS_SETTINGS_DISABLED?: string;
	OPS_ALERTS_ENABLED?: string;
	OPS_ALERTS_ENV?: string;
	OPS_ALERTS_TIMEZONE?: string;
	OPS_ALERTS_POSTHOG_TOKEN?: string;
	OPS_ALERTS_POSTHOG_IDS?: string;
	OPS_ALERTS_FEISHU_URL?: string;
	OPS_ALERTS_FEISHU_SECRET?: string;
	OPS_ALERTS_WECOM_URL?: string;
	OPS_ALERTS_DISCORD_URL?: string;
	OPS_ALERTS_TELEGRAM_TOKEN?: string;
	OPS_ALERTS_TELEGRAM_CHAT_ID?: string;
	SUPPORT_VIEW_ENABLED?: string;
	LOG_LEVEL?: string;
}

declare global {
	// Hono bindings and module-scope `env` from "cloudflare:workers" resolve
	// to two different generated interfaces; extend both from one shape.
	interface Env extends AppEnv {}
	namespace Cloudflare {
		interface Env extends AppEnv {}
	}
}

export {};
