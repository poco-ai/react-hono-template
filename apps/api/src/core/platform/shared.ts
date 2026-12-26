import type { EmailDeliveryConfig } from "../lib/email";
import type { FeaturePlatformPieces, PlatformEnv } from "../lib/ports/platform";
import { type RemoteAuthEnv, resolveAuthModeConfig } from "../lib/remote-auth";
import {
	type BillingModeEnv,
	resolveBillingModeConfig,
} from "../lib/remote-billing";
import type { SocialProvidersConfig } from "../lib/social-providers";
import { s3ClientFromConfig } from "../lib/storage/s3-client";
import type { TurnstileConfig } from "../lib/turnstile";
import {
	isNonLoopbackOrigin,
	parseAuthBaseUrl,
	resolveTrustedOrigins,
} from "./origins";
import type { AppPlatform } from "./types";

/**
 * Env fields both the Worker bindings and the Bun process already share.
 * Runtime-specific pieces (database, cache, queue, rate limiters) stay in
 * the adapters. Feature slices read the same object through their
 * `FeatureModule.platform` contribution.
 */
export type SharedEnv = {
	STRIPE_SECRET_KEY?: string;
	STRIPE_PRICE_ID?: string;
	STRIPE_WEBHOOK_SECRET?: string;
	BILLING_MOCK_MODE?: string;
	AI_ENABLED?: string;
	AI_PROVIDER?: string;
	AI_BASE_URL?: string;
	AI_API_KEY?: string;
	AI_MODEL?: string;
	AI_MODEL_ALLOWLIST?: string;
	AI_MAX_STEPS?: string;
	AI_MAX_OUTPUT_TOKENS?: string;
	APP_WEB_URL?: string;
	PUBLIC_API_URL?: string;
	BETTER_AUTH_URL?: string;
	TRUSTED_ORIGINS?: string;
	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
	GOOGLE_CLIENT_ID?: string;
	GOOGLE_CLIENT_SECRET?: string;
	MCP_ENABLED?: string;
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
	RESEND_API_KEY?: string;
	EMAIL_FROM?: string;
	TURNSTILE_SITE_KEY?: string;
	TURNSTILE_SECRET_KEY?: string;
	ALLOW_FIRST_USER_ADMIN?: string;
	AUTH_ALLOW_INSECURE_LOGGING?: string;
	TRUST_PROXY_HEADERS?: string;
	POSTHOG_SEND_PII?: string;
} & RemoteAuthEnv &
	BillingModeEnv &
	PlatformEnv;

export const MIN_AUTH_SECRET_LENGTH = 32;

const KNOWN_PLACEHOLDER_SECRETS = new Set([
	"change-me-to-a-long-random-string",
	"replace-with-a-long-random-string",
	"change-me",
	"changeme",
	"your-secret-here",
	"secret",
	"dev-secret",
	"test-secret",
]);

const PRODUCTION_BANNED_TRUE_FLAGS = [
	"BILLING_MOCK_MODE",
	"ALLOW_FIRST_USER_ADMIN",
	"AUTH_ALLOW_INSECURE_LOGGING",
	"MCP_DCR_ENABLED",
	"OAUTH_DCR_ENABLED",
] as const;

/** Shared fail-closed startup check invoked by both Worker and Bun adapters. */
export const validatePlatformSecurity = (
	env: SharedEnv,
	authSecret: string | undefined,
): void => {
	const trimmed = authSecret?.trim() ?? "";
	if (!trimmed) {
		throw new Error("BETTER_AUTH_SECRET is required");
	}
	if (trimmed.length < MIN_AUTH_SECRET_LENGTH) {
		throw new Error(
			`BETTER_AUTH_SECRET must be at least ${MIN_AUTH_SECRET_LENGTH} characters long`,
		);
	}
	if (KNOWN_PLACEHOLDER_SECRETS.has(trimmed.toLowerCase())) {
		throw new Error("BETTER_AUTH_SECRET must not be a placeholder value");
	}
	const { malformed } = parseAuthBaseUrl(env.BETTER_AUTH_URL);
	if (malformed) {
		throw new Error("BETTER_AUTH_URL must be a valid http:// or https:// URL");
	}
	if (isNonLoopbackOrigin(env.BETTER_AUTH_URL)) {
		for (const flag of PRODUCTION_BANNED_TRUE_FLAGS) {
			if (env[flag]?.trim().toLowerCase() === "true") {
				throw new Error(
					`${flag} must not be enabled when BETTER_AUTH_URL is a non-loopback origin`,
				);
			}
		}
	}
};

