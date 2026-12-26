import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiErrorCode } from "@workspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createApp, isAiChatStreamRequest } from "../src/app";
import { authStatusFor } from "../src/core/lib/auth";
import { createJsonCache } from "../src/core/lib/kv/json-cache";
import { createMemoryCache } from "../src/core/lib/local/cache";
import {
	createLogger,
	type LogLevel,
	setLogLevel,
} from "../src/core/lib/logger";
import { createErrorHandler } from "../src/core/lib/on-error";
import type { AnalyticsPort } from "../src/core/lib/ports/analytics";
import {
	currentRequestMeta,
	runWithRequestMeta,
} from "../src/core/lib/request-context";
import { isLoopbackHost, validateStrictHttpUrl } from "../src/core/lib/url";
import { requireAuth } from "../src/core/middleware/auth";
import { requireOrgMember } from "../src/core/middleware/org";
import { featurePlatform } from "../src/core/platform/shared";
import type { AppPlatform } from "../src/core/platform/types";
import type { Dependencies } from "../src/dependencies";
import { requireApiKey } from "../src/features/api-keys/middleware/api-key";
import { createInternalBillingRoutes } from "../src/features/billing/routes/internal-billing";
import { createMcpEndpoint } from "../src/features/mcp/routes";
import { createV1App } from "../src/features/public-api/index";
import { createTestDb } from "./helpers/test-db";

const createStubAnalytics = () => {
	const exceptions: Array<{
		error: unknown;
		properties?: Record<string, unknown>;
	}> = [];
	const analytics: AnalyticsPort = {
		enabled: true,
		capture: () => {},
		identify: () => {},
		groupIdentify: () => {},
		captureException: (input) => {
			exceptions.push(input);
		},
		isFeatureEnabled: async () => undefined,
		getFeatureFlag: async () => undefined,
		getAllFlags: async () => ({}),
		flush: async () => {},
		shutdown: async () => {},
	};
	return { analytics, exceptions };
};

const basePlatform = (overrides: Partial<AppPlatform> = {}): AppPlatform => {
	const { db } = createTestDb();
	return {
		runtime: "server",
		dialect: "sqlite",
		db,
		cache: createMemoryCache(),
		storage: null,
		webhookQueue: null,
		stripeSetup: { status: "disabled", context: null },
		billingMockEnabled: false,
		aiConfig: {},
		appWebUrl: "http://localhost:5173",
		resolvePublicApiUrl: (url) => new URL(url).origin,
		trustedOrigins: ["http://localhost:5173"],
		social: {
			github: { clientId: "", clientSecret: "" },
			google: { clientId: "", clientSecret: "" },
		},
		mcpEnv: {},
		oauthProviderEnv: {},
		authSecret: "test-secret-test-secret-test-secret",
		allowFirstUserAdmin: false,
		allowInsecureLogging: false,
		...overrides,
	};
};

