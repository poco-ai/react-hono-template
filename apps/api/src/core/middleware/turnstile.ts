import { ApiError, ApiErrorCode } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import { currentRequestMeta } from "../lib/request-context";
import {
	resolveTurnstileConfig,
	type TurnstileConfig,
	verifyTurnstileToken,
} from "../lib/turnstile";

export const CAPTCHA_RESPONSE_HEADER = "x-captcha-response";

/**
 * Reusable Hono middleware that protects public or high-cost routes with
 * Cloudflare Turnstile.
 *
 * - Disabled (neither env var set): passes through.
 * - Misconfigured (only one env var set): fails closed with 503.
 * - Enabled: verifies `x-captcha-response` via Cloudflare `siteverify`.
 */
export const requireTurnstile = (
	config?: TurnstileConfig,
	options?: {
		fetchImpl?: typeof fetch;
		runtime?: "cloudflare" | "server";
		trustProxyHeaders?: boolean;
	},
): MiddlewareHandler => {
	const resolved = resolveTurnstileConfig(config);

	return async (c, next) => {
		if (resolved.status === "disabled") {
			await next();
			return;
		}
		if (resolved.status === "misconfigured") {
			throw new ApiError(ApiErrorCode.SERVICE_UNAVAILABLE, resolved.reason);
		}

		const token = c.req.header(CAPTCHA_RESPONSE_HEADER)?.trim();
		if (!token) {
			throw new ApiError(
				ApiErrorCode.CAPTCHA_FAILED,
				"CAPTCHA verification is required.",
			);
		}

		// TRUST_PROXY_HEADERS assumes a single trusted proxy that overwrites or
		// appends the client IP to X-Forwarded-For, so take the rightmost hop.
		const remoteIp =
			options?.runtime === "cloudflare"
				? (c.req.header("cf-connecting-ip") ?? null)
				: options?.trustProxyHeaders
					? (c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ?? null)
					: (currentRequestMeta()?.ipAddress ?? null);

		const result = await verifyTurnstileToken({
			token,
			secretKey: resolved.secretKey,
			remoteIp,
			siteVerifyUrl: resolved.siteVerifyUrl,
			fetchImpl: options?.fetchImpl,
		});
		if (!result.ok) {
			throw new ApiError(
				ApiErrorCode.CAPTCHA_FAILED,
				"CAPTCHA verification failed. Please try again.",
			);
		}

		await next();
	};
};
