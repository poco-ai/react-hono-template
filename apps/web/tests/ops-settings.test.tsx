import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_RUNTIME_CONFIG } from "@workspace/shared";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChannelEditor } from "../src/features/ops-settings/channel-editor";
import {
	checkCredential,
	configQuery,
	putRevision,
	savePublicConfig,
} from "../src/features/ops-settings/data";
import { WorkspaceNotice } from "../src/features/ops-settings/workspace-notice";

type RequestRecord = { path: string; method: string; body: unknown };
async function transport(run: (requests: RequestRecord[]) => Promise<void>) {
	const original = globalThis.fetch;
	const requests: RequestRecord[] = [];
	globalThis.fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const method = init?.method ?? "GET";
			const path = new URL(String(input), "http://localhost").pathname;
			const body =
				typeof init?.body === "string" ? JSON.parse(init.body) : null;
			requests.push({ path, method, body });
			const data =
				path === "/api/config"
					? { ...DEFAULT_RUNTIME_CONFIG, features: { beta: true } }
					: {};
			return Response.json({ ok: true, data });
		},
		{ preconnect: original.preconnect },
	) as typeof fetch;
	try {
		await run(requests);
	} finally {
		globalThis.fetch = original;
	}
}
test("draft checks do not send by default and revision actions never target the public endpoint", () =>
	transport(async (requests) => {
		const channel = "telegram";
		const credential = { token: "fake-secret", chatId: "1234" };
		await checkCredential(channel, credential);
		await checkCredential(channel, credential, true);
		await putRevision({
			channel,
			version: 2,
			action: "publish",
			label: "Team",
			credential,
		});
		await putRevision({
			channel,
			version: 3,
			action: "restore",
			restoreVersion: 2,
		});
		await putRevision({ channel, version: 4, action: "revoke" });
		const path = "/api/admin/ops/settings";
		assert.deepEqual(requests, [
			{
				path: `${path}/check`,
				method: "POST",
				body: { channel, credential, send: false },
			},
			{
				path: `${path}/check`,
				method: "POST",
				body: { channel, credential, send: true },
			},
			{
				path,
				method: "PUT",
				body: {
					channel,
					version: 2,
					action: "publish",
					label: "Team",
					credential,
				},
			},
			{
				path,
				method: "PUT",
				body: { channel, version: 3, action: "restore", restoreVersion: 2 },
			},
			{ path, method: "PUT", body: { channel, version: 4, action: "revoke" } },
		]);
	}));
test("notices preserve fresh public feature flags, drop unknown fields and reject stale edits", () =>
	transport(async (requests) => {
		const update = {
			previous: DEFAULT_RUNTIME_CONFIG,
			maintenance: true,
			announcement: "  ",
			credential: "fake-secret",
		};
		await savePublicConfig(update);
		assert.deepEqual(requests.at(-1), {
			path: "/api/admin/config",
			method: "PUT",
			body: {
				maintenance: true,
				announcement: null,
				version: 1,
				features: { beta: true },
			},
		});
		await assert.rejects(
			savePublicConfig({
				...update,
				previous: { ...DEFAULT_RUNTIME_CONFIG, announcement: "Before" },
			}),
			{ code: "CONFLICT" },
		);
		assert.equal(requests.filter((r) => r.method === "PUT").length, 1);
	}));

function render(children: ReactNode, queryClient = new QueryClient()) {
	return renderToStaticMarkup(
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
	);
}
test("locked editors mask all bot fields and keep revocation available", () => {
	const html = render(
		<ChannelEditor
			lockReason="noKey"
			delivery={false}
			item={{
				channel: "telegram",
				version: 1,
				status: "unavailable",
				keyId: null,
				updatedAt: "2026-12-26T12:00:00Z",
				label: "Team",
				history: [],
			}}
		/>,
	);
	assert.match(html, /<fieldset disabled/);
	assert.match(html, /Missing encryption key/);
	assert.doesNotMatch(html, /data-slot="card-description"|channel-label-error/);
	assert.equal(html.match(/type="password"/g)?.length, 2);
	assert.match(html, /Revoke credentials/);
});
test("workspace notices render as plain text and disappear when cleared", () => {
	const cache = new QueryClient();
	const { queryKey } = configQuery();
	cache.setQueryData(queryKey, {
		...DEFAULT_RUNTIME_CONFIG,
		announcement: "<script>alert(1)</script>",
	});
	const html = render(<WorkspaceNotice />, cache);
	assert.match(html, /&lt;script&gt;/);
	assert.doesNotMatch(html, /<script>/);
	cache.setQueryData(queryKey, DEFAULT_RUNTIME_CONFIG);
	assert.equal(render(<WorkspaceNotice />, cache), "");
	cache.clear();
});