test("structured logger emits JSON, redacts secrets, handles errors/cycles, filters levels, and attaches request meta", async () => {
	const lines: Array<{ level: LogLevel; parsed: Record<string, unknown> }> = [];
	const log = createLogger({
		level: "info",
		sink: (level, line) => {
			lines.push({
				level,
				parsed: JSON.parse(line) as Record<string, unknown>,
			});
		},
	});

	log.debug("hidden");
	assert.equal(lines.length, 0);

	const cyclic: Record<string, unknown> = { ok: true };
	cyclic.self = cyclic;
	const err = Object.assign(new Error("boom Bearer supersecrettoken12345"), {
		code: "E_TEST",
		status: 502,
	});

	await runWithRequestMeta(
		{
			requestId: "req-123",
			ipAddress: "127.0.0.1",
			userAgent: "test-agent",
			orgId: "org-9",
			userId: "user-7",
			authMethod: "api_key",
			apiKeyId: "key-5",
		},
		async () => {
			log.child({ component: "unit" }).error("failed", {
				authorization: "Bearer abcdef12345",
				nested: {
					cookie: "session=xyz",
					apiKey: "sk_live_secret_123456",
					token: "tok_abc",
					inputTokens: 42,
				},
				note: "key=sk_test_1234567890",
				cyclic,
				err,
			});
		},
	);

	assert.equal(lines.length, 1);
	const entry = lines[0]?.parsed;
	assert.equal(entry?.level, "error");
	assert.equal(entry?.service, "api");
	assert.equal(entry?.component, "unit");
	assert.equal(entry?.msg, "failed");
	assert.equal(entry?.requestId, "req-123");
	assert.equal(entry?.orgId, "org-9");
	assert.equal(entry?.userId, "user-7");
	assert.equal(entry?.authMethod, "api_key");
	assert.equal(entry?.apiKeyId, "key-5");
	assert.equal(entry?.authorization, "[redacted]");
	const nested = entry?.nested as Record<string, unknown>;
	assert.equal(nested.cookie, "[redacted]");
	assert.equal(nested.apiKey, "[redacted]");
	assert.equal(nested.token, "[redacted]");
	assert.equal(nested.inputTokens, 42);
	assert.equal(entry?.note, "key=[redacted]");
	assert.equal(
		(entry?.cyclic as Record<string, unknown> | undefined)?.self,
		"[Circular]",
	);
	const serializedErr = entry?.err as Record<string, unknown>;
	assert.equal(serializedErr.name, "Error");
	assert.equal(serializedErr.message, "boom [redacted]");
	assert.equal(serializedErr.code, "E_TEST");
	assert.equal(serializedErr.status, 502);
	assert.equal(typeof serializedErr.stack, "string");
});

test("createApp validates inbound x-request-id and sets security headers", async () => {
	const { app } = createApp(basePlatform());

	const valid = await app.request("/healthz", {
		headers: { "x-request-id": "req_valid.123-abc" },
	});
	assert.equal(valid.status, 200);
	assert.equal(valid.headers.get("x-request-id"), "req_valid.123-abc");
	assert.equal(
		valid.headers.get("content-security-policy"),
		"default-src 'none'; frame-ancestors 'none'",
	);
	assert.ok(valid.headers.get("permissions-policy"));

	const injected = await app.request("/healthz", {
		headers: { "x-request-id": "bad id with spaces!!" },
	});
	assert.equal(injected.status, 200);
	const generated = injected.headers.get("x-request-id") ?? "";
	assert.notEqual(generated, "bad id with spaces!!");
	assert.match(generated, /^[A-Za-z0-9._-]{1,128}$/);

	const tooLong = "a".repeat(129);
	const longRes = await app.request("/healthz", {
		headers: { "x-request-id": tooLong },
	});
	assert.equal(longRes.status, 200);
	assert.notEqual(longRes.headers.get("x-request-id"), tooLong);
	assert.match(
		longRes.headers.get("x-request-id") ?? "",
		/^[A-Za-z0-9._-]{1,128}$/,
	);
});

test("GET /readyz returns 200 when checks pass and 503 without leaking secrets when checks fail", async () => {
	const healthy = createApp(
		basePlatform({
			readinessCheck: async () => ({ db: true, redis: true }),
		}),
	);
	const okRes = await healthy.app.request("/readyz");
	assert.equal(okRes.status, 200);
	assert.deepEqual(await okRes.json(), {
		ok: true,
		checks: { db: true, redis: true },
	});

	const degraded = createApp(
		basePlatform({
			readinessCheck: async () => ({ db: true, redis: false }),
		}),
	);
	const degradedRes = await degraded.app.request("/readyz");
	assert.equal(degradedRes.status, 503);
	assert.deepEqual(await degradedRes.json(), {
		ok: false,
		checks: { db: true, redis: false },
	});

	const throwing = createApp(
		basePlatform({
			readinessCheck: async () => {
				throw new Error("postgres://user:supersecret@db.internal:5432/app");
			},
		}),
	);
	const throwRes = await throwing.app.request("/readyz");
	assert.equal(throwRes.status, 503);
	const bodyText = await throwRes.text();
	assert.equal(bodyText.includes("supersecret"), false);
	assert.equal(bodyText.includes("db.internal"), false);
	assert.deepEqual(JSON.parse(bodyText), {
		ok: false,
		checks: { readiness: false },
	});
});

