import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { useAuthBanAdminUser } from "../src/features/admin/data";
import { adminUsersSearchSchema } from "../src/features/admin/search";
import { adminStatsKey } from "../src/features/keys";

test("admin user filters and pagination survive URL round trips", () => {
	const search = {
		page: "3",
		search: "Alice",
		field: "name",
		operator: "starts_with",
		status: "banned",
		sort: "name",
		direction: "asc",
	};
	const parsed = adminUsersSearchSchema.parse(
		Object.fromEntries(new URLSearchParams(search)),
	);
	assert.deepEqual(parsed, { ...search, page: 3 });
	assert.deepEqual(
		adminUsersSearchSchema.parse({
			page: "bad",
			field: "unknown",
			operator: "raw",
			status: "unknown",
			sort: "secret",
			direction: "unknown",
		}),
		{
			page: 1,
			field: "email",
			operator: "contains",
			status: "all",
			sort: "createdAt",
			direction: "desc",
		},
	);
});

type Ban = ReturnType<typeof useAuthBanAdminUser>["mutateAsync"];
function BanButton({ connect }: { connect: (ban: Ban) => void }) {
	const client = {
		admin: {
			banUser: async ({ userId }: { userId: string }) => {
				if (userId === "blocked") throw new Error("denied");
				return { user: { id: userId } };
			},
		},
	};
	connect(useAuthBanAdminUser(client as never, "actor").mutateAsync);
	return null;
}

test("admin writes retain Better Auth metadata and only refresh stats on success", async () => {
	const client = new QueryClient();
	client.setQueryData(adminStatsKey(), 1);
	let ban!: Ban;
	renderToString(
		createElement(
			QueryClientProvider,
			{ client },
			createElement(BanButton, {
				connect: (fn) => {
					ban = fn;
				},
			}),
		),
	);
	try {
		await assert.rejects(ban({ userId: "blocked" }), /denied/);
		assert.equal(client.getQueryState(adminStatsKey())?.isInvalidated, false);
		await ban({ userId: "ok" });
		assert.equal(client.getQueryState(adminStatsKey())?.isInvalidated, true);
		const mutation = client.getMutationCache().getAll().at(-1);
		assert.ok(mutation?.options.mutationKey);
		assert.ok(mutation?.meta?.awaits);
	} finally {
		client.clear();
	}
});
