import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { createAuth } from "../src/core/lib/auth";
import { createErrorHandler } from "../src/core/lib/on-error";
import {
	publicTurnstileConfig,
	resolveTurnstileConfig,
	verifyTurnstileToken,
} from "../src/core/lib/turnstile";
import {
	CAPTCHA_RESPONSE_HEADER,
	requireTurnstile,
} from "../src/core/middleware/turnstile";
import { createCaptchaRoutes } from "../src/core/routes/captcha";
import type { AuthPolicyService } from "../src/core/services/auth-policy.service";
import { createTestDb } from "./helpers/test-db";

const noopPolicy = {
	promoteFirstAdmin: async () => {},
} as unknown as AuthPolicyService;

test("resolveTurnstileConfig handles disabled, misconfigured, and enabled states", () => {
	assert.deepEqual(resolveTurnstileConfig(undefined), { status: "disabled" });
	assert.deepEqual(resolveTurnstileConfig({ siteKey: "", secretKey: "   " }), {
		status: "disabled",
	});

	const onlySite = resolveTurnstileConfig({ siteKey: "site-only" });
	assert.equal(onlySite.status, "misconfigured");
	const onlySecret = resolveTurnstileConfig({ secretKey: "secret-only" });
	assert.equal(onlySecret.status, "misconfigured");

	const enabled = resolveTurnstileConfig({
		siteKey: " site-key ",
		secretKey: " secret-key ",
	});
	assert.equal(enabled.status, "enabled");
	if (enabled.status === "enabled") {
		assert.equal(enabled.siteKey, "site-key");
		assert.equal(enabled.secretKey, "secret-key");
	}
});

test("publicTurnstileConfig only exposes siteKey when fully enabled", () => {
	assert.deepEqual(publicTurnstileConfig(undefined), {
		enabled: false,
		siteKey: null,
	});
	assert.deepEqual(publicTurnstileConfig({ siteKey: "only-site" }), {
		enabled: false,
		siteKey: null,
	});
	assert.deepEqual(
		publicTurnstileConfig({ siteKey: "pk_test", secretKey: "sk_test" }),
		{ enabled: true, siteKey: "pk_test" },
	);
});

test("GET /api/captcha/config returns public Turnstile configuration", async () => {
	const disabledApp = createCaptchaRoutes();
	const disabledRes = await disabledApp.request("/api/captcha/config");
	assert.equal(disabledRes.status, 200);
	assert.deepEqual(await disabledRes.json(), {
		ok: true,
		data: { enabled: false, siteKey: null },
	});

	const enabledApp = createCaptchaRoutes({
		siteKey: "1x00000000000000000000AA",
		secretKey: "1x0000000000000000000000000000000AA",
	});
	const enabledRes = await enabledApp.request("/api/captcha/config");
	assert.equal(enabledRes.status, 200);
	assert.deepEqual(await enabledRes.json(), {
		ok: true,
		data: { enabled: true, siteKey: "1x00000000000000000000AA" },
	});
});

test("verifyTurnstileToken validates success, error codes, and fail-closed errors", async () => {
	let capturedBody = "";
	const okFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		capturedBody = String(init?.body ?? "");
		return new Response(JSON.stringify({ success: true }), { status: 200 });
	}) as typeof fetch;

	const passed = await verifyTurnstileToken({
		token: "tok_ok",
		secretKey: "sk_test",
		remoteIp: "203.0.113.10",
		fetchImpl: okFetch,
	});
	assert.deepEqual(passed, { ok: true });
	assert.match(capturedBody, /secret=sk_test/);
	assert.match(capturedBody, /response=tok_ok/);
	assert.match(capturedBody, /remoteip=203\.0\.113\.10/);

	const rejectedFetch = (async () =>
		new Response(
			JSON.stringify({
				success: false,
				"error-codes": ["invalid-input-response"],
			}),
			{ status: 200 },
		)) as typeof fetch;
	const rejected = await verifyTurnstileToken({
		token: "tok_bad",
		secretKey: "sk_test",
		fetchImpl: rejectedFetch,
	});
	assert.deepEqual(rejected, {
		ok: false,
		errorCodes: ["invalid-input-response"],
	});

	const serverErrorFetch = (async () =>
		new Response("upstream error", { status: 502 })) as typeof fetch;
	const serverError = await verifyTurnstileToken({
		token: "tok_502",
		secretKey: "sk_test",
		fetchImpl: serverErrorFetch,
	});
	assert.deepEqual(serverError, { ok: false, errorCodes: ["http-502"] });

	const networkErrorFetch = (async () => {
		throw new Error("socket closed");
	}) as typeof fetch;
	const networkError = await verifyTurnstileToken({
		token: "tok_net",
		secretKey: "sk_test",
		fetchImpl: networkErrorFetch,
	});
	assert.deepEqual(networkError, { ok: false, errorCodes: ["network-error"] });
});