test("createErrorHandler preserves HTTPException status without capturing 4xx exceptions", async () => {
	const { analytics, exceptions } = createStubAnalytics();
	const app = new Hono();
	app.onError(createErrorHandler("api", analytics));
	app.get("/bad", () => {
		throw new HTTPException(400, { message: "Bad payload" });
	});
	app.get("/timeout", () => {
		throw new HTTPException(504, { message: "Upstream timed out" });
	});

	const badRes = await app.request("/bad");
	assert.equal(badRes.status, 400);
	assert.equal(exceptions.length, 0);
	const badBody = (await badRes.json()) as {
		ok: boolean;
		error: { code: string; message: string };
	};
	assert.equal(badBody.error.code, ApiErrorCode.INVALID_PARAM);
	assert.equal(badBody.error.message, "Bad payload");

	const timeoutRes = await app.request("/timeout");
	assert.equal(timeoutRes.status, 504);
	assert.equal(exceptions.length, 1);
	const timeoutBody = (await timeoutRes.json()) as {
		ok: boolean;
		error: { code: string; message: string };
	};
	assert.equal(timeoutBody.error.code, ApiErrorCode.SERVICE_UNAVAILABLE);
	assert.equal(timeoutBody.error.message, "Request timed out");
});

test("authStatusFor maps ApiError HTTP statuses to matching better-auth statuses", () => {
	assert.equal(authStatusFor(400), "BAD_REQUEST");
	assert.equal(authStatusFor(401), "UNAUTHORIZED");
	assert.equal(authStatusFor(403), "FORBIDDEN");
	assert.equal(authStatusFor(404), "NOT_FOUND");
	assert.equal(authStatusFor(409), "CONFLICT");
	assert.equal(authStatusFor(429), "TOO_MANY_REQUESTS");
	assert.equal(authStatusFor(503), "SERVICE_UNAVAILABLE");
	assert.equal(authStatusFor(500), "INTERNAL_SERVER_ERROR");
});

test("public-api and internal-billing error handlers report to analytics with their surface labels", async () => {
	const v1Stub = createStubAnalytics();
	const v1Deps = {
		daos: {
			apiKeyDao: {
				findByHash: async () => ({
					id: "key-1",
					orgId: "org-1",
					scopes: ["read"],
					revokedAt: null,
					lastUsedAt: new Date(),
				}),
				touchLastUsed: async () => {},
			},
			memberDao: { isOrgFrozen: async () => false },
		},
		services: {
			planService: { getPlanForOrg: async () => "free" },
			projectService: {
				listProjects: async () => {
					throw new Error("v1 crash");
				},
			},
			issueService: {},
			labelService: {},
		},
		apiRateLimiters: { free: { limit: async () => ({ success: true }) } },
	} as unknown as Dependencies;
	const v1App = createV1App(v1Deps, v1Stub.analytics);
	const v1Res = await v1App.request("/projects", {
		headers: { authorization: "Bearer sk_valid" },
	});
	assert.equal(v1Res.status, 500);
	assert.equal(v1Stub.exceptions.length, 1);
	assert.equal(v1Stub.exceptions[0]?.properties?.error_surface, "v1");

	const billingStub = createStubAnalytics();
	const internalApp = createInternalBillingRoutes({
		internalServiceToken: "internal-service-token-123456",
		plans: {
			getPlanForOrg: async () => {
				throw new Error("billing crash");
			},
		},
		quota: {
			overview: async () => {
				throw new Error("unreachable");
			},
			authorize: async () => {
				throw new Error("unreachable");
			},
			authorizeStorage: async () => null,
			settleWithOutcome: async () => true,
			release: async () => {},
			reconcileGauge: async () => {},
		},
		analytics: billingStub.analytics,
	});
	const billingRes = await internalApp.request("/orgs/org-1/entitlements", {
		headers: { authorization: "Bearer internal-service-token-123456" },
	});
	assert.equal(billingRes.status, 500);
	assert.equal(billingStub.exceptions.length, 1);
	assert.equal(
		billingStub.exceptions[0]?.properties?.error_surface,
		"internal-billing",
	);
});

