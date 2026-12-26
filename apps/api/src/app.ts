import { AsyncLocalStorage } from "node:async_hooks";
import { ApiErrorCode } from "@workspace/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { timeout } from "hono/timeout";
import { composeModules } from "./core/compose";
import { createAuth } from "./core/lib/auth";
import {
	type BackgroundFn,
	backgroundFromContext,
} from "./core/lib/background";
import { logger } from "./core/lib/logger";
import { createErrorHandler, matchedRoutePath } from "./core/lib/on-error";
import {
	DEFAULT_API_SAMPLE_RATE,
	DEFAULT_SLOW_REQUEST_MS,
} from "./core/lib/ports/analytics";
import {
	DEFAULT_LOCAL_AUTH_CONFIG,
	isLocalAuthPathDisabled,
	LOCAL_AUTH_DISABLED_MESSAGE,
} from "./core/lib/remote-auth";
import {
	currentRequestMeta,
	type RequestMeta,
	registerRequestMetaStore,
	runWithRequestMeta,
} from "./core/lib/request-context";
import { fail } from "./core/lib/response";
import type { AppPlatform } from "./core/platform/types";
import type { McpConfig } from "./features/mcp/config";
// @feature:support-view:start
import { supportGuard } from "./features/support-view/guard";
// @feature:support-view:end
import { FEATURE_MODULES } from "./manifest";
import { createRoutes } from "./routes";
import { handleScheduled } from "./scheduled";

registerRequestMetaStore(new AsyncLocalStorage<RequestMeta>());

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

const resolveRequestId = (...candidates: (string | undefined)[]): string => {
	for (const candidate of candidates) {
		const trimmed = candidate?.trim();
		if (trimmed && REQUEST_ID_PATTERN.test(trimmed)) {
			return trimmed;
		}
	}
	return crypto.randomUUID();
};

const AI_CHAT_STREAM_PATH_PATTERN = /^\/api\/orgs\/[^/]+\/ai\/chat\/?$/;

export const isAiChatStreamRequest = (method: string, path: string): boolean =>
	method === "POST" && AI_CHAT_STREAM_PATH_PATTERN.test(path);

const csvExposeHeaders = [
	"Content-Disposition",
	"X-Request-Id",
	"X-Issue-Count",
	"X-Issue-Total",
	"X-Issue-Truncated",
];

const API_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
const API_TIMEOUT_MS = 30_000;
const READINESS_TIMEOUT_MS = 2_000;

const classifyChannel = (path: string): string | null => {
	if (path === "/healthz" || path === "/readyz" || path === "/") return null;
	if (
		path.startsWith("/api/admin/ops/") ||
		path.startsWith("/api/ops/") ||
		path.startsWith("/api/admin/alerts")
	)
		return null;
	if (path.startsWith("/api/v1")) return "public-api";
	if (path === "/mcp" || path.startsWith("/mcp/")) return "mcp";
	if (path.startsWith("/api/auth")) return "auth";
	if (path.startsWith("/api/stripe/webhook")) return "billing-webhook";
	if (path.startsWith("/api/")) return "api";
	return null;
};

const runReadinessCheck = async (
	check?: () => Promise<Record<string, boolean>>,
): Promise<{ ok: boolean; checks: Record<string, boolean> }> => {
	if (!check) return { ok: true, checks: {} };
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const checks = await Promise.race([
			check(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error("readiness check timed out")),
					READINESS_TIMEOUT_MS,
				);
			}),
		]);
		const ok = Object.values(checks).every(Boolean);
		return { ok, checks };
	} catch (error) {
		logger.error("readiness check failed", {
			component: "readiness",
			err: error,
		});
		return { ok: false, checks: { readiness: false } };
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
};

