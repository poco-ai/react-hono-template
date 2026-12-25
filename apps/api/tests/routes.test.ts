import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ApiError,
	ApiErrorCode,
	DEFAULT_RUNTIME_CONFIG,
	type UpdateRuntimeConfigInput,
} from "@workspace/shared";
import type { Auth } from "../src/core/lib/auth";
import type { SocialProvidersConfig } from "../src/core/lib/social-providers";
import type { Dependencies } from "../src/dependencies";
import { ENABLED_FEATURES } from "../src/manifest";
import { createRoutes } from "../src/routes";
import { fullFreezeWriteExempt } from "./helpers/route-contributions";

// Only methods exercised by these requests are stubbed. Unexpected service calls
// fail instead of silently hiding missing middleware or validation.
const appFor = ({
	loggedIn = true,
	member = true,
	frozen = false,
	orgRole = "owner",
	platformRole = "user",
	social,
}: {
	loggedIn?: boolean;
	member?: boolean;
	frozen?: boolean;
	orgRole?: string;
	platformRole?: string;
	social?: SocialProvidersConfig;
} = {}) => {
	const auth = {
		api: {
			getSession: async () =>
				loggedIn ? { user: { id: "user", role: platformRole } } : null,
		},
	} as unknown as Auth;
	const dependencies = {
		daos: {
			memberDao: {
				findByOrgAndUser: async () =>
					member ? { role: orgRole, frozen } : null,
			},
		},
		services: {
			bootstrapService: { getBootstrap: async () => ({ hasAdmin: true }) },
			projectService: {
				listProjects: async () => [],
				createProject: async (_orgId: string, input: { name: string }) => input,
			},
			issueService: { listIssues: async () => ({ items: [] }) },
			billingService: { createCheckout: async () => ({ url: null }) },
			adminOrgService: { stats: async () => ({ orgs: 1 }) },
			configService: {
				getConfig: async () => DEFAULT_RUNTIME_CONFIG,
				updateConfig: async (input: UpdateRuntimeConfigInput) => input,
			},
			mediaService: {
				getMedia: async (assetId: string) => {
					if (assetId !== "asset-1") {
						throw new ApiError(ApiErrorCode.ASSET_NOT_FOUND, "Media not found");
					}
					return {
						body: new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("img"));
								controller.close();
							},
						}),
						contentType: "image/webp",
						contentLength: 3,
						etag: null,
					};
				},
				presignAvatar: async () => ({
					key: "avatar-key",
					uploadUrl: "https://upload.example/avatar",
					expiresIn: 600,
				}),
				presignOrgLogo: async () => ({
					key: "logo-key",
					uploadUrl: "https://upload.example/logo",
					expiresIn: 600,
				}),
			},
		},
	} as unknown as Dependencies;
	return createRoutes({
		auth,
		dependencies,
		social,
		freezeWriteExempt: fullFreezeWriteExempt,
	});
};

const expectError = async (
	response: Response,
	status: number,
	code: string,
) => {
	assert.equal(response.status, status);
	const body = (await response.json()) as { error: { code: string } };
	assert.equal(body.error.code, code);
};

test("composed admin and organization routes require a session", async () => {
	const app = appFor({ loggedIn: false });
	const paths = ["/api/admin/users", "/api/orgs/org/projects"];
	if ((ENABLED_FEATURES as readonly string[]).includes("mcp")) {
		paths.push("/api/orgs/org/mcp/info");
	}
	for (const path of paths) {
		await expectError(await app.request(path), 401, "UNAUTHORIZED");
	}
	assert.equal((await app.request("/api/bootstrap")).status, 200);
});

test("oauth providers are public and list only enabled providers", async () => {
	const empty = await appFor({ loggedIn: false }).request(
		"/api/oauth/providers",
	);
	assert.equal(empty.status, 200);
	assert.deepEqual(await empty.json(), {
		ok: true,
		data: {
			providers: [],
			authMode: "local",
			allowLocalLogin: true,
			sso: null,
		},
	});

	const response = await appFor({
		loggedIn: false,
		social: {
			google: { clientId: "google-id", clientSecret: "google-secret" },
			github: { clientId: "github-id", clientSecret: "github-secret" },
		},
	}).request("/api/oauth/providers");
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		ok: true,
		data: {
			providers: ["github", "google"],
			authMode: "local",
			allowLocalLogin: true,
			sso: null,
		},
	});
});

test("public config is readable signed out and cacheable", async () => {
	const response = await appFor({ loggedIn: false }).request("/api/config");
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Cache-Control"), "public, max-age=60");
	assert.deepEqual(await response.json(), {
		ok: true,
		data: DEFAULT_RUNTIME_CONFIG,
	});
});

