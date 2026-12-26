export const LOOPBACK_HOSTS = new Set([
	"localhost",
	"127.0.0.1",
	"::1",
	"[::1]",
]);

export const isLoopbackHost = (hostname: string): boolean =>
	LOOPBACK_HOSTS.has(hostname.toLowerCase().replace(/\.+$/, ""));

/**
 * Validates an external service URL used by remote auth/billing integrations.
 * Requires `https://` (or `http://` only for loopback hosts), rejects wildcards,
 * embedded credentials, fragments, and query parameters unless opted in.
 */
export const validateStrictHttpUrl = (
	raw: string,
	label: string,
	{
		emptyMessage,
		allowSearch = false,
	}: { emptyMessage?: string; allowSearch?: boolean } = {},
): string => {
	const trimmed = raw.trim();
	if (!trimmed) {
		throw new Error(emptyMessage ?? `${label} must not be empty.`);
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
		url.protocol === "http:" && isLoopbackHost(url.hostname);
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
