import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app";
import { platformFromProcess } from "../src/core/platform/server";
import { migrateSqliteDatabase, openSqliteDatabase } from "../src/db/sqlite";
import { ENABLED_FEATURES, FEATURE_MODULES } from "../src/manifest";

const createTestClient = (app: {
	fetch: (input: Request) => Promise<Response> | Response;
}) => {
	const cookieJar = new Map<string, string>();
	const rememberCookies = (response: Response) => {
		for (const cookie of response.headers.getSetCookie()) {
			const pair = cookie.split(";")[0] ?? "";
			const eq = pair.indexOf("=");
			if (eq > 0) cookieJar.set(pair.slice(0, eq), pair.slice(eq + 1));
		}
	};

	return async (path: string, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		headers.set("origin", "http://localhost:5173");
		if (cookieJar.size > 0 && !headers.has("cookie")) {
			headers.set(
				"cookie",
				[...cookieJar].map(([name, value]) => `${name}=${value}`).join("; "),
			);
		}
		const response = await app.fetch(
			new Request(`http://localhost:8787${path}`, { ...init, headers }),
		);
		rememberCookies(response);
		return response;
	};
};

const jsonOrThrow = async (response: Response) => {
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`${response.status} ${response.url} ${text}`);
	}
	return text ? (JSON.parse(text) as Record<string, unknown>) : {};
};

