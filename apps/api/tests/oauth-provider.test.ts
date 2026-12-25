import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type CreatedOauthClientDto,
	createOauthClientSchema,
	type OauthClientDto,
	type RotateOauthClientSecretDto,
	updateOauthClientSchema,
} from "@workspace/shared";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import type { AppPlatform } from "../src/core/platform/types";
import { auditEvents, user } from "../src/db/schema";
import { resolveOauthProviderConfig } from "../src/features/oauth-provider/config";
import { ENABLED_FEATURES } from "../src/manifest";
import { createTestDb } from "./helpers/test-db";

const API_ORIGIN = "http://localhost:8787";
const WEB_ORIGIN = "http://localhost:5173";
const CALLBACK_URL = "http://localhost:3000/api/auth/callback";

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
	oauthEnabled = true,
	mcpEnabled = false,
	dcrEnabled = false,
}: {
	oauthEnabled?: boolean;
	mcpEnabled?: boolean;
	dcrEnabled?: boolean;
} = {}) => {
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
		appWebUrl: WEB_ORIGIN,
		resolvePublicApiUrl: () => API_ORIGIN,
		trustedOrigins: [WEB_ORIGIN, API_ORIGIN],
		social: {
			github: { clientId: "", clientSecret: "" },
			google: { clientId: "", clientSecret: "" },
		},
		mcpEnv: {
			MCP_ENABLED: mcpEnabled ? "true" : "false",
			MCP_RESOURCE: `${API_ORIGIN}/mcp`,
			APP_WEB_URL: WEB_ORIGIN,
			BETTER_AUTH_URL: API_ORIGIN,
		},
		oauthProviderEnv: {
			OAUTH_PROVIDER_ENABLED: oauthEnabled ? "true" : "false",
			OAUTH_DCR_ENABLED: dcrEnabled ? "true" : "false",
			APP_WEB_URL: WEB_ORIGIN,
			BETTER_AUTH_URL: API_ORIGIN,
		},
		authSecret: "test-secret-key-that-is-at-least-32-chars-long!!",
		authBaseURL: API_ORIGIN,
		allowFirstUserAdmin: true,
		allowInsecureLogging: true,
	};
	return { platform, db, sqlite };
};

const cookieFrom = (response: Response): string => {
	const raw =
		typeof response.headers.getSetCookie === "function"
			? response.headers.getSetCookie()
			: [response.headers.get("set-cookie") ?? ""];
	return raw
		.map((entry) => entry.split(";")[0]?.trim())
		.filter(Boolean)
		.join("; ");
};

const signUp = async (
	app: ReturnType<typeof createApp>["app"],
	email: string,
	name: string,
) => {
	const response = await app.request(`${API_ORIGIN}/api/auth/sign-up/email`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: WEB_ORIGIN,
		},
		body: JSON.stringify({
			email,
			name,
			password: "Password123!Strong",
		}),
	});
	assert.equal(response.status, 200, `sign-up failed for ${email}`);
	const body = (await response.json()) as { user: { id: string } };
	return {
		userId: body.user.id,
		cookie: cookieFrom(response),
	};
};

const pkcePair = async () => {
	const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	const bytes = new Uint8Array(digest);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	const challenge = btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
	return { verifier, challenge };
};

const authorizeAndExchange = async ({
	app,
	cookie,
	clientId,
	clientSecret,
	redirectUri,
}: {
	app: ReturnType<typeof createApp>["app"];
	cookie: string;
	clientId: string;
	clientSecret: string;
	redirectUri: string;
}) => {
	const { verifier, challenge } = await pkcePair();
	const params = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: redirectUri,
		scope: "openid profile email",
		state: "test-state-123",
		code_challenge: challenge,
		code_challenge_method: "S256",
	});
	const authRes = await app.request(
		`${API_ORIGIN}/api/auth/oauth2/authorize?${params.toString()}`,
		{
			method: "GET",
			headers: { cookie },
			redirect: "manual",
		},
	);
	assert.equal(authRes.status, 302, "authorize should redirect with code");
	const location = authRes.headers.get("location") ?? "";
	const redirect = new URL(location);
	const code = redirect.searchParams.get("code");
	assert.ok(code, `expected authorization code in redirect URL: ${location}`);

	const basic = btoa(`${clientId}:${clientSecret}`);
	return app.request(`${API_ORIGIN}/api/auth/oauth2/token`, {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			authorization: `Basic ${basic}`,
		},
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier,
		}).toString(),
	});
};

