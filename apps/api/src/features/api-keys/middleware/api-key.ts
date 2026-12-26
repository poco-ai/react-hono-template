import {
	ApiError,
	ApiErrorCode,
	type ApiKeyScope,
	normalizeApiKeyScopes,
	PLANS,
	scopeSatisfies,
} from "@workspace/shared";
import { defineMiddleware } from "hono/handler";
import type { MemberDao } from "../../../core/dao/member.dao";
import { backgroundFromContext } from "../../../core/lib/background";
import { sha256Hex } from "../../../core/lib/crypto";
import type { PlanNameSource } from "../../../core/lib/ports/plan";
import type { PlanRateLimiters } from "../../../core/lib/rate-limit";
import { patchRequestMeta } from "../../../core/lib/request-context";
import { fail } from "../../../core/lib/response";
import type { ApiKeyDao } from "../dao/api-key.dao";

const TOUCH_THROTTLE_MS = 60_000;

export type ApiKeyAuth = {
	orgId: string;
	keyId: string;
	keyHash: string;
	scopes: ApiKeyScope[];
};

export type ApiKeyEnv = {
	Variables: {
		apiKeyAuth: ApiKeyAuth;
	};
};

/** Minimal context surface needed to read the authenticated API key. */
export type ApiKeyContext = {
	get: (key: "apiKeyAuth") => ApiKeyAuth;
};

/**
 * Scope assertion for the public v1 endpoints. Scopes are cumulative, so a
 * `write` key can also read and an `admin` key can do everything. Kept next to
 * `requireApiKey` so the public API never re-implements the check (and cannot
 * drift on the error code or message).
 */
export const assertApiKeyScope = (
	c: ApiKeyContext,
	scope: ApiKeyScope,
): void => {
	if (!scopeSatisfies(c.get("apiKeyAuth").scopes, scope)) {
		throw new ApiError(
			ApiErrorCode.MCP_FORBIDDEN_SCOPE,
			`This endpoint requires the ${scope} API key scope.`,
		);
	}
};

export const requireApiKey = (apiKeyDao: ApiKeyDao) =>
	defineMiddleware<ApiKeyEnv>(async (c, next) => {
		const header = c.req.header("authorization") ?? "";
		const token = header.toLowerCase().startsWith("bearer ")
			? header.slice(7).trim()
			: null;
		if (!token) {
			c.header("WWW-Authenticate", 'Bearer realm="api"');
			return fail(c, ApiErrorCode.UNAUTHORIZED, "Invalid API key", 401);
		}
		const keyHash = await sha256Hex(token);
		const apiKey = await apiKeyDao.findByHash(keyHash);
		if (!apiKey || apiKey.revokedAt) {
			c.header("WWW-Authenticate", 'Bearer realm="api"');
			return fail(c, ApiErrorCode.UNAUTHORIZED, "Invalid API key", 401);
		}
		c.set("apiKeyAuth", {
			orgId: apiKey.orgId,
			keyId: apiKey.id,
			keyHash,
			scopes: normalizeApiKeyScopes(apiKey.scopes),
		});
		patchRequestMeta({
			orgId: apiKey.orgId,
			authMethod: "api_key",
			apiKeyId: apiKey.id,
		});
		const lastUsedMs = apiKey.lastUsedAt
			? new Date(apiKey.lastUsedAt).getTime()
			: 0;
		if (Date.now() - lastUsedMs > TOUCH_THROTTLE_MS) {
			backgroundFromContext(c)(() => apiKeyDao.touchLastUsed(apiKey.id));
		}
		await next();
	});

export const rateLimit = (
	plans: PlanNameSource,
	limiters: PlanRateLimiters | undefined,
) =>
	defineMiddleware<ApiKeyEnv>(async (c, next) => {
		const auth = c.get("apiKeyAuth");
		if (!auth) {
			c.header("WWW-Authenticate", 'Bearer realm="api"');
			return fail(c, ApiErrorCode.UNAUTHORIZED, "Invalid API key", 401);
		}
		const plan = await plans.getPlanForOrg(auth.orgId);
		const limitPerMin = PLANS[plan].apiRateLimit;
		const limiter = plan === "pro" ? limiters?.pro : limiters?.free;
		if (!limiter) {
			return fail(
				c,
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"Rate limiter is not configured",
				503,
			);
		}
		const { success } = await limiter.limit({ key: auth.keyHash });
		c.header("X-RateLimit-Limit", String(limitPerMin));
		if (!success) {
			c.header("Retry-After", "60");
			return fail(
				c,
				ApiErrorCode.RATE_LIMITED,
				`Rate limit exceeded: max ${limitPerMin} requests per minute`,
				429,
			);
		}
		await next();
	});

export const forbidFrozenOrg = (memberDao: MemberDao) =>
	defineMiddleware<ApiKeyEnv>(async (c, next) => {
		const method = c.req.method.toUpperCase();
		if (method === "GET" || method === "HEAD") return next();
		const auth = c.get("apiKeyAuth");
		if (!auth) {
			c.header("WWW-Authenticate", 'Bearer realm="api"');
			return fail(c, ApiErrorCode.UNAUTHORIZED, "Invalid API key", 401);
		}
		if (await memberDao.isOrgFrozen(auth.orgId)) {
			throw new ApiError(ApiErrorCode.ORG_FROZEN, "Organization is frozen");
		}
		await next();
	});
