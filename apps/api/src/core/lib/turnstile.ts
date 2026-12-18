export const DEFAULT_TURNSTILE_VERIFY_URL =
	"https://challenges.cloudflare.com/turnstile/v0/siteverify";

const TURNSTILE_VERIFY_TIMEOUT_MS = 10_000;

/**
 * Better Auth endpoints protected when Cloudflare Turnstile is enabled.
 * Covers unauthenticated sign-in/sign-up and email-sending entry points.
 */
export const TURNSTILE_PROTECTED_AUTH_ENDPOINTS = [
	"/sign-up/email",
	"/sign-in/email",
	"/request-password-reset",
	"/email-otp/send-verification-otp",
	"/send-verification-email",
] as const;

export type TurnstileConfig = {
	siteKey?: string;
	secretKey?: string;
	/** Optional override for Cloudflare's siteverify URL (used in tests). */
	siteVerifyUrl?: string;
};

export type ResolvedTurnstileConfig =
	| { status: "disabled" }
	| { status: "misconfigured"; reason: string }
	| {
			status: "enabled";
			siteKey: string;
			secretKey: string;
			siteVerifyUrl: string;
	  };

export type PublicTurnstileConfig = {
	enabled: boolean;
	siteKey: string | null;
};

export const resolveTurnstileConfig = (
	config?: TurnstileConfig,
): ResolvedTurnstileConfig => {
	const siteKey = config?.siteKey?.trim() ?? "";
	const secretKey = config?.secretKey?.trim() ?? "";
	if (!siteKey && !secretKey) {
		return { status: "disabled" };
	}
	if (!siteKey || !secretKey) {
		return {
			status: "misconfigured",
			reason:
				"Both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be set to enable Cloudflare Turnstile.",
		};
	}
	return {
		status: "enabled",
		siteKey,
		secretKey,
		siteVerifyUrl:
			config?.siteVerifyUrl?.trim() || DEFAULT_TURNSTILE_VERIFY_URL,
	};
};

export const publicTurnstileConfig = (
	config?: TurnstileConfig,
): PublicTurnstileConfig => {
	const resolved = resolveTurnstileConfig(config);
	if (resolved.status !== "enabled") {
		return { enabled: false, siteKey: null };
	}
	return { enabled: true, siteKey: resolved.siteKey };
};

export type TurnstileVerifyResult =
	| { ok: true }
	| { ok: false; errorCodes: string[] };

/**
 * Verifies a single-use Turnstile token against Cloudflare's `siteverify` API.
 * Fails closed on timeout, network error, or malformed response.
 */
export const verifyTurnstileToken = async ({
	token,
	secretKey,
	remoteIp,
	siteVerifyUrl = DEFAULT_TURNSTILE_VERIFY_URL,
	fetchImpl = fetch,
}: {
	token: string;
	secretKey: string;
	remoteIp?: string | null;
	siteVerifyUrl?: string;
	fetchImpl?: typeof fetch;
}): Promise<TurnstileVerifyResult> => {
	const trimmedToken = token.trim();
	if (!trimmedToken) {
		return { ok: false, errorCodes: ["missing-input-response"] };
	}

	const body = new URLSearchParams({
		secret: secretKey,
		response: trimmedToken,
	});
	const trimmedIp = remoteIp?.trim();
	if (trimmedIp) {
		body.set("remoteip", trimmedIp);
	}

	try {
		const response = await fetchImpl(siteVerifyUrl, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: body.toString(),
			signal: AbortSignal.timeout(TURNSTILE_VERIFY_TIMEOUT_MS),
		});
		if (!response.ok) {
			return { ok: false, errorCodes: [`http-${response.status}`] };
		}
		const payload = (await response.json()) as {
			success?: unknown;
			"error-codes"?: unknown;
		};
		if (payload?.success === true) {
			return { ok: true };
		}
		const errorCodes = Array.isArray(payload?.["error-codes"])
			? payload["error-codes"].filter(
					(code): code is string => typeof code === "string",
				)
			: ["verification-failed"];
		return { ok: false, errorCodes };
	} catch {
		return { ok: false, errorCodes: ["network-error"] };
	}
};