test("requireApiKey patches request metadata for attribution", async () => {
	const app = new Hono();
	app.use(
		"*",
		requireApiKey({
			findByHash: async () => ({
				id: "key-attr-1",
				orgId: "org-attr-1",
				scopes: ["read"],
				revokedAt: null,
				lastUsedAt: new Date(),
			}),
			touchLastUsed: async () => {},
		} as never),
	);
	app.get("/check", (c) => c.json(currentRequestMeta() ?? {}));

	const res = await runWithRequestMeta(
		{ requestId: "req-attr", ipAddress: null, userAgent: null },
		async () =>
			app.request("/check", {
				headers: { authorization: "Bearer sk_test_attr" },
			}),
	);
	assert.equal(res.status, 200);
	const meta = (await res.json()) as Record<string, unknown>;
	assert.equal(meta.orgId, "org-attr-1");
	assert.equal(meta.authMethod, "api_key");
	assert.equal(meta.apiKeyId, "key-attr-1");
});

test("createMcpEndpoint patches request metadata for API-key callers", async () => {
	let capturedMeta: Record<string, unknown> | undefined;
	const endpoint = createMcpEndpoint({
		auth: {} as never,
		config: {
			enabled: true,
			resource: "http://localhost:8787/mcp",
			loginPage: "http://localhost:5173/login",
			consentPage: "http://localhost:5173/consent",
			dcrEnabled: false,
			oauthScopes: ["mcp:read"],
			appWebUrl: "http://localhost:5173",
		},
		dependencies: {
			daos: {
				apiKeyDao: {
					findByHash: async () => ({
						id: "key-mcp-1",
						orgId: "org-mcp-1",
						createdById: "creator-1",
						scopes: ["read"],
						revokedAt: null,
						lastUsedAt: new Date(),
					}),
					touchLastUsed: async () => {},
				},
				memberDao: {},
				aiToolCallDao: undefined,
			},
			services: {
				planService: {
					getPlanForOrg: async () => {
						capturedMeta = { ...currentRequestMeta() };
						return "free";
					},
				},
			},
			apiRateLimiters: {
				free: { limit: async () => ({ success: false }) },
			},
			ai: { capabilities: { list: () => [] } },
		} as unknown as Dependencies,
	});
	const app = new Hono();
	app.all("/mcp", endpoint);

	const res = await runWithRequestMeta(
		{ requestId: "req-mcp", ipAddress: null, userAgent: null },
		async () =>
			app.request("/mcp", {
				method: "POST",
				headers: { authorization: "Bearer sk_mcp_test" },
			}),
	);
	assert.equal(res.status, 429);
	assert.equal(capturedMeta?.orgId, "org-mcp-1");
	assert.equal(capturedMeta?.authMethod, "api_key");
	assert.equal(capturedMeta?.apiKeyId, "key-mcp-1");
});

test("featurePlatform throws when two modules contribute the same key", () => {
	assert.throws(
		() =>
			featurePlatform({}, [
				{ id: "first", platform: () => ({ mcpEnv: { MCP_ENABLED: "true" } }) },
				{
					id: "second",
					platform: () => ({ mcpEnv: { MCP_ENABLED: "false" } }),
				},
			]),
		/"mcpEnv" contributed by both first and second/,
	);
});

