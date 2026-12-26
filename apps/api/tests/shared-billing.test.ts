import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ApiErrorCode, PLANS } from "@workspace/shared";
import type Stripe from "stripe";
import { createApp } from "../src/app";
import { timingSafeEqualString } from "../src/core/lib/crypto";
import {
	createRemoteBillingClient,
	MIN_INTERNAL_SERVICE_TOKEN_LENGTH,
	resolveBillingModeConfig,
} from "../src/core/lib/remote-billing";
import type { AppPlatform } from "../src/core/platform/types";
import { seedOrganization, seedUser } from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

const HUB_API_ORIGIN = "http://localhost:8787";
const HUB_WEB_ORIGIN = "http://localhost:5173";
const CLIENT_API_ORIGIN = "http://localhost:4000";
const CLIENT_WEB_ORIGIN = "http://localhost:5174";
const SERVICE_TOKEN = "hub-internal-service-token-0123456789abcdef";

const memoryCache = () => {
	const store = new Map<string, unknown>();
	return {
		get: async (key: string) =>
			store.has(key) ? (store.get(key) as never) : null,
		set: async (key: string, value: unknown) => {
			store.set(key, value);
			return true;
		},
		delete: async (key: string) => store.delete(key),
	};
};

const createPlatform = ({
	apiOrigin,
	webOrigin,
	authSecret,
	billingMode,
}: {
	apiOrigin: string;
	webOrigin: string;
	authSecret: string;
	billingMode: ReturnType<typeof resolveBillingModeConfig>;
}) => {
	const { db, sqlite } = createTestDb();
	const platform: AppPlatform = {
		runtime: "server",
		dialect: "sqlite",
		db,
		cache: memoryCache(),
		storage: null,
		webhookQueue: null,
		stripeSetup: { status: "disabled", context: null },
		billingMockEnabled: true,
		billingMode,
		aiConfig: {},
		appWebUrl: webOrigin,
		resolvePublicApiUrl: () => apiOrigin,
		trustedOrigins: [webOrigin, apiOrigin],
		social: {
			github: { clientId: "", clientSecret: "" },
			google: { clientId: "", clientSecret: "" },
		},
		mcpEnv: {
			MCP_ENABLED: "false",
			APP_WEB_URL: webOrigin,
			BETTER_AUTH_URL: apiOrigin,
		},
		oauthProviderEnv: {
			OAUTH_PROVIDER_ENABLED: "false",
			APP_WEB_URL: webOrigin,
			BETTER_AUTH_URL: apiOrigin,
		},
		authSecret,
		authBaseURL: apiOrigin,
		allowFirstUserAdmin: true,
		allowInsecureLogging: true,
	};
	return { platform, db, sqlite };
};

const withHubFetchRouter = async (
	handler: (request: Request) => Response | Promise<Response>,
	run: () => Promise<void>,
) => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const targetUrl =
				input instanceof Request
					? new URL(input.url)
					: input instanceof URL
						? input
						: new URL(input);
			if (targetUrl.origin === HUB_API_ORIGIN) {
				const request =
					input instanceof Request && !init
						? input
						: new Request(targetUrl.toString(), {
								method:
									init?.method ??
									(input instanceof Request ? input.method : "GET"),
								headers:
									init?.headers ??
									(input instanceof Request ? input.headers : undefined),
								body:
									init?.body ??
									(input instanceof Request &&
									input.method !== "GET" &&
									input.method !== "HEAD"
										? await input.clone().arrayBuffer()
										: undefined),
								redirect: init?.redirect ?? "manual",
							});
				return handler(request);
			}
			return originalFetch(input, init);
		},
		originalFetch,
	) as typeof fetch;
	try {
		await run();
	} finally {
		globalThis.fetch = originalFetch;
	}
};

const parseSetCookies = (response: Response): string[] =>
	typeof response.headers.getSetCookie === "function"
		? response.headers.getSetCookie()
		: [response.headers.get("set-cookie") ?? ""].filter(Boolean);