export type SharedPlatformConfig = Pick<
	AppPlatform,
	| "billingMockEnabled"
	| "billingMode"
	| "appWebUrl"
	| "resolvePublicApiUrl"
	| "trustedOrigins"
	| "social"
	| "authMode"
	| "turnstile"
	| "authBaseURL"
	| "email"
	| "allowFirstUserAdmin"
	| "allowInsecureLogging"
	| "trustProxyHeaders"
	| "posthogSendPii"
>;

const trimOrigin = (value: string | undefined) => {
	const trimmed = value?.trim();
	return trimmed ? trimmed.replace(/\/+$/, "") : "";
};

const socialFrom = (env: SharedEnv): SocialProvidersConfig => ({
	github: {
		clientId: env.GITHUB_CLIENT_ID ?? "",
		clientSecret: env.GITHUB_CLIENT_SECRET ?? "",
	},
	google: {
		clientId: env.GOOGLE_CLIENT_ID ?? "",
		clientSecret: env.GOOGLE_CLIENT_SECRET ?? "",
	},
});

const emailFrom = (env: SharedEnv): EmailDeliveryConfig => ({
	resendApiKey: env.RESEND_API_KEY,
	from: env.EMAIL_FROM,
});

const turnstileFrom = (env: SharedEnv): TurnstileConfig => ({
	siteKey: env.TURNSTILE_SITE_KEY,
	secretKey: env.TURNSTILE_SECRET_KEY,
});

/**
 * Core-only env resolution. Storage defaults to `s3ClientFromConfig(env)` in
 * `featurePlatform`; Stripe, AI and MCP pieces are contributed by their feature
 * modules (`FeatureModule.platform`).
 */
export const sharedPlatformConfig = (env: SharedEnv): SharedPlatformConfig => {
	const appWebUrl = env.APP_WEB_URL?.trim() || "http://localhost:5173";
	return {
		billingMockEnabled: env.BILLING_MOCK_MODE === "true",
		billingMode: resolveBillingModeConfig(env),
		appWebUrl,
		resolvePublicApiUrl: (requestUrl) => {
			const configured = trimOrigin(env.PUBLIC_API_URL || env.BETTER_AUTH_URL);
			if (configured) return configured;
			return new URL(requestUrl).origin;
		},
		trustedOrigins: resolveTrustedOrigins(
			env.TRUSTED_ORIGINS,
			env.BETTER_AUTH_URL,
		),
		social: socialFrom(env),
		authMode: resolveAuthModeConfig(env),
		turnstile: turnstileFrom(env),
		authBaseURL: env.BETTER_AUTH_URL,
		email: emailFrom(env),
		allowFirstUserAdmin: env.ALLOW_FIRST_USER_ADMIN === "true",
		allowInsecureLogging: env.AUTH_ALLOW_INSECURE_LOGGING === "true",
		trustProxyHeaders: env.TRUST_PROXY_HEADERS === "true",
		posthogSendPii: env.POSTHOG_SEND_PII === "true",
	};
};

export type PlatformContributor = {
	id: string;
	platform?(env: PlatformEnv): FeaturePlatformPieces;
};

/** Folds the enabled feature modules' platform contributions over defaults. */
export const featurePlatform = (
	env: SharedEnv,
	modules: readonly PlatformContributor[],
): Required<FeaturePlatformPieces> => {
	const pieces: FeaturePlatformPieces = {};
	for (const module of modules) {
		Object.assign(pieces, module.platform?.(env) ?? {});
	}
	return {
		aiRateLimiters: pieces.aiRateLimiters ?? {},
		storage:
			pieces.storage !== undefined ? pieces.storage : s3ClientFromConfig(env),
		webhookQueue: pieces.webhookQueue ?? null,
		stripeSetup: pieces.stripeSetup ?? { status: "disabled", context: null },
		aiConfig: pieces.aiConfig ?? {},
		mcpEnv: pieces.mcpEnv ?? {},
		oauthProviderEnv: pieces.oauthProviderEnv ?? {},
		analyticsConfig: pieces.analyticsConfig ?? {},
	};
};
