import { createMcpHandler } from "@modelcontextprotocol/server";
import { API_KEY_SCOPES, ApiErrorCode, PLANS } from "@workspace/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import type { Auth } from "../../core/lib/auth";
import { backgroundFromContext } from "../../core/lib/background";
import { sha256Hex } from "../../core/lib/crypto";
import { patchRequestMeta } from "../../core/lib/request-context";
import { fail, ok } from "../../core/lib/response";
import type { SessionEnv } from "../../core/middleware/auth";
import type { OrgEnv } from "../../core/middleware/org";
import type { Dependencies } from "../../dependencies";
import { createMcpAudit, type McpAuditBackground } from "./audit";
import { resolveMcpAuth } from "./auth";
import type { McpConfig } from "./config";
import { createMcpServerFactory } from "./server";
import type { McpToolRuntime } from "./tools";

const localeFromRequest = (request: Request): "en" | "zh" => {
	const header = request.headers.get("accept-language")?.toLowerCase() ?? "";
	return /(^|[,;]\s*)zh\b/.test(header) ? "zh" : "en";
};

const asBackground = (c: Context): McpAuditBackground => {
	const background = backgroundFromContext(c);
	return (task) => background(async () => void (await task()));
};

/**
 * The authenticated, stateless MCP endpoint (POST /mcp).
 *
 * Authentication happens before any MCP handling: API keys are looked up by
 * hash, OAuth tokens are verified by the better-auth MCP helper, and failures
 * return the helper's RFC 9728 challenge untouched. The verified principal is
 * passed to the server factory so tools can be filtered per request.
 */
export const createMcpEndpoint = ({
	auth,
	dependencies,
	config,
}: {
	auth: Auth;
	dependencies: Dependencies;
	config: McpConfig;
}) => {
	return async (c: Context): Promise<Response> => {
		if (!config.enabled) {
			return fail(
				c,
				ApiErrorCode.NOT_FOUND,
				"The MCP server is disabled.",
				404,
			);
		}

		const background = asBackground(c);
		const resolved = await resolveMcpAuth({
			request: c.req.raw,
			deps: {
				apiKeyDao: dependencies.daos.apiKeyDao,
				background,
			},
			auth,
			config,
		});
		if ("response" in resolved) return resolved.response;

		const principal = resolved.principal;
		patchRequestMeta({
			orgId: principal.orgId ?? null,
			userId: principal.userId ?? null,
			authMethod: principal.method,
			apiKeyId: principal.keyId ?? null,
		});
		// API keys are pinned to one org and inherit that org's tier.
		// OAuth callers select orgs per call, so rate limiting uses the free
		// tier rather than borrowing Pro limits across unrelated orgs.
		const plan = principal.orgId
			? await dependencies.services.planService.getPlanForOrg(principal.orgId)
			: "free";
		const limit = PLANS[plan].apiRateLimit;
		const limiter =
			plan === "pro"
				? dependencies.apiRateLimiters?.pro
				: dependencies.apiRateLimiters?.free;
		if (!limiter) {
			return fail(
				c,
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"Rate limiter is not configured",
				503,
			);
		}
		const rateLimitKey = await sha256Hex(
			`mcp:${principal.method}:${principal.keyId ?? principal.userId ?? "anonymous"}`,
		);
		c.header("X-RateLimit-Limit", String(limit));
		const { success } = await limiter.limit({ key: rateLimitKey });
		if (!success) {
			c.header("Retry-After", "60");
			return c.json(
				{
					jsonrpc: "2.0",
					error: {
						code: -32000,
						message: `Rate limit exceeded: max ${limit} requests per minute`,
					},
					id: null,
				},
				429,
			);
		}

		const runtime: McpToolRuntime = {
			principal,
			capabilities: dependencies.ai.capabilities.list(),
			layer: dependencies.ai.capabilities,
			memberDao: dependencies.daos.memberDao,
			appWebUrl: config.appWebUrl,
			locale: localeFromRequest(c.req.raw),
			background,
			audit: createMcpAudit({
				dao: dependencies.daos.aiToolCallDao,
				background,
			}),
		};

		const handler = createMcpHandler(createMcpServerFactory(runtime), {
			legacy: "stateless",
		});
		return handler.fetch(c.req.raw, { authInfo: resolved.principal.authInfo });
	};
};

/**
 * Session-authenticated settings info for the web app. Mounted under
 * /api/orgs/:orgId so requireAuth + requireOrgMember apply. Returns no
 * secrets, only connection metadata.
 */
export const createMcpRoutes = ({ config }: { config: McpConfig }) => {
	return new Hono<SessionEnv & OrgEnv>().get("/api/orgs/:orgId/mcp/info", (c) =>
		ok(c, {
			orgId: c.req.param("orgId"),
			enabled: config.enabled,
			transport: "streamable-http",
			endpoint: config.resource,
			scopes: {
				apiKey: [...API_KEY_SCOPES],
				oauth: [...config.oauthScopes],
			},
			apiKey: {
				scheme: "Bearer",
				header: "Authorization",
				prefix: "sk_",
			},
			oauth: {
				resource: config.resource,
				loginPage: config.loginPage,
				consentPage: config.consentPage,
				dynamicClientRegistration: config.dcrEnabled,
			},
			instructions: [
				"Create an API key with the scopes you need and send it as Authorization: Bearer sk_...",
				"OAuth-capable clients can connect to the endpoint and use the web login and consent pages.",
				"Organization-scoped tools accept an optional orgId. API keys are pinned to their organization; OAuth callers should call list_orgs when they belong to more than one organization.",
			],
		}),
	);
};
