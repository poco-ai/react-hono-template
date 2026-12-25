export type AuthMode = "local" | "remote";

export type RemoteAuthEnv = {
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
};

export type RemoteOidcConfig = {
	providerId: string;
	name: string;
	issuerUrl: string;
	discoveryUrl: string;
	clientId: string;
	clientSecret?: string;
	scopes: readonly string[];
	accountUrl: string | null;
};

export type ResolvedAuthModeConfig = {
	mode: AuthMode;
	allowLocalLogin: boolean;
	remote: RemoteOidcConfig | null;
};

export type PublicRemoteAuthSso = {
	providerId: string;
	name: string;
	accountUrl: string | null;
};

export type PublicRemoteAuthMetadata = {
	authMode: AuthMode;
	allowLocalLogin: boolean;
	sso: PublicRemoteAuthSso | null;
};

export const DEFAULT_REMOTE_AUTH_PROVIDER_ID = "account-hub";
export const DEFAULT_REMOTE_AUTH_PROVIDER_NAME = "Account Hub";
export const DEFAULT_REMOTE_AUTH_SCOPES = [
	"openid",
	"profile",
	"email",
	"offline_access",
] as const;

export const DEFAULT_LOCAL_AUTH_CONFIG: ResolvedAuthModeConfig = {
	mode: "local",
	allowLocalLogin: true,
	remote: null,
};

export const LOCAL_AUTH_DISABLED_MESSAGE =
	"Local authentication is disabled; sign in through the central account server.";

/**
 * Better Auth endpoints blocked when `AUTH_MODE=remote` and
 * `AUTH_REMOTE_ALLOW_LOCAL_LOGIN` is not `"true"`.
 */
export const LOCAL_AUTH_DISABLED_PATHS = new Set<string>([
	"/sign-in/email",
	"/sign-up/email",
	"/request-password-reset",
	"/reset-password",
	"/send-verification-email",
	"/email-otp/send-verification-otp",
	"/email-otp/request-password-reset",
	"/email-otp/sign-in",
	"/sign-in/email-otp",
	"/email-otp/verify-email",
	"/email-otp/check-verification-otp",
	"/email-otp/request-email-change",
	"/email-otp/reset-password",
	"/email-otp/change-email",
	"/email-otp/get-verification-otp",
	"/forget-password/email-otp",
	"/change-password",
	"/change-email",
]);

export const isLocalAuthPathDisabled = (path: string): boolean => {
	const normalized = path.length > 1 ? path.replace(/\/+$/, "") : path;
	return (
		LOCAL_AUTH_DISABLED_PATHS.has(normalized) ||
		normalized.startsWith("/reset-password/")
	);
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const validateHttpUrl = (
	raw: string,
	label: string,
	{ allowSearch = false }: { allowSearch?: boolean } = {},
): string => {
	const trimmed = raw.trim();
	if (!trimmed) {
		throw new Error(`${label} must not be empty when AUTH_MODE=remote.`);
	}
	if (trimmed.includes("*")) {
		throw new Error(`${label} must not contain wildcard characters.`);
	}
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error(`${label} must be a valid URL.`);
	}
	const isHttps = url.protocol === "https:";
	const isLoopbackHttp =
		url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
	if (!isHttps && !isLoopbackHttp) {
		throw new Error(
			`${label} must use https:// (or http:// only for loopback hosts).`,
		);
	}
	if (url.username || url.password) {
		throw new Error(`${label} must not include embedded credentials.`);
	}
	if (!allowSearch && url.search) {
		throw new Error(`${label} must not include query parameters.`);
	}
	if (url.hash) {
		throw new Error(`${label} must not include a URL fragment.`);
	}
	return url.toString().replace(/\/+$/, "");
};

const parseScopes = (raw: string | undefined): readonly string[] => {
	const trimmed = raw?.trim();
	if (!trimmed) return [...DEFAULT_REMOTE_AUTH_SCOPES];
	const unique = new Set<string>();
	for (const part of trimmed.split(/[,\s]+/)) {
		const scope = part.trim();
		if (scope) unique.add(scope);
	}
	return unique.size > 0 ? [...unique] : [...DEFAULT_REMOTE_AUTH_SCOPES];
};

