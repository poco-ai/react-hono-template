export const DEFAULT_TRUSTED_ORIGINS = ["http://localhost:5173"];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export const parseAuthBaseUrl = (
	value: string | undefined,
): { url: URL | null; malformed: boolean } => {
	const trimmed = value?.trim();
	if (!trimmed) return { url: null, malformed: false };
	try {
		const url = new URL(trimmed);
		if (url.protocol !== "http:" && url.protocol !== "https:") {
			return { url: null, malformed: true };
		}
		return { url, malformed: false };
	} catch {
		return { url: null, malformed: true };
	}
};

export const isNonLoopbackOrigin = (value: string | undefined): boolean => {
	const { url } = parseAuthBaseUrl(value);
	if (!url) return false;
	return !LOOPBACK_HOSTS.has(url.hostname.toLowerCase().replace(/\.+$/, ""));
};

export const isNonLoopbackHttpsOrigin = (
	value: string | undefined,
): boolean => {
	const { url } = parseAuthBaseUrl(value);
	if (!url) return false;
	return (
		url.protocol === "https:" &&
		!LOOPBACK_HOSTS.has(url.hostname.toLowerCase().replace(/\.+$/, ""))
	);
};

/**
 * Comma-separated origin list. Empty values keep the local development default
 * only for loopback/unset auth origins; malformed or non-loopback auth origins
 * fail closed with an empty list.
 */
export const resolveTrustedOrigins = (
	value: string | undefined,
	authBaseURL?: string,
): string[] => {
	const origins = (value ?? "")
		.split(",")
		.map((origin) => origin.trim())
		.filter((origin) => origin.length > 0);
	if (origins.length > 0) return origins;
	const { malformed } = parseAuthBaseUrl(authBaseURL);
	if (malformed || isNonLoopbackOrigin(authBaseURL)) return [];
	return DEFAULT_TRUSTED_ORIGINS;
};
