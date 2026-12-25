import assert from "node:assert/strict";
import { test } from "node:test";
import type { CreatedOauthClientDto } from "@workspace/shared";
import { createApp } from "../src/app";
import {
	publicRemoteAuthMetadata,
	resolveAuthModeConfig,
} from "../src/core/lib/remote-auth";
import type { AppPlatform } from "../src/core/platform/types";
import { createTestDb } from "./helpers/test-db";

const IDP_API_ORIGIN = "http://localhost:8787";
const IDP_WEB_ORIGIN = "http://localhost:5173";
const IDP_ISSUER = `${IDP_API_ORIGIN}/api/auth`;

const CLIENT_API_ORIGIN = "http://localhost:4000";
const CLIENT_WEB_ORIGIN = "http://localhost:5174";
const CLIENT_PROVIDER_ID = "account-hub";
const CLIENT_CALLBACK_URL = `${CLIENT_API_ORIGIN}/api/auth/callback/${CLIENT_PROVIDER_ID}`;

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
	oauthProviderEnabled = false,
	authMode,
}: {
	apiOrigin: string;
	webOrigin: string;
	authSecret: string;
	oauthProviderEnabled?: boolean;
	authMode?: ReturnType<typeof resolveAuthModeConfig>;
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
		aiConfig: {},
		appWebUrl: webOrigin,
		resolvePublicApiUrl: () => apiOrigin,
		trustedOrigins: [webOrigin, apiOrigin],
		social: {
			github: { clientId: "", clientSecret: "" },
			google: { clientId: "", clientSecret: "" },
		},
		authMode,
		mcpEnv: {
			MCP_ENABLED: "false",
			APP_WEB_URL: webOrigin,
			BETTER_AUTH_URL: apiOrigin,
		},
		oauthProviderEnv: {
			OAUTH_PROVIDER_ENABLED: oauthProviderEnabled ? "true" : "false",
			OAUTH_DCR_ENABLED: "false",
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

const withIdpFetchRouter = async (
	idpApp: ReturnType<typeof createApp>["app"],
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
			if (targetUrl.origin === IDP_API_ORIGIN) {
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
				return idpApp.request(request);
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

test("resolveAuthModeConfig validates local defaults and remote OIDC env strictly", () => {
	const local = resolveAuthModeConfig({});
	assert.deepEqual(local, {
		mode: "local",
		allowLocalLogin: true,
		remote: null,
	});
	assert.deepEqual(publicRemoteAuthMetadata(local), {
		authMode: "local",
		allowLocalLogin: true,
		sso: null,
	});

	const confidential = resolveAuthModeConfig({
		AUTH_MODE: "remote",
		AUTH_REMOTE_ISSUER_URL: "https://auth.example.com/api/auth///",
		AUTH_REMOTE_CLIENT_ID: "client-123",
		AUTH_REMOTE_CLIENT_SECRET: "secret-xyz",
	});
	assert.equal(confidential.mode, "remote");
	assert.equal(confidential.allowLocalLogin, false);
	assert.deepEqual(confidential.remote, {
		providerId: "account-hub",
		name: "Account Hub",
		issuerUrl: "https://auth.example.com/api/auth",
		discoveryUrl:
			"https://auth.example.com/api/auth/.well-known/openid-configuration",
		clientId: "client-123",
		clientSecret: "secret-xyz",
		scopes: ["openid", "profile", "email", "offline_access"],
		accountUrl: "https://auth.example.com",
	});
	assert.deepEqual(publicRemoteAuthMetadata(confidential), {
		authMode: "remote",
		allowLocalLogin: false,
		sso: {
			providerId: "account-hub",
			name: "Account Hub",
			accountUrl: "https://auth.example.com",
		},
	});

	const publicClient = resolveAuthModeConfig({
		AUTH_MODE: "remote",
		AUTH_REMOTE_ISSUER_URL: "http://127.0.0.1:8787/api/auth",
		AUTH_REMOTE_CLIENT_ID: "spa-client",
		AUTH_REMOTE_PROVIDER_ID: "corp_sso-1",
		AUTH_REMOTE_PROVIDER_NAME: "Corp SSO",
		AUTH_REMOTE_ACCOUNT_URL: "https://hub.example.com/account?tab=security",
		AUTH_REMOTE_DISCOVERY_URL:
			"https://hub.example.com/api/auth/.well-known/openid-configuration",
		AUTH_REMOTE_SCOPES: "openid, profile email openid",
		AUTH_REMOTE_ALLOW_LOCAL_LOGIN: "true",
	});
	assert.equal(publicClient.allowLocalLogin, true);
	assert.equal(publicClient.remote?.clientSecret, undefined);
	assert.equal(publicClient.remote?.providerId, "corp_sso-1");
	assert.equal(publicClient.remote?.name, "Corp SSO");
	assert.equal(
		publicClient.remote?.accountUrl,
		"https://hub.example.com/account?tab=security",
	);
	assert.deepEqual(publicClient.remote?.scopes, ["openid", "profile", "email"]);

	for (const badEnv of [
		{ AUTH_MODE: "hybrid" },
		{ AUTH_MODE: "remote" },
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "https://auth.example.com/api/auth",
		},
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "http://auth.example.com/api/auth",
			AUTH_REMOTE_CLIENT_ID: "c",
		},
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "https://user:pass@auth.example.com/api/auth",
			AUTH_REMOTE_CLIENT_ID: "c",
		},
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "https://auth.example.com/api/auth?foo=bar",
			AUTH_REMOTE_CLIENT_ID: "c",
		},
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "https://auth.example.com/api/auth#frag",
			AUTH_REMOTE_CLIENT_ID: "c",
		},
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "https://*.example.com/api/auth",
			AUTH_REMOTE_CLIENT_ID: "c",
		},
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "https://auth.example.com/api/auth",
			AUTH_REMOTE_CLIENT_ID: "c",
			AUTH_REMOTE_PROVIDER_ID: "Bad Provider",
		},
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "https://auth.example.com/api/auth",
			AUTH_REMOTE_CLIENT_ID: "c",
			AUTH_REMOTE_PROVIDER_ID: "credential",
		},
		{
			AUTH_MODE: "remote",
			AUTH_REMOTE_ISSUER_URL: "https://auth.example.com/api/auth",
			AUTH_REMOTE_CLIENT_ID: "c",
			AUTH_REMOTE_ACCOUNT_URL: "javascript:alert(1)",
		},
	]) {
		assert.throws(
			() => resolveAuthModeConfig(badEnv),
			`expected throw for ${JSON.stringify(badEnv)}`,
		);
	}
});