const RESERVED_PROVIDER_IDS = new Set(["credential", "github", "google"]);

const parseProviderId = (raw: string | undefined): string => {
	const value = raw?.trim() || DEFAULT_REMOTE_AUTH_PROVIDER_ID;
	if (!PROVIDER_ID_PATTERN.test(value)) {
		throw new Error(
			"AUTH_REMOTE_PROVIDER_ID must match /^[a-z0-9][a-z0-9_-]{0,63}$/.",
		);
	}
	if (RESERVED_PROVIDER_IDS.has(value)) {
		throw new Error(
			`AUTH_REMOTE_PROVIDER_ID must not be "${value}" (reserved provider id).`,
		);
	}
	return value;
};

/**
 * Resolves `AUTH_MODE` (`"local"` | `"remote"`) and validates all remote OIDC
 * settings fail-closed when remote SSO mode is active.
 */
export const resolveAuthModeConfig = (
	env: RemoteAuthEnv = {},
): ResolvedAuthModeConfig => {
	const rawMode = env.AUTH_MODE?.trim().toLowerCase() ?? "";
	if (!rawMode || rawMode === "local") {
		return DEFAULT_LOCAL_AUTH_CONFIG;
	}
	if (rawMode !== "remote") {
		throw new Error(
			`Invalid AUTH_MODE "${env.AUTH_MODE}". Expected "local" or "remote".`,
		);
	}

	const rawIssuer = env.AUTH_REMOTE_ISSUER_URL?.trim();
	if (!rawIssuer) {
		throw new Error(
			"AUTH_REMOTE_ISSUER_URL is required when AUTH_MODE=remote.",
		);
	}
	const issuerUrl = validateHttpUrl(rawIssuer, "AUTH_REMOTE_ISSUER_URL");

	const clientId = env.AUTH_REMOTE_CLIENT_ID?.trim();
	if (!clientId) {
		throw new Error("AUTH_REMOTE_CLIENT_ID is required when AUTH_MODE=remote.");
	}

	const clientSecret = env.AUTH_REMOTE_CLIENT_SECRET?.trim() || undefined;
	const providerId = parseProviderId(env.AUTH_REMOTE_PROVIDER_ID);
	const name =
		env.AUTH_REMOTE_PROVIDER_NAME?.trim() || DEFAULT_REMOTE_AUTH_PROVIDER_NAME;

	const rawDiscovery = env.AUTH_REMOTE_DISCOVERY_URL?.trim();
	const discoveryUrl = rawDiscovery
		? validateHttpUrl(rawDiscovery, "AUTH_REMOTE_DISCOVERY_URL")
		: `${issuerUrl}/.well-known/openid-configuration`;

	const rawAccountUrl = env.AUTH_REMOTE_ACCOUNT_URL?.trim();
	const accountUrl = rawAccountUrl
		? validateHttpUrl(rawAccountUrl, "AUTH_REMOTE_ACCOUNT_URL", {
				allowSearch: true,
			})
		: new URL(issuerUrl).origin;

	const allowLocalLogin =
		env.AUTH_REMOTE_ALLOW_LOCAL_LOGIN?.trim().toLowerCase() === "true";

	return {
		mode: "remote",
		allowLocalLogin,
		remote: {
			providerId,
			name,
			issuerUrl,
			discoveryUrl,
			clientId,
			clientSecret,
			scopes: parseScopes(env.AUTH_REMOTE_SCOPES),
			accountUrl,
		},
	};
};

/** Safe public SSO metadata exposed on `GET /api/oauth/providers`. */
export const publicRemoteAuthMetadata = (
	config: ResolvedAuthModeConfig = DEFAULT_LOCAL_AUTH_CONFIG,
): PublicRemoteAuthMetadata => ({
	authMode: config.mode,
	allowLocalLogin: config.allowLocalLogin,
	sso: config.remote
		? {
				providerId: config.remote.providerId,
				name: config.remote.name,
				accountUrl: config.remote.accountUrl,
			}
		: null,
});