test("requireOrgMember freeze exemption handles percent-encoded orgId", async () => {
	const app = new Hono();
	app.onError(createErrorHandler("test"));
	app.use("/api/orgs/:orgId/*", async (c, next) => {
		c.set("session" as never, { user: { id: "user-1" } } as never);
		await next();
	});
	app.use(
		"/api/orgs/:orgId/*",
		requireOrgMember(
			{
				findByOrgAndUser: async () => ({ role: "owner", frozen: true }),
			} as never,
			{ freezeWriteExempt: ["/billing"] },
		),
	);
	app.post("/api/orgs/:orgId/billing/checkout", (c) => c.json({ ok: true }));
	app.post("/api/orgs/:orgId/projects", (c) => c.json({ ok: true }));

	const billingRes = await app.request("/api/orgs/org%201/billing/checkout", {
		method: "POST",
	});
	assert.equal(billingRes.status, 200);

	const blockedRes = await app.request("/api/orgs/org%201/projects", {
		method: "POST",
	});
	assert.equal(blockedRes.status, 403);
	const blockedBody = (await blockedRes.json()) as {
		ok: boolean;
		error: { code: string };
	};
	assert.equal(blockedBody.error.code, ApiErrorCode.ORG_FROZEN);
});

test("url helpers enforce strict https/loopback validation", () => {
	assert.equal(isLoopbackHost("LOCALHOST."), true);
	assert.equal(isLoopbackHost("127.0.0.1"), true);
	assert.equal(isLoopbackHost("[::1]"), true);
	assert.equal(isLoopbackHost("example.com"), false);

	assert.equal(
		validateStrictHttpUrl("https://hub.example.com/", "HUB_URL"),
		"https://hub.example.com",
	);
	assert.equal(
		validateStrictHttpUrl("http://127.0.0.1:8787/", "HUB_URL"),
		"http://127.0.0.1:8787",
	);
	assert.equal(
		validateStrictHttpUrl("https://hub.example.com/app?tab=1", "HUB_URL", {
			allowSearch: true,
		}),
		"https://hub.example.com/app?tab=1",
	);
	assert.throws(() => validateStrictHttpUrl("http://example.com", "HUB_URL"));
	assert.throws(() =>
		validateStrictHttpUrl("https://user:pass@example.com", "HUB_URL"),
	);
	assert.throws(() =>
		validateStrictHttpUrl("https://*.example.com", "HUB_URL"),
	);
	assert.throws(() =>
		validateStrictHttpUrl("https://example.com?a=1", "HUB_URL"),
	);
	assert.throws(() =>
		validateStrictHttpUrl("https://example.com#frag", "HUB_URL"),
	);
});

test("createApp logs matched route templates and emits template paths to analytics without leaking raw IDs", async () => {
	const created = createApp(
		basePlatform({
			analyticsConfig: {
				POSTHOG_ENABLED: "true",
				POSTHOG_API_KEY: "phc_test",
				POSTHOG_API_SAMPLE_RATE: "1",
			},
		}),
	);
	const captured: Array<{
		event: string;
		properties?: Record<string, unknown>;
	}> = [];
	created.analytics.capture = (input) => {
		captured.push({ event: input.event, properties: input.properties });
	};
	created.analytics.flush = async () => {};

	const logEntries: Array<Record<string, unknown>> = [];
	const origInfo = console.info;
	const origWarn = console.warn;
	const record = (...args: unknown[]) => {
		try {
			logEntries.push(JSON.parse(String(args[0])) as Record<string, unknown>);
		} catch {
			// ignore non-JSON lines from third-party libraries
		}
	};
	console.info = record;
	console.warn = record;
	try {
		await created.app.request("/api/bootstrap");
		await created.app.request("/api/orgs/secret-org-id/projects");
		await created.app.request("/api/v1/projects");
		await created.app.request("/does-not-exist/secret-id");
	} finally {
		console.info = origInfo;
		console.warn = origWarn;
	}

	const httpLogs = logEntries.filter((e) => e.msg === "http request");
	assert.deepEqual(
		httpLogs.map((e) => e.route),
		["/api/bootstrap", "/api/orgs/:orgId/projects", "/api/v1/projects", "/*"],
	);
	for (const entry of httpLogs) {
		assert.equal(String(entry.route).includes("secret-org-id"), false);
		assert.equal(String(entry.route).includes("secret-id"), false);
	}

	const apiEvents = captured.filter((e) => e.event === "api.request");
	assert.deepEqual(
		apiEvents.map((e) => e.properties?.path),
		["/api/bootstrap", "/api/orgs/:orgId/projects", "/api/v1/projects"],
	);
});