test("remote SSO-only mode hides secrets, disables emailOTP, and blocks local endpoints with 403", async () => {
	const authMode = resolveAuthModeConfig({
		AUTH_MODE: "remote",
		AUTH_REMOTE_ISSUER_URL: IDP_ISSUER,
		AUTH_REMOTE_CLIENT_ID: "secret-client-id",
		AUTH_REMOTE_CLIENT_SECRET: "super-secret-value",
		AUTH_REMOTE_ACCOUNT_URL: IDP_WEB_ORIGIN,
	});
	const { platform, sqlite } = createPlatform({
		apiOrigin: CLIENT_API_ORIGIN,
		webOrigin: CLIENT_WEB_ORIGIN,
		authSecret: "client-secret-key-that-is-at-least-32-chars!!",
		authMode,
	});
	try {
		const { app, getAuth } = createApp(platform);

		const providersRes = await app.request(
			`${CLIENT_API_ORIGIN}/api/oauth/providers`,
		);
		assert.equal(providersRes.status, 200);
		const text = await providersRes.text();
		assert.ok(!text.includes("secret-client-id"));
		assert.ok(!text.includes("super-secret-value"));
		assert.ok(!text.includes("openid-configuration"));
		assert.deepEqual(JSON.parse(text), {
			ok: true,
			data: {
				providers: [],
				authMode: "remote",
				allowLocalLogin: false,
				sso: {
					providerId: CLIENT_PROVIDER_ID,
					name: "Account Hub",
					accountUrl: IDP_WEB_ORIGIN,
				},
			},
		});

		const auth = getAuth();
		assert.equal(auth.options.emailAndPassword?.enabled, false);
		assert.equal(
			auth.options.plugins?.some((p) => p.id === "email-otp"),
			false,
		);
		assert.equal(
			auth.options.plugins?.some((p) => p.id === "generic-oauth"),
			true,
		);
		assert.deepEqual(auth.options.account?.accountLinking?.trustedProviders, [
			CLIENT_PROVIDER_ID,
		]);

		for (const [method, path] of [
			["POST", "/api/auth/sign-in/email"],
			["POST", "/api/auth/sign-up/email"],
			["POST", "/api/auth/request-password-reset"],
			["POST", "/api/auth/reset-password"],
			["GET", "/api/auth/reset-password/some-token"],
			["POST", "/api/auth/send-verification-email"],
			["POST", "/api/auth/email-otp/send-verification-otp"],
			["POST", "/api/auth/email-otp/request-password-reset"],
			["POST", "/api/auth/email-otp/sign-in"],
			["POST", "/api/auth/sign-in/email-otp"],
			["POST", "/api/auth/email-otp/verify-email"],
			["POST", "/api/auth/email-otp/check-verification-otp"],
			["POST", "/api/auth/email-otp/request-email-change"],
			["POST", "/api/auth/forget-password/email-otp"],
			["POST", "/api/auth/change-password"],
			["POST", "/api/auth/change-email"],
		] as const) {
			const res = await app.request(`${CLIENT_API_ORIGIN}${path}`, {
				method,
				headers: {
					origin: CLIENT_WEB_ORIGIN,
					...(method === "POST" ? { "content-type": "application/json" } : {}),
				},
				body: method === "POST" ? JSON.stringify({}) : undefined,
			});
			assert.equal(res.status, 403, `expected 403 for ${method} ${path}`);
		}
	} finally {
		sqlite.close();
	}
});