test("SQLite single-instance Bun server smoke test exercises full HTTP stack", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sqlite-server-smoke-"));
	const dbPath = join(dir, "app.db");

	try {
		const migratedDb = openSqliteDatabase(dbPath);
		try {
			migrateSqliteDatabase(migratedDb.client);
		} finally {
			await migratedDb.close();
		}

		const runtime = platformFromProcess(
			{
				SQL_DIALECT: "sqlite",
				DATABASE_URL: dbPath,
				BETTER_AUTH_SECRET: "smoke-secret-smoke-secret-smoke-secret",
				BILLING_MOCK_MODE: "true",
				TRUSTED_ORIGINS: "http://localhost:5173",
			},
			FEATURE_MODULES,
		);
		assert.equal(runtime.redis, null);
		assert.equal(runtime.platform.dialect, "sqlite");

		const { app, dependencies } = createApp(runtime.platform);
		const request = createTestClient(app);
		const enabled = new Set<string>(ENABLED_FEATURES);

		let issueId: string;
		const issueTitle = `sqlite smoke issue ${crypto.randomUUID().slice(0, 8)}`;

		try {
			// 1. Health check
			const healthRes = await request("/healthz");
			assert.equal(healthRes.status, 200);
			assert.deepEqual(await healthRes.json(), { ok: true });

			// 2. Sign-up + create organization
			const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
			const signupBody = await jsonOrThrow(
				await request("/api/auth/sign-up/email", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						email: `sqlite-smoke-${suffix}@example.com`,
						password: "smoke-password-1",
						name: "SQLite Smoke",
					}),
				}),
			);
			assert.ok((signupBody.user as { id?: string } | undefined)?.id);

			const orgBody = await jsonOrThrow(
				await request("/api/auth/organization/create", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						name: `Smoke Org ${suffix}`,
						slug: `smoke-${suffix}`,
					}),
				}),
			);
			const orgId =
				(orgBody.id as string | undefined) ??
				(orgBody.organization as { id?: string } | undefined)?.id;
			assert.ok(orgId, `missing orgId in ${JSON.stringify(orgBody)}`);

			// 3. Project + issue + comment + reaction toggle twice
			const projectRes = await jsonOrThrow(
				await request(`/api/orgs/${orgId}/projects`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						name: "Smoke Project",
						key: "SMK",
					}),
				}),
			);
			const project = projectRes.data as { id: string; key: string };
			assert.equal(typeof project.id, "string");

			const issueRes = await jsonOrThrow(
				await request(`/api/orgs/${orgId}/projects/${project.id}/issues`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ title: issueTitle }),
				}),
			);
			const issue = issueRes.data as {
				id: string;
				number: number;
				title: string;
			};
			assert.equal(typeof issue.id, "string");
			assert.equal(typeof issue.number, "number");
			issueId = issue.id;

			if (enabled.has("comments")) {
				const commentRes = await jsonOrThrow(
					await request(
						`/api/orgs/${orgId}/projects/${project.id}/issues/${issue.number}/comments`,
						{
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ body: "First smoke comment" }),
						},
					),
				);
				const comment = commentRes.data as { id: string };
				assert.equal(typeof comment.id, "string");

				const reactionAdd = await jsonOrThrow(
					await request(
						`/api/orgs/${orgId}/projects/${project.id}/issues/${issue.number}/comments/${comment.id}/reactions`,
						{
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ emoji: "👍" }),
						},
					),
				);
				assert.deepEqual(
					(reactionAdd.data as { reactions: unknown[] }).reactions,
					[{ emoji: "👍", count: 1, mine: true }],
				);

				const reactionRemove = await jsonOrThrow(
					await request(
						`/api/orgs/${orgId}/projects/${project.id}/issues/${issue.number}/comments/${comment.id}/reactions`,
						{
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ emoji: "👍" }),
						},
					),
				);
				assert.deepEqual(
					(reactionRemove.data as { reactions: unknown[] }).reactions,
					[],
				);
			}

			// 4. FTS5 search
			if (enabled.has("search")) {
				const searchRes = await jsonOrThrow(
					await request(
						`/api/orgs/${orgId}/search?q=${encodeURIComponent(issueTitle)}`,
					),
				);
				const searchIssues =
					(searchRes.data as { issues?: { title?: string }[] } | undefined)
						?.issues ?? [];
				assert.ok(searchIssues.some((entry) => entry.title === issueTitle));
			}

			// 5. Runtime config
			const initialConfig = await jsonOrThrow(await request("/api/config"));
			assert.equal(
				(initialConfig.data as { maintenance?: boolean }).maintenance,
				false,
			);
			await dependencies.services.configService.updateConfig({
				version: 1,
				maintenance: true,
				announcement: "Smoke maintenance",
				features: { beta: true },
			});
			const updatedConfig = await jsonOrThrow(await request("/api/config"));
			assert.deepEqual(updatedConfig.data, {
				version: 1,
				maintenance: true,
				announcement: "Smoke maintenance",
				features: { beta: true },
			});

			// 6. API key + public v1 endpoint (noop rate limiter must not 503)
			if (enabled.has("api-keys") && enabled.has("public-api")) {
				const apiKeyRes = await jsonOrThrow(
					await request(`/api/orgs/${orgId}/api-keys`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ name: "Smoke Key" }),
					}),
				);
				const apiKey = (apiKeyRes.data as { key: string }).key;
				assert.ok(apiKey.startsWith("sk_"));

				const v1ProjectsRes = await app.fetch(
					new Request("http://localhost:8787/api/v1/projects", {
						headers: {
							origin: "http://localhost:5173",
							authorization: `Bearer ${apiKey}`,
						},
					}),
				);
				assert.equal(v1ProjectsRes.status, 200);
				const v1ProjectsBody = (await v1ProjectsRes.json()) as {
					ok: boolean;
					data: { id: string }[];
				};
				assert.equal(v1ProjectsBody.ok, true);
				assert.ok(v1ProjectsBody.data.some((entry) => entry.id === project.id));
			}
		} finally {
			await runtime.close();
		}

		// 7. Re-open SQLite file and verify persisted issue row is on disk
		const reopened = openSqliteDatabase(dbPath);
		try {
			const row = reopened.sqlite
				.query("SELECT id, title FROM issues WHERE id = ?")
				.get(issueId) as { id: string; title: string } | null;
			assert.deepEqual(row, { id: issueId, title: issueTitle });
		} finally {
			await reopened.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
