import { z } from "zod";
import { WEBHOOK_EVENTS } from "../constants";
import { paginationQueryShape } from "./pagination";

export type WebhookUrlOptions = {
	allowLoopback?: boolean;
};

const stripBracketsAndTrailingDots = (rawHostname: string): string =>
	rawHostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.+$/, "");

const canonicalizeHost = (rawHostname: string): string => {
	const stripped = stripBracketsAndTrailingDots(rawHostname);
	if (!stripped) return "";
	try {
		const urlHost = stripped.includes(":") ? `[${stripped}]` : stripped;
		return stripBracketsAndTrailingDots(
			new URL(`https://${urlHost}/`).hostname,
		);
	} catch {
		return stripped;
	}
};

const isLoopbackHost = (host: string): boolean =>
	host === "localhost" || host === "127.0.0.1" || host === "::1";

const parseIpv4Octets = (
	host: string,
): [number, number, number, number] | null => {
	const parts = host.split(".");
	if (parts.length !== 4) return null;
	const octets = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
	if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
	return octets as [number, number, number, number];
};

const parseIpv6ToBigInt = (host: string): bigint | null => {
	if (!host.includes(":")) return null;
	let working = host;
	const lastColon = working.lastIndexOf(":");
	const tail = working.slice(lastColon + 1);
	if (tail.includes(".")) {
		const octets = parseIpv4Octets(tail);
		if (!octets) return null;
		const high = ((octets[0] << 8) | octets[1]).toString(16);
		const low = ((octets[2] << 8) | octets[3]).toString(16);
		working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
	}
	const halves = working.split("::");
	if (halves.length > 2) return null;
	const left = halves[0] ? halves[0].split(":") : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const missing = 8 - (left.length + right.length);
	if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
	const groups =
		halves.length === 2
			? [...left, ...Array<string>(missing).fill("0"), ...right]
			: left;
	if (groups.length !== 8) return null;
	let result = BigInt(0);
	for (const group of groups) {
		if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
		result = (result << BigInt(16)) | BigInt(Number.parseInt(group, 16));
	}
	return result;
};

const isInIpv6Prefix = (
	addr: bigint,
	prefixHex: string,
	prefixLen: number,
): boolean => {
	const prefix = parseIpv6ToBigInt(prefixHex);
	if (prefix === null) return false;
	const shift = BigInt(128 - prefixLen);
	return addr >> shift === prefix >> shift;
};

const BLOCKED_IPV6_PREFIXES: ReadonlyArray<readonly [string, number]> = [
	["::", 96], // unspecified (::), loopback (::1), deprecated IPv4-compatible (::a.b.c.d)
	["::ffff:0:0", 96], // IPv4-mapped IPv6
	["::ffff:0:0:0", 96], // IPv4-translated IPv6 (SIIT, RFC 2765)
	["64:ff9b::", 96], // NAT64 well-known
	["64:ff9b:1::", 48], // NAT64 local-use
	["100::", 64], // discard-only
	["2001::", 32], // Teredo (2001:0000::/32)
	["2002::", 16], // 6to4
	["fc00::", 7], // unique-local
	["fe80::", 10], // link-local
	["fec0::", 10], // deprecated site-local
	["ff00::", 8], // multicast
];

const isPrivateIpv4 = (host: string): boolean => {
	const octets = parseIpv4Octets(host);
	if (!octets) return false;
	const [a, b, c] = octets;
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true; // link-local / cloud metadata
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // RFC 6890 / TEST-NET-1
	if (a === 192 && b === 168) return true;
	if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking (RFC 2544)
	if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
	if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
	if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
	if (a >= 224) return true; // multicast / reserved
	return false;
};

/** Returns true when `rawHostname` is already an IPv4 or IPv6 literal. */
export const isIpLiteral = (rawHostname: string): boolean => {
	const host = canonicalizeHost(rawHostname);
	if (!host) return false;
	if (parseIpv4Octets(host)) return true;
	return parseIpv6ToBigInt(host) !== null;
};

export const isPrivateOrBlockedHost = (rawHostname: string): boolean => {
	const host = canonicalizeHost(rawHostname);
	if (
		host === "" ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host === "metadata.google.internal"
	) {
		return true;
	}
	if (isPrivateIpv4(host)) return true;
	if (host.includes(":")) {
		const ipv6 = parseIpv6ToBigInt(host);
		// Fail closed if a colon-bearing literal cannot be parsed as valid IPv6.
		if (ipv6 === null) return true;
		return BLOCKED_IPV6_PREFIXES.some(([prefix, len]) =>
			isInIpv6Prefix(ipv6, prefix, len),
		);
	}
	return false;
};

export const isAllowedWebhookUrl = (
	value: string,
	options: WebhookUrlOptions = {},
): boolean => {
	try {
		const url = new URL(value);
		if (url.username || url.password) {
			return false;
		}
		const host = canonicalizeHost(url.hostname);
		if (url.protocol === "https:") {
			return !isPrivateOrBlockedHost(host);
		}
		return (
			Boolean(options.allowLoopback) &&
			url.protocol === "http:" &&
			isLoopbackHost(host)
		);
	} catch {
		return false;
	}
};

const webhookUrlSchema = z
	.string()
	.refine((value) => isAllowedWebhookUrl(value), "Webhook URL must be https");

const webhookEventsSchema = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(10);

export const createWebhookSchema = z.object({
	url: webhookUrlSchema,
	events: webhookEventsSchema,
});

export const updateWebhookSchema = z.object({
	url: webhookUrlSchema.optional(),
	events: webhookEventsSchema.optional(),
	active: z.boolean().optional(),
});

export const webhookDeliveryListQuerySchema = z.object({
	...paginationQueryShape(50),
});

export type CreateWebhookInput = z.infer<typeof createWebhookSchema>;

export type UpdateWebhookInput = z.infer<typeof updateWebhookSchema>;

export type WebhookDeliveryListQuery = z.infer<
	typeof webhookDeliveryListQuerySchema
>;
