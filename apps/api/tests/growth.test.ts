import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import type { CacheStore } from "../src/core/lib/kv/types";
import { createErrorHandler } from "../src/core/lib/on-error";
import {
	type AnalyticsCaptureInput,
	noopAnalytics,
} from "../src/core/lib/ports/analytics";
import type { SessionEnv } from "../src/core/middleware/auth";
import type { OrgEnv } from "../src/core/middleware/org";
import { createGrowthRoutes } from "../src/features/analytics/routes/growth";
import {
	createGrowthService,
	summarizeGrowth,
} from "../src/features/analytics/services/growth.service";
import { createIssuesRoutes } from "../src/features/issues/routes/issues";
import type { IssueService } from "../src/features/issues/services/issue.service";

const config = {
	POSTHOG_PROJECT_ID: "123",
	POSTHOG_ENDPOINT_KEY: "test-only",
	POSTHOG_DASHBOARD_ID: "456",
};
function memory() {
	const store = new Map<string, unknown>();
	const cache: CacheStore = {
		get: async <T>(key: string) => (store.get(key) as T | undefined) ?? null,
		set: async (key, value) => {
			store.set(key, value);
			return true;
		},
		delete: async (key) => store.delete(key),
	};
	return { cache, store };
}

test("growth uses exclusive complete signup windows, counting retention against an older cohort", () => {
	const data = summarizeGrowth(
		[
			["2026-12-04", "blog", 400, 400, 400, 400],
			["2026-12-05", "blog", 3, 3, 2, 1],
			["2026-12-11", "blog", 4, 4, 2, 2],
			["2026-12-12", "blog", 7, 6, 4, 0],
			["2026-12-18", "blog", 6, 4, 1, 0],
			["2026-12-19", "blog", 400, 400, 400, 0],
		],
		7,
		Date.parse("2026-12-26T12:00:00Z"),
	);
	assert.deepEqual(data.sources, [
		{
			source: "blog",
			signups: 13,
			joined: 10,
			activated: 5,
			eligible: 4,
			retained: 3,
		},
	]);
	assert.deepEqual(
		[data.from, data.to, data.retentionFrom, data.retentionTo],
		["2026-12-12", "2026-12-18", "2026-12-05", "2026-12-11"],
	);
});

test("growth fetches only a fixed endpoint, isolates credentials, throttles probes and bounds stale reads", async () => {
	const { cache, store } = memory();
	let runs = 0;
	let status = 200;
	const fetcher: typeof fetch = async (url, opts) => {
		runs++;
		assert.equal(
			String(url),
			"https://us.posthog.com/api/projects/123/endpoints/ops_growth_v1/run",
		);
		assert.equal(opts?.redirect, "error");
		assert.equal(opts?.body, "{}");
		assert.equal(
			new Headers(opts?.headers).get("authorization"),
			"Bearer test-only",
		);
		return Response.json(
			{ results: [], private_field: "must not leak" },
			{ status },
		);
	};
	const service = createGrowthService(config, cache, fetcher);
	const first = await service.read(7);
	assert.equal(first.status, "ready");
	assert.equal(
		first.dashboardUrl,
		"https://us.posthog.com/project/123/dashboard/456",
	);
	assert.equal(first.capture, false);
	assert.equal((await service.read(28)).status, "ready");
	assert.equal(runs, 1);
	assert.equal((await service.read(7, true)).status, "ready");
	assert.equal((await service.read(7, true)).status, "limited");
	assert.equal(runs, 2);
	assert.doesNotMatch(JSON.stringify([...store]), /must not leak|test-only/);
	const cacheKey = [...store.keys()][0];
	assert.ok(cacheKey);
	const expire = (minutes: number) =>
		store.set(cacheKey, {
			updatedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
			rows: [],
		});
	expire(16);
	status = 503;
	assert.equal((await service.read(7)).status, "stale");
	expire(31);
	assert.equal((await service.read(7)).status, "offline");
	expire(16);
	status = 403;
	assert.equal((await service.read(7)).status, "denied");
	assert.equal(store.size, 0);
});

test("growth rejects raw payloads, unsafe hosts and non-admin calls before dispatch", async () => {
	const { cache } = memory();
	let runs = 0;
	const fetcher: typeof fetch = async () => {
		runs++;
		return Response.json({
			results: [["2026-12-18", "email@example.com", 10, 8, 9, 7]],
		});
	};
	for (const invalid of [
		{ ...config, POSTHOG_API_HOST: "https://us.posthog.com.example.com" },
		{ ...config, POSTHOG_PROJECT_ID: "123?demo=1" },
		{ ...config, POSTHOG_API_KEY: config.POSTHOG_ENDPOINT_KEY },
		{ ...config, POSTHOG_PERSONAL_API_KEY: config.POSTHOG_ENDPOINT_KEY },
	]) {
		const result = await createGrowthService(invalid, cache, fetcher).read(7);
		assert.equal(result.status, "invalid");
	}
	assert.equal(
		(await createGrowthService({}, cache, fetcher).read(7)).status,
		"unconfigured",
	);
	const service = createGrowthService(config, cache, fetcher);
	const app = new Hono<SessionEnv>();
	app.onError(createErrorHandler("api"));
	let role = "user";
	app.use("*", async (c, next) => {
		c.set("session", { user: { id: "u", role } } as never);
		await next();
	});
	app.route("/", createGrowthRoutes(service));
	const path = "/api/admin/ops/metrics";
	assert.equal((await app.request(path)).status, 403);
	assert.equal(
		(await app.request(`${path}/test`, { method: "POST" })).status,
		403,
	);
	role = "admin";
	assert.equal((await app.request(`${path}?days=3`)).status, 400);
	assert.equal((await app.request(`${path}?query=other`)).status, 400);
	assert.equal(runs, 0);
	const response = await app.request(path);
	assert.equal(response.status, 200);
	assert.match(response.headers.get("Cache-Control") ?? "", /no-store/);
	const body = (await response.json()) as { data: { status: string } };
	assert.equal(body.data.status, "malformed");
	assert.doesNotMatch(JSON.stringify(body), /test-only|email@example/);
});

test("issue activation excludes impersonation, failed requests and private payloads", async () => {
	const app = new Hono<SessionEnv & OrgEnv>();
	let impersonatedBy: string | null = null;
	const captures: AnalyticsCaptureInput[] = [];
	const service = {
		createIssue: async () => ({ id: "i", title: "secret" }),
	} as unknown as IssueService;
	app.onError(createErrorHandler("api"));
	app.use("*", async (c, next) => {
		c.set("session", {
			user: { id: "u" },
			session: { impersonatedBy },
		} as never);
		c.set("orgMember", { orgId: "o" } as never);
		await next();
	});
	app.route(
		"/",
		createIssuesRoutes(service, {
			...noopAnalytics,
			enabled: true,
			capture: (input) => captures.push(input),
		}),
	);
	const post = (title: string) =>
		app.request("/api/orgs/o/projects/p/issues", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title }),
		});
	assert.equal((await post("")).status, 400);
	assert.equal((await post("secret")).status, 200);
	impersonatedBy = "admin";
	assert.equal((await post("secret")).status, 200);
	assert.deepEqual(captures, [
		{
			event: "issue.created",
			distinctId: "u",
			groups: { organization: "o" },
			properties: { version: 1 },
			includeRequestMeta: false,
		},
	]);
});