test("remote mode with AUTH_REMOTE_ALLOW_LOCAL_LOGIN=true keeps local sign-up working", async () => {
	const authMode = resolveAuthModeConfig({
		AUTH_MODE: "remote",
		AUTH_REMOTE_ISSUER_URL: IDP_ISSUER,
		AUTH_REMOTE_CLIENT_ID: "hybrid-client",
		AUTH_REMOTE_CLIENT_SECRET: "hybrid-secret",
		AUTH_REMOTE_ALLOW_LOCAL_LOGIN: "true",
	});
	const { platform, sqlite } = createPlatform({
		apiOrigin: CLIENT_API_ORIGIN,
		webOrigin: CLIENT_WEB_ORIGIN,
		authSecret: "hybrid-secret-key-that-is-at-least-32-chars!!",
		authMode,
	});
	try {
		const { app, getAuth } = createApp(platform);
		const auth = getAuth();
		assert.equal(auth.options.emailAndPassword?.enabled, true);
		assert.equal(
			auth.options.plugins?.some((p) => p.id === "email-otp"),
			true,
		);

		const signUpRes = await app.request(
			`${CLIENT_API_ORIGIN}/api/auth/sign-up/email`,
			{
				method: "POST",
				headers: {
					origin: CLIENT_WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					email: "local@example.com",
					name: "Local User",
					password: "Password123!Strong",
				}),
			},
		);
		assert.equal(signUpRes.status, 200);
	} finally {
		sqlite.close();
	}
});