test("requireTurnstile middleware enforces disabled, misconfigured, and enabled modes", async () => {
	const buildRoute = (
		config?: { siteKey?: string; secretKey?: string },
		fetchImpl?: typeof fetch,
	) =>
		new Hono()
			.onError(createErrorHandler("test"))
			.post("/submit", requireTurnstile(config, { fetchImpl }), (c) =>
				c.json({ ok: true }),
			);

	// Disabled: passes through without token
	const disabledRes = await buildRoute().request("/submit", { method: "POST" });
	assert.equal(disabledRes.status, 200);

	// Misconfigured: fails closed with 503
	const misconfiguredRes = await buildRoute({ siteKey: "only-site" }).request(
		"/submit",
		{ method: "POST" },
	);
	assert.equal(misconfiguredRes.status, 503);
	const misconfiguredBody = (await misconfiguredRes.json()) as {
		error: { code: string };
	};
	assert.equal(misconfiguredBody.error.code, "SERVICE_UNAVAILABLE");

	const validConfig = { siteKey: "pk_test", secretKey: "sk_test" };
	const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		const params = new URLSearchParams(String(init?.body ?? ""));
		return new Response(
			JSON.stringify({ success: params.get("response") === "good-token" }),
			{ status: 200 },
		);
	}) as typeof fetch;

	const enabledApp = buildRoute(validConfig, mockFetch);

	// Missing header -> 400 CAPTCHA_FAILED
	const missingRes = await enabledApp.request("/submit", { method: "POST" });
	assert.equal(missingRes.status, 400);
	const missingBody = (await missingRes.json()) as { error: { code: string } };
	assert.equal(missingBody.error.code, "CAPTCHA_FAILED");

	// Bad token -> 400 CAPTCHA_FAILED
	const badRes = await enabledApp.request("/submit", {
		method: "POST",
		headers: { [CAPTCHA_RESPONSE_HEADER]: "bad-token" },
	});
	assert.equal(badRes.status, 400);

	// Good token -> 200
	const goodRes = await enabledApp.request("/submit", {
		method: "POST",
		headers: {
			[CAPTCHA_RESPONSE_HEADER]: "good-token",
			"cf-connecting-ip": "198.51.100.42",
		},
	});
	assert.equal(goodRes.status, 200);
});

test("Better Auth Turnstile integration blocks missing/invalid tokens and allows valid tokens", async () => {
	const { db } = createTestDb();
	const siteVerifyUrl = "https://turnstile.test/siteverify";
	const originalFetch = globalThis.fetch;

	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		if (String(input) === siteVerifyUrl) {
			const payload = JSON.parse(String(init?.body ?? "{}")) as {
				response?: string;
			};
			return new Response(
				JSON.stringify({ success: payload.response === "valid-token" }),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		}
		return originalFetch(input, init);
	}) as typeof fetch;

	try {
		// 1. Misconfigured fails closed with 503 on protected auth endpoints
		const misconfiguredAuth = createAuth({
			db,
			baseURL: "http://localhost:8787",
			secret: "test-secret-0123456789abcdef0123456789",
			trustedOrigins: ["http://localhost:5173"],
			policy: noopPolicy,
			turnstile: { siteKey: "only-site" },
		});
		const misconfiguredRes = await misconfiguredAuth.handler(
			new Request("http://localhost:8787/api/auth/sign-up/email", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "Alice",
					email: "alice-misconfig@example.com",
					password: "Password123!",
				}),
			}),
		);
		assert.equal(misconfiguredRes.status, 503);

		// 2. Enabled enforces Turnstile on sign-up
		const enabledAuth = createAuth({
			db,
			baseURL: "http://localhost:8787",
			secret: "test-secret-0123456789abcdef0123456789",
			trustedOrigins: ["http://localhost:5173"],
			policy: noopPolicy,
			turnstile: {
				siteKey: "pk_test",
				secretKey: "sk_test",
				siteVerifyUrl,
			},
		});

		const missingRes = await enabledAuth.handler(
			new Request("http://localhost:8787/api/auth/sign-up/email", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "Alice",
					email: "alice-missing@example.com",
					password: "Password123!",
				}),
			}),
		);
		assert.equal(missingRes.status, 400);
		const missingJson = (await missingRes.json()) as { code?: string };
		assert.equal(missingJson.code, "MISSING_RESPONSE");

		const invalidRes = await enabledAuth.handler(
			new Request("http://localhost:8787/api/auth/sign-up/email", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					[CAPTCHA_RESPONSE_HEADER]: "invalid-token",
				},
				body: JSON.stringify({
					name: "Alice",
					email: "alice-invalid@example.com",
					password: "Password123!",
				}),
			}),
		);
		assert.equal(invalidRes.status, 403);
		const invalidJson = (await invalidRes.json()) as { code?: string };
		assert.equal(invalidJson.code, "VERIFICATION_FAILED");

		const validRes = await enabledAuth.handler(
			new Request("http://localhost:8787/api/auth/sign-up/email", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					[CAPTCHA_RESPONSE_HEADER]: "valid-token",
				},
				body: JSON.stringify({
					name: "Alice",
					email: "alice-valid@example.com",
					password: "Password123!",
				}),
			}),
		);
		assert.equal(validRes.status, 200);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
