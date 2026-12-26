import { DEFAULT_OAUTH_CLIENT_SCOPES } from "@workspace/shared";
import { logger } from "../../core/lib/logger";

/**
 * Static configuration for the standalone OAuth 2.1 / OIDC identity provider.
 *
 * When MCP is also enabled, `createAuth` registers a single unified `mcp()`
 * plugin (which wraps `oauthProvider()`) with merged scopes and DCR settings.
 */
export const DEFAULT_OAUTH_SCOPES = DEFAULT_OAUTH_CLIENT_SCOPES;

export type OauthProviderConfig = {
	enabled: boolean;
	loginPage: string;
	consentPage: string;
	/**
	 * Dynamic client registration (RFC 7591). Local/dev only: any party can
	 * register a client when enabled.
	 */
	dcrEnabled: boolean;
	scopes: readonly string[];
	appWebUrl: string;
};

export type OauthProviderEnvConfig = {
	OAUTH_PROVIDER_ENABLED?: string;
	OAUTH_LOGIN_PAGE?: string;
	OAUTH_CONSENT_PAGE?: string;
	OAUTH_DCR_ENABLED?: string;
	OAUTH_SCOPES?: string;
	APP_WEB_URL?: string;
	BETTER_AUTH_URL?: string;
};

const DEFAULT_APP_WEB_URL = "http://localhost:5173";

const trimUrl = (value: string) => value.trim().replace(/\/+$/, "");

const isEnabled = (value: string | undefined) =>
	value?.trim().toLowerCase() === "true";

const parseScopes = (raw: string | undefined): readonly string[] => {
	const trimmed = raw?.trim();
	if (!trimmed) return [...DEFAULT_OAUTH_SCOPES];
	const unique = new Set<string>();
	for (const part of trimmed.split(/[,\s]+/)) {
		const scope = part.trim();
		if (scope) unique.add(scope);
	}
	return unique.size > 0 ? [...unique] : [...DEFAULT_OAUTH_SCOPES];
};

export const resolveOauthProviderConfig = (
	env: OauthProviderEnvConfig = {},
): OauthProviderConfig => {
	const appWebUrl = trimUrl(env.APP_WEB_URL ?? "") || DEFAULT_APP_WEB_URL;
	const enabled = isEnabled(env.OAUTH_PROVIDER_ENABLED);
	const dcrEnabled = isEnabled(env.OAUTH_DCR_ENABLED);
	if (enabled && dcrEnabled) {
		logger.warn(
			"OAUTH_DCR_ENABLED=true enables unauthenticated dynamic client registration (local/dev only).",
			{ component: "oauth-provider" },
		);
	}
	return {
		enabled,
		loginPage: trimUrl(env.OAUTH_LOGIN_PAGE ?? "") || `${appWebUrl}/login`,
		consentPage:
			trimUrl(env.OAUTH_CONSENT_PAGE ?? "") || `${appWebUrl}/consent`,
		dcrEnabled,
		scopes: parseScopes(env.OAUTH_SCOPES),
		appWebUrl,
	};
};