test("logger enforces depth/array/object/buffer bounds, survives throwing getters, honors LOG_LEVEL, and matches audit redaction", () => {
	const lines: Array<Record<string, unknown>> = [];
	const log = createLogger({
		level: "info",
		sink: (_level, line) => {
			lines.push(JSON.parse(line) as Record<string, unknown>);
		},
	});

	const deep = { a: { b: { c: { d: { e: { f: { g: "too-deep" } } } } } } };
	const bigArray = Array.from({ length: 55 }, (_, i) => i);
	const bigObject = Object.fromEntries(
		Array.from({ length: 55 }, (_, i) => [`k${i}`, i]),
	);
	const throwing = {
		ok: true,
		get boom() {
			throw new Error("getter failed");
		},
	};
	const rootErr = new Error(
		"db failed postgres://admin:s3cret@db.internal:5432/app",
		{
			cause: new Error(
				"redis://:redispass@cache.internal:6379 whsec_1234567890 re_1234567890",
			),
		},
	);

	log.error("redaction-check", {
		prompt: "private prompt",
		otp: "123456",
		credential: "cred",
		content: "file body",
		tokenHash: "abc",
		token_hash: "def",
		jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345",
		httpsUrl: "https://user:pass@example.com/hook",
		bytes: new Uint8Array([1, 2, 3, 4]),
		deep,
		bigArray,
		bigObject,
		err: rootErr,
	});
	log.error("throwing-getter", { throwing });

	assert.equal(lines.length, 2);
	const entry = lines[0];
	assert.equal(entry.prompt, "[redacted]");
	assert.equal(entry.otp, "[redacted]");
	assert.equal(entry.credential, "[redacted]");
	assert.equal(entry.content, "[redacted]");
	assert.equal(entry.tokenHash, "[redacted]");
	assert.equal(entry.token_hash, "[redacted]");
	assert.equal(entry.jwt, "[redacted]");
	assert.equal(entry.httpsUrl, "https://[REDACTED]@example.com/hook");
	assert.deepEqual(entry.bytes, { type: "Uint8Array", byteLength: 4 });
	assert.equal(
		(
			(
				(
					(
						(
							(entry.deep as Record<string, unknown>).a as Record<
								string,
								unknown
							>
						).b as Record<string, unknown>
					).c as Record<string, unknown>
				).d as Record<string, unknown>
			).e as Record<string, unknown>
		).f,
		"[truncated]",
	);
	const arr = entry.bigArray as unknown[];
	assert.equal(arr.length, 50);
	const obj = entry.bigObject as Record<string, unknown>;
	assert.equal(Object.keys(obj).length, 50);
	assert.equal(lines[1]?.serializationError, true);
	const serializedErr = entry.err as {
		message: string;
		cause: { message: string };
	};
	assert.equal(
		serializedErr.message,
		"db failed postgres://[REDACTED]@db.internal:5432/app",
	);
	assert.equal(
		serializedErr.cause.message,
		"redis://[REDACTED]@cache.internal:6379 [redacted] [redacted]",
	);

	// Verify dynamic global LOG_LEVEL filtering via setLogLevel.
	const globalLines: string[] = [];
	const globalLog = createLogger({
		sink: (_level, line) => globalLines.push(line),
	});
	setLogLevel("warn");
	try {
		globalLog.info("suppressed");
		globalLog.warn("kept");
	} finally {
		setLogLevel(undefined);
	}
	assert.equal(globalLines.length, 1);
	assert.equal((JSON.parse(globalLines[0]) as { msg: string }).msg, "kept");
});

