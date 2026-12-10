import { z } from "zod";
import { WEBHOOK_EVENTS } from "../constants";
import { paginationQueryShape } from "./pagination";

const isPrivateIpv4 = (host: string): boolean => {
	const parts = host.split(".");
	if (parts.length !== 4) return false;
	const octets = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
	if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
	const [a, b] = octets as [number, number, number, number];
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true; // link-local / cloud metadata
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
	if (a >= 224) return true; // multicast / reserved
	return false;
};

const isPrivateOrBlockedHost = (rawHostname: string): boolean => {
	const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (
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
		// Block IPv6 loopback, unspecified, link-local, unique-local, and IPv4-mapped private addresses.
		if (
			host === "::" ||
			host === "::1" ||
			host.startsWith("fe80:") ||
			host.startsWith("fc") ||
			host.startsWith("fd") ||
			host.startsWith("::ffff:")
		) {
			return true;
		}
	}
	return false;
};

export const isAllowedWebhookUrl = (value: string) => {
	try {
		const url = new URL(value);
		if (url.username || url.password) {
			return false;
		}
		if (url.protocol === "https:") {
			return !isPrivateOrBlockedHost(url.hostname);
		}
		return (
			url.protocol === "http:" &&
			(url.hostname === "localhost" || url.hostname === "127.0.0.1")
		);
	} catch {
		return false;
	}
};

const webhookUrlSchema = z
	.string()
	.refine(
		isAllowedWebhookUrl,
		"Webhook URL must be https (http is only allowed for localhost)",
	);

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