const mergeCookies = (...sources: Array<string | Response>): string => {
	const jar = new Map<string, string>();
	for (const source of sources) {
		const rawList =
			typeof source === "string"
				? source.split(";")
				: parseSetCookies(source).map((entry) => entry.split(";")[0] ?? "");
		for (const item of rawList) {
			const trimmed = item.trim();
			const eqIdx = trimmed.indexOf("=");
			if (eqIdx <= 0) continue;
			jar.set(trimmed.slice(0, eqIdx), trimmed.slice(eqIdx + 1));
		}
	}
	return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
};

test("timingSafeEqualString compares strings constant-time across lengths", async () => {
	assert.equal(await timingSafeEqualString("", ""), true);
	assert.equal(await timingSafeEqualString(SERVICE_TOKEN, SERVICE_TOKEN), true);
	assert.equal(
		await timingSafeEqualString(
			SERVICE_TOKEN,
			`${SERVICE_TOKEN.slice(0, -1)}x`,
		),
		false,
	);
	assert.equal(
		await timingSafeEqualString(SERVICE_TOKEN, `${SERVICE_TOKEN}extra`),
		false,
	);
	assert.equal(await timingSafeEqualString("", "non-empty"), false);
});

test("resolveBillingModeConfig validates defaults, hub tokens, and remote client env strictly", () => {
	assert.deepEqual(resolveBillingModeConfig({}), {
		mode: "local",
		internalServiceToken: null,
		remote: null,
	});

	assert.deepEqual(
		resolveBillingModeConfig({
			INTERNAL_SERVICE_TOKEN: SERVICE_TOKEN,
		}),
		{
			mode: "local",
			internalServiceToken: SERVICE_TOKEN,
			remote: null,
		},
	);

	assert.deepEqual(
		resolveBillingModeConfig({
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://hub.example.com///",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
		}),
		{
			mode: "remote",
			internalServiceToken: null,
			remote: {
				url: "https://hub.example.com",
				token: SERVICE_TOKEN,
				timeoutMs: 5000,
			},
		},
	);

	const loopbackCapped = resolveBillingModeConfig({
		BILLING_MODE: "remote",
		BILLING_REMOTE_URL: "http://127.0.0.1:8787/",
		BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
		BILLING_REMOTE_TIMEOUT_MS: "99999",
	});
	assert.equal(loopbackCapped.remote?.url, "http://127.0.0.1:8787");
	assert.equal(loopbackCapped.remote?.timeoutMs, 30000);

	const shortToken = "x".repeat(MIN_INTERNAL_SERVICE_TOKEN_LENGTH - 1);
	for (const badEnv of [
		{ BILLING_MODE: "hybrid" },
		{ INTERNAL_SERVICE_TOKEN: shortToken },
		{ BILLING_MODE: "remote" },
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://hub.example.com",
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://hub.example.com",
			BILLING_REMOTE_TOKEN: shortToken,
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "http://hub.example.com",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://user:pass@hub.example.com",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://hub.example.com?foo=bar",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://hub.example.com#frag",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://*.example.com",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://hub.example.com",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
			BILLING_REMOTE_TIMEOUT_MS: "0",
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://hub.example.com",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
			BILLING_REMOTE_TIMEOUT_MS: "12.5",
		},
		{
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: "https://hub.example.com",
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
			BILLING_REMOTE_TIMEOUT_MS: "-100",
		},
	]) {
		assert.throws(
			() => resolveBillingModeConfig(badEnv),
			`expected throw for ${JSON.stringify(badEnv)}`,
		);
	}
});

