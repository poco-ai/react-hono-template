import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PLANS } from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { sessionKey } from "../src/features/keys";
import {
	endView,
	getView,
	startView,
	supportQuery,
} from "../src/features/support-view/data";
import {
	remaining,
	SupportBanner,
	ViewAs,
} from "../src/features/support-view/support-view";

test("countdown rounds up to the next second and hides expired or malformed snapshots", () => {
	const now = Date.parse("2026-01-01T12:00:00Z");
	assert.equal(remaining("2026-01-01T12:15:00Z", now), "15:00");
	assert.equal(remaining("2026-01-01T12:00:00.001Z", now), "00:01");
	assert.equal(remaining("2026-01-01T12:00:00Z", now), null);
	assert.equal(remaining("invalid", now), null);
});

test("start and exit only address the support API and keep the scope out of URLs", async () => {
	const original = globalThis.fetch;
	const calls: { url: string; method: string; body: unknown }[] = [];
	globalThis.fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({
				url: String(input),
				method: init?.method ?? "GET",
				body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
			});
			return Response.json({
				ok: true,
				data: { enabled: true, fresh: true, view: null },
			});
		},
		{ preconnect: original.preconnect },
	) as typeof fetch;
	try {
		const scope = {
			userId: "target",
			orgId: "customer",
			reason: "billing" as const,
		};
		await getView();
		await startView(scope);
		await endView();
		const url = "/api/admin/ops/view-as";
		assert.deepEqual(calls, [
			{ url, method: "GET", body: null },
			{ url, method: "POST", body: scope },
			{ url, method: "DELETE", body: null },
		]);
	} finally {
		globalThis.fetch = original;
	}
});

test("read-only mode replaces all underlying actions, scopes state per session and hides expired targets", () => {
	const cache = new QueryClient();
	cache.setQueryData(sessionKey(), {
		user: { id: "admin", role: "admin" },
		session: { id: "session", expiresAt: new Date(Date.now() + 60_000) },
	});
	const query = supportQuery("session");
	assert.notDeepEqual(query.queryKey, supportQuery("other").queryKey);
	assert.equal(query.gcTime, 0);
	const render = () =>
		renderToStaticMarkup(
			<QueryClientProvider client={cache}>
				<SupportBanner>
					{"Editable content"}
					<ViewAs userId="target" orgId="org" />
				</SupportBanner>
			</QueryClientProvider>,
		);
	cache.setQueryData(query.queryKey, {
		enabled: false,
		fresh: false,
		view: null,
	});
	assert.equal(render(), "Editable content");
	cache.setQueryData(query.queryKey, {
		enabled: true,
		fresh: true,
		view: null,
	});
	assert.match(render(), /Start support view/);
	const view = {
		userId: "target",
		orgId: "org",
		orgName: "Acme",
		role: "member",
		plan: "free" as const,
		emailVerified: true,
		frozen: false,
		reason: "access",
		memberCount: 3,
		memberLimit: PLANS.free.members,
		expiresAt: new Date(Date.now() + 60_000).toISOString(),
	};
	cache.setQueryData(query.queryKey, { enabled: true, fresh: true, view });
	const html = render();
	assert.match(html, /Acme/);
	assert.ok(html.includes(`3 / ${PLANS.free.members}`));
	assert.match(html, /Exit view/);
	assert.doesNotMatch(html, /Editable content|Start support view/);
	cache.setQueryData(query.queryKey, {
		enabled: true,
		fresh: true,
		view: { ...view, expiresAt: new Date(0).toISOString() },
	});
	const expired = render();
	assert.doesNotMatch(expired, /Acme|Editable content/);
	assert.match(expired, /Checking support access/);
	cache.clear();
});
