import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { invalidateAiConversationQueries } from "../src/features/ai/data";
import { invalidateCycleQueries } from "../src/features/cycles/data";
import {
	aiConversationDetailKey,
	aiConversationListKey,
	aiUsageKey,
	cyclesRootKey,
	issueKey,
	issueRelationsKey,
} from "../src/features/keys";
import { invalidateRelationQueries } from "../src/features/relations/data";

test("one write refetches each active detail only once within its organization", async () => {
	const keys = [
		aiConversationDetailKey("org", "chat"),
		aiConversationListKey("org"),
		aiUsageKey("org"),
		cyclesRootKey("org", "p"),
		issueKey("org", "p", 1),
		issueRelationsKey("org", "p", 1),
		aiConversationDetailKey("other", "chat"),
		issueRelationsKey("other", "p", 1),
	];
	const client = new QueryClient();
	const calls = keys.map(() => 0);
	const stop = keys.map((queryKey, i) =>
		new QueryObserver(client, {
			queryKey,
			initialData: 0,
			staleTime: Infinity,
			queryFn: async () => ++calls[i],
		}).subscribe(() => {}),
	);
	try {
		await invalidateAiConversationQueries(client, "org", "chat");
		await invalidateRelationQueries(client, "org", "p", 1);
		assert.deepEqual(calls, [1, 1, 1, 1, 1, 1, 0, 0]);
		await invalidateCycleQueries(client, "org", "p");
		assert.deepEqual(calls, [1, 1, 1, 2, 2, 2, 0, 0]);
	} finally {
		for (const unsubscribe of stop) unsubscribe();
		client.clear();
	}
});