test("resolveOauthProviderConfig resolves defaults and overrides", () => {
	const defaults = resolveOauthProviderConfig({});
	assert.equal(defaults.enabled, false);
	assert.equal(defaults.dcrEnabled, false);
	assert.equal(defaults.loginPage, "http://localhost:5173/login");
	assert.equal(defaults.consentPage, "http://localhost:5173/consent");
	assert.deepEqual(defaults.scopes, [
		"openid",
		"profile",
		"email",
		"offline_access",
	]);

	const custom = resolveOauthProviderConfig({
		OAUTH_PROVIDER_ENABLED: "true",
		OAUTH_DCR_ENABLED: "false",
		APP_WEB_URL: "https://id.example.com/",
		OAUTH_SCOPES: "openid, profile email openid custom:read",
	});
	assert.equal(custom.enabled, true);
	assert.equal(custom.loginPage, "https://id.example.com/login");
	assert.equal(custom.consentPage, "https://id.example.com/consent");
	assert.deepEqual(custom.scopes, [
		"openid",
		"profile",
		"email",
		"custom:read",
	]);
});

test("oauth client schemas enforce strict redirect URI and PKCE rules", () => {
	const valid = createOauthClientSchema.safeParse({
		name: "Portal",
		uri: "https://portal.example.com",
		redirectUris: [
			"https://portal.example.com/callback",
			"http://localhost:3000/callback",
			"http://127.0.0.1:4000/callback",
			"http://[::1]:5173/callback",
		],
		postLogoutRedirectUris: ["https://portal.example.com/"],
		skipConsent: true,
	});
	assert.equal(valid.success, true);

	for (const badUri of [
		"http://example.com/callback",
		"javascript:alert(1)",
		"https://portal.example.com/callback#frag",
		"https://*.example.com/callback",
		"https://user:pass@portal.example.com/callback",
	]) {
		const res = createOauthClientSchema.safeParse({
			name: "Bad",
			redirectUris: [badUri],
		});
		assert.equal(res.success, false, `expected rejection for ${badUri}`);
	}

	assert.equal(
		createOauthClientSchema.safeParse({
			name: "Public bad grant",
			redirectUris: ["https://spa.example.com/cb"],
			tokenEndpointAuthMethod: "none",
			grantTypes: ["authorization_code", "client_credentials"],
		}).success,
		false,
	);
	assert.equal(
		createOauthClientSchema.safeParse({
			name: "Public no PKCE",
			redirectUris: ["https://spa.example.com/cb"],
			tokenEndpointAuthMethod: "none",
			requirePKCE: false,
		}).success,
		false,
	);
	assert.equal(
		updateOauthClientSchema.safeParse({
			redirectUris: ["https://*.bad.example.com/cb"],
		}).success,
		false,
	);
});