export const createApp = (platform: AppPlatform) => {
	const app = new Hono();
	const composed = composeModules(platform, FEATURE_MODULES);
	const { dependencies, analytics } = composed;
	const authMode = platform.authMode ?? DEFAULT_LOCAL_AUTH_CONFIG;
	const apiSampleRate =
		analytics.sampling?.apiSampleRate ?? DEFAULT_API_SAMPLE_RATE;
	const slowRequestMs =
		analytics.sampling?.slowRequestMs ?? DEFAULT_SLOW_REQUEST_MS;
	const mcpConfig = composed.mcpConfig as {
		enabled: boolean;
		resource?: string;
		loginPage?: string;
		consentPage?: string;
		dcrEnabled?: boolean;
		oauthScopes?: readonly string[];
	};
	const oauthProviderConfig = composed.oauthProviderConfig as {
		enabled: boolean;
		loginPage?: string;
		consentPage?: string;
		dcrEnabled?: boolean;
		scopes?: readonly string[];
	};

	const buildAuth = () =>
		createAuth({
			db: platform.db,
			secret: platform.authSecret,
			trustedOrigins: platform.trustedOrigins,
			policy: dependencies.services.authPolicyService,
			baseURL: platform.authBaseURL,
			appWebUrl: platform.appWebUrl,
			social: platform.social,
			remoteAuth: authMode,
			turnstile: platform.turnstile,
			email: platform.email,
			dialect: platform.dialect,
			allowInsecureLogging: platform.allowInsecureLogging,
			posthogSendPii: platform.posthogSendPii,
			mcp: mcpConfig.enabled
				? {
						enabled: true,
						resource: mcpConfig.resource ?? "",
						loginPage: mcpConfig.loginPage ?? "",
						consentPage: mcpConfig.consentPage ?? "",
						dcrEnabled: mcpConfig.dcrEnabled ?? false,
						scopes: mcpConfig.oauthScopes ?? [],
					}
				: undefined,
			oauthProvider: oauthProviderConfig.enabled
				? {
						enabled: true,
						loginPage: oauthProviderConfig.loginPage ?? "",
						consentPage: oauthProviderConfig.consentPage ?? "",
						dcrEnabled: oauthProviderConfig.dcrEnabled ?? false,
						scopes: oauthProviderConfig.scopes ?? [],
					}
				: undefined,
			// Organization-created hooks fold the feature contributions
			// (statuses seeds the default issue statuses).
			onOrganizationCreated: (orgId) =>
				runOrgCreatedHooks(composed.onOrgCreated, orgId),
			onMemberAudit: (event) =>
				dependencies.services.auditService.record({
					orgId: event.orgId,
					actorType: "user",
					actorId: event.actorId,
					action: event.action,
					targetType: event.targetType,
					targetId: event.targetId,
					before: event.before,
					after: event.after,
				}),
			analytics,
		});

	/**
	 * The MCP OAuth plugin seeds an oauthResource row during init. Cloudflare
	 * Workers disallow D1 I/O while modules are evaluated, so the auth instance
	 * is created on first use inside a request instead of at the top level.
	 * The long-running server uses the same lazy init.
	 */
	let authInstance: ReturnType<typeof buildAuth> | undefined;
	const getAuth = () => {
		authInstance ??= buildAuth();
		return authInstance;
	};
	const auth = new Proxy({} as ReturnType<typeof buildAuth>, {
		get(_target, property) {
			const instance = getAuth();
			const value = Reflect.get(instance, property);
			return typeof value === "function" ? value.bind(instance) : value;
		},
	});

	// Top-level error mapping: handlers mounted directly on this app (Stripe
	// webhook, /mcp, /api/auth/*) are outside the sub-apps and need the same
	// envelope guarantee as the main and v1 APIs.
	app.onError(createErrorHandler("worker", analytics));
	app.use(
		"*",
		secureHeaders({
			xFrameOptions: "DENY",
			referrerPolicy: "strict-origin-when-cross-origin",
			contentSecurityPolicy: {
				defaultSrc: ["'none'"],
				frameAncestors: ["'none'"],
			},
			permissionsPolicy: {
				camera: [],
				microphone: [],
				geolocation: [],
			},
		}),
	);
	app.use("*", async (c, next) => {
		// TRUST_PROXY_HEADERS assumes a single trusted proxy that overwrites or
		// appends the client IP to X-Forwarded-For, so take the rightmost hop.
		const ipAddress =
			platform.runtime === "cloudflare"
				? (c.req.header("cf-connecting-ip") ?? null)
				: platform.trustProxyHeaders
					? (c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ?? null)
					: null;
		const requestId = resolveRequestId(
			c.req.header("cf-ray"),
			c.req.header("x-request-id"),
		);
		c.header("X-Request-Id", requestId);
		const startedAt = Date.now();
		await runWithRequestMeta(
			{
				requestId,
				ipAddress,
				userAgent: c.req.header("user-agent") ?? null,
			},
			async () => {
				try {
					await next();
				} finally {
					const status = c.res.status;
					const durationMs = Date.now() - startedAt;
					const route = matchedRoutePath(c);
					const isProbe = c.req.path === "/healthz" || c.req.path === "/readyz";
					const logFields = {
						method: c.req.method,
						route,
						status,
						durationMs,
					};
					if (isProbe && status < 400) {
						logger.debug("http request", logFields);
					} else if (status >= 500) {
						logger.error("http request", logFields);
					} else if (status >= 400) {
						logger.warn("http request", logFields);
					} else {
						logger.info("http request", logFields);
					}
					if (analytics.enabled && !currentRequestMeta()?.supportBlocked) {
						const channel = classifyChannel(c.req.path);
						const shouldSample =
							channel !== null &&
							(status >= 400 ||
								durationMs >= slowRequestMs ||
								Math.random() < apiSampleRate);
						if (shouldSample && channel) {
							const meta = currentRequestMeta();
							const orgId = meta?.orgId ?? undefined;
							const distinctId =
								meta?.userId ?? (orgId ? `org:${orgId}` : "anonymous");
							analytics.capture({
								distinctId,
								event: "api.request",
								...(orgId ? { groups: { organization: orgId } } : {}),
								properties: {
									channel,
									method: c.req.method,
									path: route,
									status,
									duration_ms: durationMs,
									slow: durationMs >= slowRequestMs,
								},
							});
							backgroundFromContext(c)(() => analytics.flush());
						}
					}
				}
			},
		);
	});
	const apiTimeout = timeout(API_TIMEOUT_MS);
	app.use("/api/*", async (c, next) => {
		if (isAiChatStreamRequest(c.req.method, c.req.path)) return next();
		return apiTimeout(c, next);
	});
	app.use(
		"/api/*",
		bodyLimit({
			maxSize: API_BODY_LIMIT_BYTES,
			onError: (c) =>
				fail(c, ApiErrorCode.FILE_TOO_LARGE, "Request body too large", 413),
		}),
	);
	app.use(
		"/mcp",
		bodyLimit({
			maxSize: API_BODY_LIMIT_BYTES,
			onError: (c) =>
				fail(c, ApiErrorCode.FILE_TOO_LARGE, "Request body too large", 413),
		}),
	);
	app.use(
		"/api/*",
		cors({
			origin: platform.trustedOrigins,
			credentials: true,
			exposeHeaders: csvExposeHeaders,
		}),
	);
	// MCP uses bearer tokens, never cookies: credentials must stay off so a
	// browser cannot reuse an ambient session, and WWW-Authenticate is exposed so
	// OAuth clients can read the RFC 9728 challenge.
	app.use(
		"/mcp",
		cors({
			origin: platform.trustedOrigins,
			credentials: false,
			allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
			allowHeaders: [
				"Authorization",
				"Content-Type",
				"Accept",
				"Mcp-Protocol-Version",
				"Mcp-Session-Id",
				"Last-Event-ID",
			],
			exposeHeaders: [
				"WWW-Authenticate",
				"Mcp-Session-Id",
				"MCP-Protocol-Version",
			],
			maxAge: 86400,
		}),
	);
	// RFC 9728 / RFC 8414 discovery documents are served at the origin root.
	app.use(
		"/.well-known/*",
		cors({ origin: platform.trustedOrigins, credentials: false }),
	);

	app.use("/api/admin/*", async (c, next) => {
		c.header("Cache-Control", "private, no-store");
		await next();
	});
	// @feature:support-view:start
	app.use(
		"/api/*",
		supportGuard(dependencies.services.supportViewService, auth),
	);
	// @feature:support-view:end

	app.route(
		"/",
		createRoutes({
			auth,
			dependencies,
			social: platform.social,
			authMode,
			turnstile: platform.turnstile,
			// @feature:mcp:start
			mcp: "oauthScopes" in mcpConfig ? (mcpConfig as McpConfig) : undefined,
			// @feature:mcp:end
			freezeWriteExempt: composed.freezeWriteExempt,
			analytics,
		}),
	);
	if (composed.v1App) {
		app.route("/api/v1", composed.v1App);
	}
	app.on(["POST", "GET"], "/api/auth/*", async (c): Promise<Response> => {
		if (authMode.mode === "remote" && !authMode.allowLocalLogin) {
			const subPath = c.req.path.slice("/api/auth".length) || "/";
			if (isLocalAuthPathDisabled(subPath)) {
				return fail(
					c,
					ApiErrorCode.FORBIDDEN,
					LOCAL_AUTH_DISABLED_MESSAGE,
					403,
				);
			}
		}
		return auth.handler(c.req.raw);
	});
	// MCP clients follow the resource_metadata challenge to the origin root for
	// protected-resource metadata, and read authorization-server metadata from
	// the same place. The better-auth router dispatches these by full pathname.
	app.on(["GET", "HEAD"], "/.well-known/*", (c) => auth.handler(c.req.raw));
	const mcpEndpoint = composed.mcpEndpoint as unknown as
		| ((auth: unknown) => (c: Context) => Response)
		| null;
	if (mcpEndpoint) {
		app.all("/mcp", mcpEndpoint(auth));
	}

	const stripeWebhook = composed.stripeWebhook;
	if (stripeWebhook) app.post("/api/stripe/webhook", stripeWebhook);
	// Internal service-to-service billing/quota endpoints stay outside `/api/*`
	// CORS and browser session middleware (and outside the typed AppType RPC chain).
	const internalBillingApp = composed.internalBillingApp as Hono | null;
	if (internalBillingApp) {
		app.route("/internal/billing", internalBillingApp);
	}
	app.get("/healthz", (c) => c.json({ ok: true }));
	app.get("/readyz", async (c) => {
		const result = await runReadinessCheck(platform.readinessCheck);
		return c.json(result, result.ok ? 200 : 503);
	});
	app.get("/", (c) => c.text("Hello Hono!"));
	app.notFound((c) => fail(c, ApiErrorCode.NOT_FOUND, "Route not found", 404));

	const runScheduled = async (background?: BackgroundFn) => {
		try {
			await handleScheduled(composed.scheduledJobs, background);
		} finally {
			if (analytics.enabled) {
				if (background) {
					background(() => analytics.flush());
				} else {
					await analytics.flush();
				}
			}
		}
	};

	return {
		app,
		dependencies,
		analytics,
		getAuth,
		runScheduled,
		queueConsumers: composed.queueConsumers,
	};
};

const runOrgCreatedHooks = async (
	hooks: readonly ((orgId: string) => Promise<void>)[],
	orgId: string,
) => {
	for (const hook of hooks) {
		await hook(orgId);
	}
};