test("end-to-end Stage 2 IdP <-> Stage 3 Client OIDC + PKCE roundtrip (confidential & public)", async () => {
	for (const tokenEndpointAuthMethod of [
		"client_secret_basic",
		"none",
	] as const) {
		const idp = createPlatform({
			apiOrigin: IDP_API_ORIGIN,
			webOrigin: IDP_WEB_ORIGIN,
			authSecret: "idp-secret-key-that-is-at-least-32-chars-long!!",
			oauthProviderEnabled: true,
		});
		const idpApp = createApp(idp.platform).app;

		try {
			// Sign up user on the Stage 2 IdP (first user becomes admin).
			const signUpRes = await idpApp.request(
				`${IDP_API_ORIGIN}/api/auth/sign-up/email`,
				{
					method: "POST",
					headers: {
						origin: IDP_WEB_ORIGIN,
						"content-type": "application/json",
					},
					body: JSON.stringify({
						email: "alice@example.com",
						name: "Alice Hub",
						password: "Password123!Strong",
					}),
				},
			);
			assert.equal(signUpRes.status, 200);
			const idpUserCookie = mergeCookies(signUpRes);

			// Provision OAuth client on the IdP pointing to Client's callback URL.
			const createClientRes = await idpApp.request(
				`${IDP_API_ORIGIN}/api/admin/oauth-clients`,
				{
					method: "POST",
					headers: {
						cookie: idpUserCookie,
						origin: IDP_WEB_ORIGIN,
						"content-type": "application/json",
					},
					body: JSON.stringify({
						name: `Client (${tokenEndpointAuthMethod})`,
						redirectUris: [CLIENT_CALLBACK_URL],
						scopes: ["openid", "profile", "email", "offline_access"],
						skipConsent: true,
						tokenEndpointAuthMethod,
						grantTypes: ["authorization_code", "refresh_token"],
						requirePKCE: true,
					}),
				},
			);
			assert.equal(
				createClientRes.status,
				201,
				await createClientRes.clone().text(),
			);
			const created = (await createClientRes.json()) as {
				ok: true;
				data: CreatedOauthClientDto;
			};

			const clientAuthMode = resolveAuthModeConfig({
				AUTH_MODE: "remote",
				AUTH_REMOTE_ISSUER_URL: IDP_ISSUER,
				AUTH_REMOTE_CLIENT_ID: created.data.client.clientId,
				AUTH_REMOTE_CLIENT_SECRET: created.data.clientSecret ?? undefined,
				AUTH_REMOTE_PROVIDER_ID: CLIENT_PROVIDER_ID,
				AUTH_REMOTE_ACCOUNT_URL: IDP_WEB_ORIGIN,
			});
			const client = createPlatform({
				apiOrigin: CLIENT_API_ORIGIN,
				webOrigin: CLIENT_WEB_ORIGIN,
				authSecret: "client-secret-key-that-is-at-least-32-chars!!",
				authMode: clientAuthMode,
			});

			try {
				await withIdpFetchRouter(idpApp, async () => {
					const clientApp = createApp(client.platform).app;

					// 1. Client initiates OIDC sign-in via Better Auth 1.7.30 core route.
					const initRes = await clientApp.request(
						`${CLIENT_API_ORIGIN}/api/auth/sign-in/social`,
						{
							method: "POST",
							headers: {
								origin: CLIENT_WEB_ORIGIN,
								"content-type": "application/json",
							},
							body: JSON.stringify({
								provider: CLIENT_PROVIDER_ID,
								callbackURL: `${CLIENT_WEB_ORIGIN}/dashboard`,
								errorCallbackURL: `${CLIENT_WEB_ORIGIN}/login`,
								disableRedirect: true,
							}),
						},
					);
					const initText = await initRes.text();
					assert.equal(initRes.status, 200, `sign-in init failed: ${initText}`);
					const initBody = JSON.parse(initText) as { url: string };
					const clientStateCookie = mergeCookies(initRes);
					const authorizeUrl = new URL(initBody.url);

					assert.equal(authorizeUrl.origin, IDP_API_ORIGIN);
					assert.equal(authorizeUrl.pathname, "/api/auth/oauth2/authorize");
					assert.equal(
						authorizeUrl.searchParams.get("code_challenge_method"),
						"S256",
					);
					assert.ok(authorizeUrl.searchParams.get("code_challenge"));
					assert.ok(authorizeUrl.searchParams.get("state"));
					assert.ok(authorizeUrl.searchParams.get("nonce"));
					assert.equal(
						authorizeUrl.searchParams.get("client_id"),
						created.data.client.clientId,
					);
					assert.equal(
						authorizeUrl.searchParams.get("redirect_uri"),
						CLIENT_CALLBACK_URL,
					);

					// 2. User hits IdP authorize endpoint with IdP session cookie.
					const idpAuthorizeRes = await idpApp.request(
						authorizeUrl.toString(),
						{
							method: "GET",
							headers: { cookie: idpUserCookie },
							redirect: "manual",
						},
					);
					assert.equal(idpAuthorizeRes.status, 302);
					const callbackLocation =
						idpAuthorizeRes.headers.get("location") ?? "";
					const callbackUrl = new URL(callbackLocation);
					assert.equal(callbackUrl.origin, CLIENT_API_ORIGIN);
					assert.equal(
						callbackUrl.pathname,
						`/api/auth/callback/${CLIENT_PROVIDER_ID}`,
					);
					assert.ok(callbackUrl.searchParams.get("code"));
					assert.equal(
						callbackUrl.searchParams.get("state"),
						authorizeUrl.searchParams.get("state"),
					);

					// 3. Client completes callback: exchanges code + verifies id_token + sets session.
					const clientCallbackRes = await clientApp.request(
						callbackUrl.toString(),
						{
							method: "GET",
							headers: { cookie: clientStateCookie },
							redirect: "manual",
						},
					);
					assert.equal(clientCallbackRes.status, 302);
					assert.equal(
						clientCallbackRes.headers.get("location"),
						`${CLIENT_WEB_ORIGIN}/dashboard`,
					);
					const clientSessionCookie = mergeCookies(clientCallbackRes);
					assert.ok(clientSessionCookie.length > 0);

					// 4. Client session matches the IdP user identity.
					const sessionRes = await clientApp.request(
						`${CLIENT_API_ORIGIN}/api/auth/get-session`,
						{
							headers: { cookie: clientSessionCookie },
						},
					);
					assert.equal(sessionRes.status, 200);
					const sessionBody = (await sessionRes.json()) as {
						user: { email: string; name: string };
					} | null;
					assert.ok(sessionBody);
					assert.equal(sessionBody.user.email, "alice@example.com");
					assert.equal(sessionBody.user.name, "Alice Hub");
				});
			} finally {
				client.sqlite.close();
			}
		} finally {
			idp.sqlite.close();
		}
	}
});