test("admin CRUD, privilege enforcement, PKCE token exchange, rotation and audit", async () => {
	const { platform, db, sqlite } = createPlatform({ oauthEnabled: true });
	try {
		const { app } = createApp(platform);

		// First user becomes platform admin.
		const adminA = await signUp(app, "admin-a@example.com", "Admin A");
		const regularUser = await signUp(app, "user@example.com", "Regular User");
		const adminB = await signUp(app, "admin-b@example.com", "Admin B");
		await db
			.update(user)
			.set({ role: "admin" })
			.where(eq(user.id, adminB.userId));

		// Non-admin user is denied on both custom admin API and built-in OAuth client endpoints.
		for (const req of [
			{ path: "/api/admin/oauth-clients", method: "GET" },
			{
				path: "/api/admin/oauth-clients",
				method: "POST",
				body: { name: "Nope", redirectUris: [CALLBACK_URL] },
			},
			{
				path: "/api/auth/oauth2/create-client",
				method: "POST",
				body: { redirect_uris: [CALLBACK_URL] },
			},
			{ path: "/api/auth/oauth2/get-clients", method: "GET" },
			{
				path: "/api/auth/oauth2/delete-client",
				method: "POST",
				body: { client_id: "x" },
			},
		]) {
			const res = await app.request(`${API_ORIGIN}${req.path}`, {
				method: req.method,
				headers: {
					cookie: regularUser.cookie,
					origin: WEB_ORIGIN,
					...(req.body ? { "content-type": "application/json" } : {}),
				},
				body: req.body ? JSON.stringify(req.body) : undefined,
			});
			assert.equal(
				res.status,
				403,
				`expected 403 for regular user on ${req.method} ${req.path}, got ${res.status}`,
			);
		}

		// Built-in `/admin/oauth2/*` routes are marked SERVER_ONLY by Better Auth
		// and are completely unroutable over HTTP (404).
		const serverOnlyRes = await app.request(
			`${API_ORIGIN}/api/auth/admin/oauth2/create-client`,
			{
				method: "POST",
				headers: {
					cookie: regularUser.cookie,
					origin: WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({ redirect_uris: [CALLBACK_URL] }),
			},
		);
		assert.equal(serverOnlyRes.status, 404);

		// Admin A creates confidential client.
		const createRes = await app.request(
			`${API_ORIGIN}/api/admin/oauth-clients`,
			{
				method: "POST",
				headers: {
					cookie: adminA.cookie,
					origin: WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					name: "Child App",
					uri: "https://child.example.com",
					redirectUris: [CALLBACK_URL],
					postLogoutRedirectUris: ["http://localhost:3000/"],
					scopes: ["openid", "profile", "email", "offline_access"],
					skipConsent: true,
					tokenEndpointAuthMethod: "client_secret_basic",
					grantTypes: ["authorization_code", "refresh_token"],
					requirePKCE: true,
				}),
			},
		);
		const createResText = await createRes.clone().text();
		assert.equal(createRes.status, 201, `create failed: ${createResText}`);
		const createdBody = (await createRes.json()) as {
			ok: true;
			data: CreatedOauthClientDto;
		};
		assert.ok(createdBody.data.clientSecret);
		const initialSecret = createdBody.data.clientSecret;
		const confidentialId = createdBody.data.client.clientId;
		assert.equal(createdBody.data.client.skipConsent, true);

		// Admin A creates public SPA client (no secret).
		const publicRes = await app.request(
			`${API_ORIGIN}/api/admin/oauth-clients`,
			{
				method: "POST",
				headers: {
					cookie: adminA.cookie,
					origin: WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					name: "SPA App",
					redirectUris: ["http://127.0.0.1:4173/callback"],
					tokenEndpointAuthMethod: "none",
					grantTypes: ["authorization_code", "refresh_token"],
					requirePKCE: true,
				}),
			},
		);
		assert.equal(publicRes.status, 201);
		const publicBody = (await publicRes.json()) as {
			ok: true;
			data: CreatedOauthClientDto;
		};
		assert.equal(publicBody.data.clientSecret, null);
		const publicId = publicBody.data.client.clientId;

		// List NEVER exposes clientSecret.
		const listRes = await app.request(`${API_ORIGIN}/api/admin/oauth-clients`, {
			headers: { cookie: adminA.cookie },
		});
		assert.equal(listRes.status, 200);
		const listText = await listRes.text();
		assert.ok(!listText.includes(initialSecret));
		assert.ok(!listText.includes('"clientSecret"'));
		const listed = JSON.parse(listText) as {
			ok: true;
			data: { items: OauthClientDto[] };
		};
		assert.equal(listed.data.items.length, 2);

		// Initial secret works in a real Authorization Code + PKCE token exchange.
		const firstTokenRes = await authorizeAndExchange({
			app,
			cookie: adminA.cookie,
			clientId: confidentialId,
			clientSecret: initialSecret,
			redirectUri: CALLBACK_URL,
		});
		assert.equal(firstTokenRes.status, 200);
		const firstTokens = (await firstTokenRes.json()) as {
			access_token?: string;
			id_token?: string;
		};
		assert.ok(firstTokens.access_token);
		assert.ok(firstTokens.id_token);

		// Admin B updates metadata (cross-admin ownership check).
		const updatedUri = "http://localhost:3001/callback";
		const patchRes = await app.request(
			`${API_ORIGIN}/api/admin/oauth-clients/${confidentialId}`,
			{
				method: "PATCH",
				headers: {
					cookie: adminB.cookie,
					origin: WEB_ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					name: "Child App Renamed",
					redirectUris: [CALLBACK_URL, updatedUri],
					disabled: false,
				}),
			},
		);
		assert.equal(patchRes.status, 200);
		const patched = (await patchRes.json()) as {
			ok: true;
			data: OauthClientDto;
		};
		assert.equal(patched.data.name, "Child App Renamed");
		assert.deepEqual(patched.data.redirectUris, [CALLBACK_URL, updatedUri]);

		// Admin B rotates confidential client secret (exercises hashOauthClientSecret).
		const rotateRes = await app.request(
			`${API_ORIGIN}/api/admin/oauth-clients/${confidentialId}/rotate-secret`,
			{
				method: "POST",
				headers: { cookie: adminB.cookie, origin: WEB_ORIGIN },
			},
		);
		assert.equal(rotateRes.status, 200);
		const rotatedBody = (await rotateRes.json()) as {
			ok: true;
			data: RotateOauthClientSecretDto;
		};
		const rotatedSecret = rotatedBody.data.clientSecret;
		assert.ok(rotatedSecret && rotatedSecret !== initialSecret);

		// Old secret is rejected; new rotated secret succeeds.
		const oldSecretTokenRes = await authorizeAndExchange({
			app,
			cookie: adminA.cookie,
			clientId: confidentialId,
			clientSecret: initialSecret,
			redirectUri: CALLBACK_URL,
		});
		assert.equal(oldSecretTokenRes.status, 401);

		const newSecretTokenRes = await authorizeAndExchange({
			app,
			cookie: adminA.cookie,
			clientId: confidentialId,
			clientSecret: rotatedSecret,
			redirectUri: CALLBACK_URL,
		});
		assert.equal(newSecretTokenRes.status, 200);

		// Native same-owner rotation by Admin A also works.
		const ownerRotateRes = await app.request(
			`${API_ORIGIN}/api/admin/oauth-clients/${confidentialId}/rotate-secret`,
			{
				method: "POST",
				headers: { cookie: adminA.cookie, origin: WEB_ORIGIN },
			},
		);
		assert.equal(ownerRotateRes.status, 200);
		const ownerRotated = (await ownerRotateRes.json()) as {
			ok: true;
			data: RotateOauthClientSecretDto;
		};
		assert.ok(ownerRotated.data.clientSecret !== rotatedSecret);

		// Delete both clients cleanly (including confidential client with issued tokens).
		for (const clientId of [confidentialId, publicId]) {
			const delRes = await app.request(
				`${API_ORIGIN}/api/admin/oauth-clients/${clientId}`,
				{
					method: "DELETE",
					headers: { cookie: adminB.cookie, origin: WEB_ORIGIN },
				},
			);
			assert.equal(delRes.status, 200);
		}

		// Audit log recorded all lifecycle actions with ZERO secret leakage.
		const audits = await db.select().from(auditEvents);
		const actions = new Set(audits.map((row) => row.action));
		assert.ok(actions.has("oauth_client.created"));
		assert.ok(actions.has("oauth_client.updated"));
		assert.ok(actions.has("oauth_client.secret_rotated"));
		assert.ok(actions.has("oauth_client.deleted"));
		const serializedAudits = JSON.stringify(audits);
		assert.ok(!serializedAudits.includes(initialSecret));
		assert.ok(!serializedAudits.includes(rotatedSecret));
		assert.ok(!serializedAudits.includes(ownerRotated.data.clientSecret));
	} finally {
		sqlite.close();
	}
});