test("createJsonCache deletes on non-positive TTL and rejects non-finite TTL", async () => {
	const writes: Array<{ key: string; ttl?: number }> = [];
	const removes: string[] = [];
	const cache = createJsonCache({
		label: "test-kv",
		read: async () => null,
		write: async (key, _json, ttl) => {
			writes.push({ key, ttl });
		},
		remove: async (key) => {
			removes.push(key);
		},
	});

	assert.equal(await cache.set("zero", 1, { ttlSeconds: 0 }), true);
	assert.equal(await cache.set("neg", 1, { ttlSeconds: -5 }), true);
	assert.deepEqual(removes, ["zero", "neg"]);
	assert.equal(writes.length, 0);

	assert.equal(await cache.set("nan", 1, { ttlSeconds: Number.NaN }), false);
	assert.equal(
		await cache.set("inf", 1, { ttlSeconds: Number.POSITIVE_INFINITY }),
		false,
	);
	assert.equal(writes.length, 0);

	assert.equal(await cache.set("small", 1, { ttlSeconds: 5 }), true);
	assert.deepEqual(writes, [{ key: "small", ttl: 30 }]);
});

test("isAiChatStreamRequest matches only POST /api/orgs/:orgId/ai/chat", () => {
	assert.equal(isAiChatStreamRequest("POST", "/api/orgs/o1/ai/chat"), true);
	assert.equal(isAiChatStreamRequest("POST", "/api/orgs/o1/ai/chat/"), true);
	assert.equal(isAiChatStreamRequest("GET", "/api/orgs/o1/ai/chat"), false);
	assert.equal(isAiChatStreamRequest("GET", "/api/auth/foo/ai/chat"), false);
	assert.equal(isAiChatStreamRequest("POST", "/api/auth/foo/ai/chat"), false);
	assert.equal(
		isAiChatStreamRequest("POST", "/api/orgs/o1/extra/ai/chat"),
		false,
	);
});

test("requireAuth and internal-billing patch request metadata", async () => {
	const authApp = new Hono();
	authApp.use(
		"*",
		requireAuth({
			api: {
				getSession: async () => ({ user: { id: "u-session-1" } }),
			},
		} as never),
	);
	authApp.get("/me", (c) => c.json(currentRequestMeta() ?? {}));

	const authRes = await runWithRequestMeta(
		{ requestId: "req-session", ipAddress: null, userAgent: null },
		async () => authApp.request("/me"),
	);
	const authMeta = (await authRes.json()) as Record<string, unknown>;
	assert.equal(authMeta.userId, "u-session-1");
	assert.equal(authMeta.authMethod, "session");

	let capturedOrgId: string | null | undefined;
	const internalApp = createInternalBillingRoutes({
		internalServiceToken: "internal-service-token-123456",
		plans: {
			getPlanForOrg: async () => {
				capturedOrgId = currentRequestMeta()?.orgId;
				return "free";
			},
		},
		quota: {
			overview: async () => ({
				meters: [],
				credits: { balance: 0, reserved: 0, available: 0 },
			}),
			authorize: async () => {
				capturedOrgId = currentRequestMeta()?.orgId;
				return { id: "res-1", status: "reserved" } as never;
			},
			authorizeStorage: async () => null,
			settleWithOutcome: async () => true,
			release: async () => {},
			reconcileGauge: async () => {},
		},
	});
	const entRes = await runWithRequestMeta(
		{ requestId: "req-ib-1", ipAddress: null, userAgent: null },
		async () =>
			internalApp.request("/orgs/org-ib-1/entitlements", {
				headers: { authorization: "Bearer internal-service-token-123456" },
			}),
	);
	assert.equal(entRes.status, 200);
	assert.equal(capturedOrgId, "org-ib-1");

	capturedOrgId = undefined;
	const authzRes = await runWithRequestMeta(
		{ requestId: "req-ib-2", ipAddress: null, userAgent: null },
		async () =>
			internalApp.request("/quota/authorize", {
				method: "POST",
				headers: {
					authorization: "Bearer internal-service-token-123456",
					"content-type": "application/json",
				},
				body: JSON.stringify({
					orgId: "org-ib-2",
					meter: "ai.tokens",
					quantity: 100,
					idempotencyKey: "key-12345678",
				}),
			}),
	);
	assert.equal(authzRes.status, 200);
	assert.equal(capturedOrgId, "org-ib-2");
});