test("hub fails closed with 404 when INTERNAL_SERVICE_TOKEN is unset and 401 on bad/missing auth", async () => {
	const unconfiguredHub = createPlatform({
		apiOrigin: HUB_API_ORIGIN,
		webOrigin: HUB_WEB_ORIGIN,
		authSecret: "hub-secret-key-that-is-at-least-32-chars-long!!",
		billingMode: resolveBillingModeConfig({}),
	});
	const configuredHub = createPlatform({
		apiOrigin: HUB_API_ORIGIN,
		webOrigin: HUB_WEB_ORIGIN,
		authSecret: "hub-secret-key-that-is-at-least-32-chars-long!!",
		billingMode: resolveBillingModeConfig({
			INTERNAL_SERVICE_TOKEN: SERVICE_TOKEN,
		}),
	});
	try {
		const unconfiguredApp = createApp(unconfiguredHub.platform).app;
		const disabledRes = await unconfiguredApp.request(
			`${HUB_API_ORIGIN}/internal/billing/orgs/org-1/entitlements`,
		);
		assert.equal(disabledRes.status, 404);

		const configuredApp = createApp(configuredHub.platform).app;
		for (const headers of [
			{},
			{ authorization: "Basic abc" },
			{ authorization: "Bearer" },
			{ authorization: "Bearer wrong-token-value-0123456789abcdef" },
			{ authorization: `Bearer ${SERVICE_TOKEN} extra` },
		] as Record<string, string>[]) {
			const res = await configuredApp.request(
				`${HUB_API_ORIGIN}/internal/billing/orgs/org-1/entitlements`,
				{ headers },
			);
			assert.equal(res.status, 401);
		}

		// Public discovery endpoints never expose INTERNAL_SERVICE_TOKEN.
		for (const path of ["/api/config", "/api/oauth/providers"]) {
			const res = await configuredApp.request(`${HUB_API_ORIGIN}${path}`);
			assert.equal(res.status, 200);
			const text = await res.text();
			assert.ok(!text.includes(SERVICE_TOKEN), `${path} leaked service token`);
		}
	} finally {
		unconfiguredHub.sqlite.close();
		configuredHub.sqlite.close();
	}
});