test("standalone oauth-provider and unified mcp+oauth discovery endpoints", async () => {
	// Because BETTER_AUTH_URL is the origin with Better Auth's default `/api/auth`
	// basePath, the issuer is `${API_ORIGIN}/api/auth` and discovery lives at
	// RFC 8414 / OIDC path-inserted locations.
	const standalone = createPlatform({ oauthEnabled: true, mcpEnabled: false });
	try {
		const { app } = createApp(standalone.platform);
		const oidc = await app.request(
			`${API_ORIGIN}/api/auth/.well-known/openid-configuration`,
		);
		assert.equal(oidc.status, 200);
		const asMeta = await app.request(
			`${API_ORIGIN}/.well-known/oauth-authorization-server/api/auth`,
		);
		assert.equal(asMeta.status, 200);
		const prMeta = await app.request(
			`${API_ORIGIN}/.well-known/oauth-protected-resource/mcp`,
		);
		assert.equal(prMeta.status, 404);
	} finally {
		standalone.sqlite.close();
	}

	if (!(ENABLED_FEATURES as readonly string[]).includes("mcp")) return;

	const unified = createPlatform({ oauthEnabled: true, mcpEnabled: true });
	try {
		const { app } = createApp(unified.platform);
		const oidc = await app.request(
			`${API_ORIGIN}/api/auth/.well-known/openid-configuration`,
		);
		assert.equal(oidc.status, 200);
		const asMeta = await app.request(
			`${API_ORIGIN}/.well-known/oauth-authorization-server/api/auth`,
		);
		assert.equal(asMeta.status, 200);
		const prMeta = await app.request(
			`${API_ORIGIN}/.well-known/oauth-protected-resource/mcp`,
		);
		assert.equal(prMeta.status, 200);
		const asBody = (await asMeta.json()) as { scopes_supported?: string[] };
		assert.ok(asBody.scopes_supported?.includes("openid"));
		assert.ok(asBody.scopes_supported?.includes("mcp:read"));
	} finally {
		unified.sqlite.close();
	}
});
