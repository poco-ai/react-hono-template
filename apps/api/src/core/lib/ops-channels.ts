import type { OpsChannel, OpsCredential } from "./ports/ops";

type Outcome = {
	status: "accepted" | "retry" | "failed" | "unknown";
	code?: number;
	retryAfter?: number;
};

// Match the entire canonical vendor URL. No alternate hosts, ports, URL
// credentials, fragments, duplicate query keys, escaping or redirects.
export const isValidChannel = (
	channel: OpsChannel,
	credential: OpsCredential,
): boolean => {
	const url = credential.url ?? "";
	switch (channel) {
		case "feishu":
			return (
				/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[\w-]{8,200}$/.test(
					url,
				) &&
				(!credential.secret || credential.secret.length <= 256)
			);
		case "wecom":
			return /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[\w-]{8,200}$/.test(
				url,
			);
		case "discord":
			return /^https:\/\/discord\.com\/api\/webhooks\/\d{12,24}\/[\w.-]{16,200}$/.test(
				url,
			);
		case "telegram":
			return (
				/^\d{5,20}:[\w-]{20,100}$/.test(credential.token ?? "") &&
				/^-?\d{4,24}$/.test(credential.chatId ?? "")
			);
	}
};

const signature = async (secret: string) => {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(`${timestamp}\n${secret}`),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signed = await crypto.subtle.sign("HMAC", key, new Uint8Array());
	return {
		timestamp,
		sign: btoa(String.fromCharCode(...new Uint8Array(signed))),
	};
};

async function payload(
	channel: OpsChannel,
	config: OpsCredential,
	text: string,
) {
	switch (channel) {
		case "feishu":
			return {
				msg_type: "text",
				content: { text },
				...(config.secret ? await signature(config.secret) : {}),
			};
		case "wecom":
			return { msgtype: "text", text: { content: text } };
		case "discord":
			return { content: text, allowed_mentions: { parse: [] } };
		case "telegram":
			return {
				chat_id: config.chatId,
				text,
				link_preview_options: { is_disabled: true },
			};
	}
}

/** Never expose raw errors, request URLs, or provider payloads to logs or callers. */
export async function sendOpsMessage(
	channel: OpsChannel,
	config: OpsCredential,
	text: string,
	fetcher: typeof fetch = fetch,
): Promise<Outcome> {
	if (!isValidChannel(channel, config)) return { status: "failed" };
	const url =
		channel === "telegram"
			? `https://api.telegram.org/bot${config.token}/sendMessage`
			: channel === "discord"
				? `${config.url}?wait=true`
				: config.url;
	if (!url) return { status: "failed" };
	try {
		const res = await fetcher(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(await payload(channel, config, text)),
			redirect: "error",
			signal: AbortSignal.timeout(5000),
		});
		const code = res.status;
		if (!res.ok) {
			const retryAfter = Number(res.headers.get("Retry-After"));
			return {
				status:
					code === 429 || code >= 500 || code === 408 ? "retry" : "failed",
				code,
				...(Number.isFinite(retryAfter) && retryAfter > 0
					? { retryAfter }
					: {}),
			};
		}
		const result = (await res.json()) as {
			code?: number;
			StatusCode?: number;
			errcode?: number;
			ok?: boolean;
			id?: string;
		};
		const accepted =
			channel === "telegram"
				? result.ok === true
				: channel === "discord"
					? !!result.id
					: channel === "wecom"
						? result.errcode === 0
						: (result.code ?? result.StatusCode) === 0;
		return { status: accepted ? "accepted" : "failed", code };
	} catch {
		// A timeout or unreadable reply is ambiguous. Avoid duplicate notifications.
		return { status: "unknown" };
	}
}