test("end-to-end Hub <-> Remote Client billing, quota idempotency, usage sink, error propagation, and fail-closed guards", async () => {
	const hub = createPlatform({
		apiOrigin: HUB_API_ORIGIN,
		webOrigin: HUB_WEB_ORIGIN,
		authSecret: "hub-secret-key-that-is-at-least-32-chars-long!!",
		billingMode: resolveBillingModeConfig({
			INTERNAL_SERVICE_TOKEN: SERVICE_TOKEN,
		}),
	});
	const client = createPlatform({
		apiOrigin: CLIENT_API_ORIGIN,
		webOrigin: CLIENT_WEB_ORIGIN,
		authSecret: "client-secret-key-that-is-at-least-32-chars!!",
		billingMode: resolveBillingModeConfig({
			BILLING_MODE: "remote",
			BILLING_REMOTE_URL: HUB_API_ORIGIN,
			BILLING_REMOTE_TOKEN: SERVICE_TOKEN,
		}),
	});

	try {
		const hubCreated = createApp(hub.platform);
		const hubApp = hubCreated.app;
		const orgId = "org-shared";
		const otherOrgId = "org-independent";
		seedOrganization(hub.sqlite, { id: orgId, slug: "shared" });
		seedOrganization(hub.sqlite, { id: otherOrgId, slug: "independent" });
		seedOrganization(client.sqlite, { id: orgId, slug: "shared" });
		seedOrganization(client.sqlite, { id: otherOrgId, slug: "independent" });

		// Sign up first user on Hub (becomes admin) to test real admin quota API.
		const signUpRes = await hubApp.request(
			`${HUB_API_ORIGIN}/api/auth/sign-up/email`,
			{
				method: "POST",
				headers: {
					origin: HUB_WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					email: "admin@example.com",
					name: "Hub Admin",
					password: "Password123!Strong",
				}),
			},
		);
		assert.equal(signUpRes.status, 200);
		const adminCookie = mergeCookies(signUpRes);

		// Upgrade org-shared to pro on Hub via mock checkout.
		await hubCreated.dependencies.services.billingService.createCheckout(
			orgId,
			HUB_WEB_ORIGIN,
		);

		// Configure hybrid AI policy (included 100 tokens, 1 credit per 100 tokens)
		// and hybrid storage policy (included 1000 bytes, 1 credit per 1000 bytes)
		// + grant 5 credits via Hub admin HTTP endpoints.
		const policyAiRes = await hubApp.request(
			`${HUB_API_ORIGIN}/api/admin/orgs/${orgId}/quota`,
			{
				method: "PUT",
				headers: {
					cookie: adminCookie,
					origin: HUB_WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					meter: "ai.tokens",
					mode: "hybrid",
					included: 100,
					creditRate: 100,
				}),
			},
		);
		assert.equal(policyAiRes.status, 200);

		const policyStorageRes = await hubApp.request(
			`${HUB_API_ORIGIN}/api/admin/orgs/${orgId}/quota`,
			{
				method: "PUT",
				headers: {
					cookie: adminCookie,
					origin: HUB_WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					meter: "storage.bytes",
					mode: "hybrid",
					included: 1000,
					creditRate: 1000,
				}),
			},
		);
		assert.equal(policyStorageRes.status, 200);

		const creditRes = await hubApp.request(
			`${HUB_API_ORIGIN}/api/admin/orgs/${orgId}/credits`,
			{
				method: "POST",
				headers: {
					cookie: adminCookie,
					origin: HUB_WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					amount: 5,
					reason: "Shared plan top-up",
					idempotencyKey: "grant-shared-5",
				}),
			},
		);
		assert.equal(creditRes.status, 200);

		await withHubFetchRouter(
			(req) => hubApp.request(req),
			async () => {
				seedUser(client.sqlite, { id: "user-1" });
				const clientCreated = createApp(client.platform);
				const { planService, billingService, quotaService } =
					clientCreated.dependencies.services;
				const aiUsageService = (
					clientCreated.dependencies.services as {
						aiUsageService?: {
							monthSummary: (
								orgId: string,
								plan: "free" | "pro",
							) => Promise<{
								requests: number;
								inputTokens: number;
								outputTokens: number;
								toolCalls: number;
							}>;
						};
					}
				).aiUsageService;

				// 1. Remote client must NOT expose /internal/billing/*.
				const proxyRes = await clientCreated.app.request(
					`${CLIENT_API_ORIGIN}/internal/billing/orgs/${orgId}/entitlements`,
					{ headers: { authorization: `Bearer ${SERVICE_TOKEN}` } },
				);
				assert.equal(proxyRes.status, 404);

				// 2. Plan & billing overview reflect Hub state.
				assert.equal(await planService.getPlanForOrg(orgId), "pro");
				const billing = await billingService.getBilling(orgId);
				assert.equal(billing.plan, "pro");
				assert.equal(billing.stripeEnabled, false);
				assert.equal(billing.mockMode, false);
				assert.equal(billing.credits.balance, 5);
				assert.equal(billing.credits.available, 5);
				assert.equal(billing.limits.aiMonthlyTokens, 100);
				assert.equal(billing.limits.storageBytes, 1000);

				// 3. Idempotent authorize: replay returns same reservation id without double hold.
				const firstHold = await quotaService.authorize({
					orgId,
					meter: "ai.tokens",
					quantity: 250,
					idempotencyKey: "ai:msg-1",
					actor: { actorType: "user", actorId: "user-1" },
					dimensions: { surface: "chat" },
				});
				const replayHold = await quotaService.authorize({
					orgId,
					meter: "ai.tokens",
					quantity: 250,
					idempotencyKey: "ai:msg-1",
				});
				assert.equal(replayHold.id, firstHold.id);
				assert.equal(replayHold.status, "held");

				const afterHold =
					await hubCreated.dependencies.services.quotaService.overview(orgId);
				assert.equal(
					afterHold.meters.find((m) => m.meter === "ai.tokens")?.reserved,
					100,
				);
				// Remaining 150 tokens at 100 tokens/credit => 2 credits held.
				assert.equal(afterHold.credits.reserved, 2);

				// 4. settleWithOutcome returns true once, runs local AI usage sink once,
				// and replay returns false without double-counting or double-charging.
				const wonFirst = await quotaService.settleWithOutcome({
					orgId,
					idempotencyKey: "ai:msg-1",
					actualQuantity: 250,
					aiUsage: {
						userId: "user-1",
						inputTokens: 150,
						outputTokens: 100,
						toolCalls: 1,
					},
				});
				assert.equal(wonFirst, true);
				const wonReplay = await quotaService.settleWithOutcome({
					orgId,
					idempotencyKey: "ai:msg-1",
					actualQuantity: 250,
					aiUsage: {
						userId: "user-1",
						inputTokens: 150,
						outputTokens: 100,
						toolCalls: 1,
					},
				});
				assert.equal(wonReplay, false);

				if (aiUsageService) {
					const clientUsage = await aiUsageService.monthSummary(orgId, "pro");
					assert.equal(clientUsage.requests, 1);
					assert.equal(clientUsage.inputTokens, 150);
					assert.equal(clientUsage.outputTokens, 100);
					assert.equal(clientUsage.toolCalls, 1);
				}

				const afterSettle =
					await hubCreated.dependencies.services.quotaService.overview(orgId);
				assert.equal(
					afterSettle.meters.find((m) => m.meter === "ai.tokens")?.used,
					100,
				);
				assert.equal(
					afterSettle.meters.find((m) => m.meter === "ai.tokens")?.reserved,
					0,
				);
				assert.equal(afterSettle.credits.balance, 3);
				assert.equal(afterSettle.credits.reserved, 0);

				// 5. release frees a held reservation.
				await quotaService.authorize({
					orgId,
					meter: "ai.tokens",
					quantity: 200,
					idempotencyKey: "ai:msg-release",
				});
				assert.equal(
					(await hubCreated.dependencies.services.quotaService.overview(orgId))
						.credits.reserved,
					2,
				);
				await quotaService.release({
					orgId,
					idempotencyKey: "ai:msg-release",
				});
				assert.equal(
					(await hubCreated.dependencies.services.quotaService.overview(orgId))
						.credits.reserved,
					0,
				);

				// 6. Exceeding AI quota propagates AI_QUOTA_EXCEEDED straight through client.
				await assert.rejects(
					quotaService.authorize({
						orgId,
						meter: "ai.tokens",
						quantity: 500,
						idempotencyKey: "ai:too-much",
					}),
					(error: unknown) =>
						error instanceof ApiError &&
						error.code === ApiErrorCode.AI_QUOTA_EXCEEDED &&
						error.status === 429,
				);

				// 7. Storage authorize + settle + reconcileGauge work end-to-end.
				// Hybrid policy: 1000 bytes included, 1 credit per 1000 bytes above.
				// 0 -> 2500 reserves ceil(1500/1000) = 2 credits.
				const storageHold = await quotaService.authorizeStorage({
					orgId,
					currentBytes: 0,
					incomingBytes: 2500,
					idempotencyKey: "upload:file-1",
					actor: { actorType: "user", actorId: "user-1" },
				});
				assert.ok(storageHold);
				assert.equal(
					(await hubCreated.dependencies.services.quotaService.overview(orgId))
						.credits.reserved,
					2,
				);
				await quotaService.settle({
					orgId,
					idempotencyKey: "upload:file-1",
					actualQuantity: 0,
					consumeAll: true,
				});
				assert.equal(
					(await hubCreated.dependencies.services.quotaService.overview(orgId))
						.credits.balance,
					1,
				);
				// Deleting the file refunds the 2 credits via reconcileGauge.
				await quotaService.reconcileGauge({
					orgId,
					previousBytes: 2500,
					nextBytes: 0,
					sourceId: "file-1",
					actor: { actorType: "user", actorId: "user-1" },
				});
				assert.equal(
					(await hubCreated.dependencies.services.quotaService.overview(orgId))
						.credits.balance,
					3,
				);

				// Exceeding storage quota on independent org propagates STORAGE_QUOTA_EXCEEDED.
				await assert.rejects(
					quotaService.authorizeStorage({
						orgId: otherOrgId,
						currentBytes: PLANS.free.storageBytes,
						incomingBytes: 1,
						idempotencyKey: "upload:overflow",
					}),
					(error: unknown) =>
						error instanceof ApiError &&
						error.code === ApiErrorCode.STORAGE_QUOTA_EXCEEDED &&
						error.status === 403,
				);

				// 8. Local billing and admin mutations fail closed with 403.
				for (const action of [
					() => billingService.createCheckout(orgId, CLIENT_WEB_ORIGIN),
					() => billingService.createPortal(orgId, CLIENT_WEB_ORIGIN),
					() => billingService.handleWebhookEvent({} as Stripe.Event),
					() =>
						quotaService.adjustCredits({
							orgId,
							amount: 10,
							reason: "local attempt",
							idempotencyKey: "local-attempt",
							actor: { actorType: "system" },
						}),
					() =>
						quotaService.setPolicy({
							orgId,
							meter: "ai.tokens",
							policy: { mode: "independent", included: -1, creditRate: 1000 },
							actor: { actorType: "system" },
						}),
				]) {
					await assert.rejects(
						action,
						(error: unknown) =>
							error instanceof ApiError &&
							error.code === ApiErrorCode.FORBIDDEN &&
							error.status === 403,
					);
				}

				const stripeWebhookRes = await clientCreated.app.request(
					`${CLIENT_API_ORIGIN}/api/stripe/webhook`,
					{ method: "POST", body: "{}" },
				);
				assert.equal(stripeWebhookRes.status, 403);
			},
		);

		// 9. Bad BILLING_REMOTE_TOKEN fails closed with UNAUTHORIZED (never falls back to free).
		await withHubFetchRouter(
			(req) => hubApp.request(req),
			async () => {
				const badClient = createRemoteBillingClient({
					url: HUB_API_ORIGIN,
					token: "wrong-remote-service-token-0123456789abcdef",
					timeoutMs: 5000,
				});
				await assert.rejects(
					badClient.planSource.load(orgId),
					(error: unknown) =>
						error instanceof ApiError &&
						error.code === ApiErrorCode.UNAUTHORIZED &&
						error.status === 401,
				);
			},
		);

		// 10. Hub unreachable or returning non-JSON fails closed with SERVICE_UNAVAILABLE.
		await withHubFetchRouter(
			async () => {
				throw new Error("ECONNREFUSED");
			},
			async () => {
				const offlineClient = createRemoteBillingClient({
					url: HUB_API_ORIGIN,
					token: SERVICE_TOKEN,
					timeoutMs: 5000,
				});
				await assert.rejects(
					offlineClient.getEntitlements(orgId),
					(error: unknown) =>
						error instanceof ApiError &&
						error.code === ApiErrorCode.SERVICE_UNAVAILABLE &&
						error.status === 503,
				);
			},
		);

		await withHubFetchRouter(
			async () =>
				new Response("<html>502 Bad Gateway</html>", {
					status: 502,
					headers: { "content-type": "text/html" },
				}),
			async () => {
				const badGatewayClient = createRemoteBillingClient({
					url: HUB_API_ORIGIN,
					token: SERVICE_TOKEN,
					timeoutMs: 5000,
				});
				await assert.rejects(
					badGatewayClient.authorize({
						orgId,
						meter: "ai.tokens",
						quantity: 10,
						idempotencyKey: "bad-gateway",
					}),
					(error: unknown) =>
						error instanceof ApiError &&
						error.code === ApiErrorCode.SERVICE_UNAVAILABLE &&
						error.status === 503,
				);
			},
		);
	} finally {
		hub.sqlite.close();
		client.sqlite.close();
	}
});