test("only admins can update runtime config", async () => {
	await expectError(
		await appFor().request("/api/admin/config", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ maintenance: true }),
		}),
		403,
		"FORBIDDEN",
	);

	const response = await appFor({ platformRole: "admin" }).request(
		"/api/admin/config",
		{
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				version: 1,
				maintenance: true,
				announcement: null,
				features: { beta: true },
			}),
		},
	);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		ok: true,
		data: {
			...DEFAULT_RUNTIME_CONFIG,
			maintenance: true,
			features: { beta: true },
		},
	});
});

test("admin config updates require the complete config object", async () => {
	await expectError(
		await appFor({ platformRole: "admin" }).request("/api/admin/config", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ maintenance: true }),
		}),
		400,
		"VALIDATION",
	);
});

test("admin config updates reject invalid bodies", async () => {
	await expectError(
		await appFor({ platformRole: "admin" }).request("/api/admin/config", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ maintenance: "yes" }),
		}),
		400,
		"VALIDATION",
	);
});

test("non-members cannot access organization resources", async () => {
	await expectError(
		await appFor({ member: false }).request("/api/orgs/org/projects"),
		404,
		"NOT_FOUND",
	);
});

test("freeze checks still allow reads and billing while blocking writes", async () => {
	const app = appFor({ frozen: true });
	assert.equal((await app.request("/api/orgs/org/projects")).status, 200);
	await expectError(
		await app.request("/api/orgs/org/projects", { method: "POST" }),
		403,
		"ORG_FROZEN",
	);
	if ((ENABLED_FEATURES as readonly string[]).includes("billing")) {
		assert.equal(
			(await app.request("/api/orgs/org/billing/checkout", { method: "POST" }))
				.status,
			200,
		);
	}
	// New collaboration writes are covered by the same org freeze guard.
	for (const [path, method] of [
		["/api/orgs/org/projects/p/issues/1/subscription", "PUT"],
		["/api/orgs/org/projects/p/issues/1/comments/c/resolve", "PUT"],
		["/api/orgs/org/projects/p/issues/1/comments/c/reactions", "POST"],
	] as const) {
		await expectError(
			await app.request(path, {
				method,
				headers: { "content-type": "application/json" },
				body: "{}",
			}),
			403,
			"ORG_FROZEN",
		);
	}
});

test("path params validate after organization access checks", async () => {
	await expectError(
		await appFor({ member: false }).request(
			"/api/orgs/org/projects/p/issues/abc",
		),
		404,
		"NOT_FOUND",
	);
	await expectError(
		await appFor({ frozen: true }).request(
			"/api/orgs/org/projects/p/issues/abc",
			{
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: "{}",
			},
		),
		403,
		"ORG_FROZEN",
	);
	await expectError(
		await appFor().request("/api/orgs/org/projects/p/issues/abc"),
		400,
		"INVALID_PARAM",
	);
});

test("resource routes retain organization and platform permission checks", async () => {
	await expectError(
		await appFor({ orgRole: "member" }).request("/api/orgs/org/projects", {
			method: "POST",
		}),
		403,
		"FORBIDDEN",
	);
	await expectError(
		await appFor().request("/api/admin/stats"),
		403,
		"FORBIDDEN",
	);
});

test("public media is readable without a session and avatars require one", async () => {
	const app = appFor({ loggedIn: false });
	const image = await app.request("/api/media/asset-1");
	assert.equal(image.status, 200);
	assert.equal(image.headers.get("Content-Type"), "image/webp");
	assert.equal(
		image.headers.get("Cache-Control"),
		"public, max-age=31536000, immutable",
	);
	assert.equal(image.headers.get("X-Content-Type-Options"), "nosniff");
	assert.equal(await image.text(), "img");
	await expectError(
		await app.request("/api/media/missing"),
		404,
		"ASSET_NOT_FOUND",
	);
	await expectError(
		await app.request("/api/me/avatar/presign", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				filename: "avatar.webp",
				contentType: "image/webp",
				size: 100,
			}),
		}),
		401,
		"UNAUTHORIZED",
	);
});

test("organization logo uploads are limited to owners and admins", async () => {
	const body = JSON.stringify({
		filename: "logo.webp",
		contentType: "image/webp",
		size: 100,
	});
	await expectError(
		await appFor({ orgRole: "member" }).request("/api/orgs/org/logo/presign", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body,
		}),
		403,
		"FORBIDDEN",
	);
	const response = await appFor({ orgRole: "admin" }).request(
		"/api/orgs/org/logo/presign",
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body,
		},
	);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		ok: true,
		data: {
			key: "logo-key",
			uploadUrl: "https://upload.example/logo",
			expiresIn: 600,
		},
	});
});

test("validation errors and typed input survive sub-app composition", async () => {
	const app = appFor();
	await expectError(
		await app.request("/api/orgs/org/projects", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "", key: "!" }),
		}),
		400,
		"VALIDATION",
	);
	const response = await app.request("/api/orgs/org/projects", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name: "Review", key: "REV" }),
	});
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		ok: true,
		data: { name: "Review", key: "REV" },
	});
});
