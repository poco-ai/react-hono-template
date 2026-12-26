import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { type AlertItem, alertsQuery } from "../src/features/ops-alerts/data";
import { AdminAlertsPage } from "../src/features/ops-alerts/page";

const now = new Date().toISOString();
const incident: AlertItem = {
	id: "a7887845-0c84-40d9-92fe-5aab1c70c539",
	rule: "security",
	severity: "P1",
	subject: "admin.org.frozen",
	state: "open",
	mine: false,
	assigned: false,
	targets: [],
	digest: null,
	occurrences: 1,
	mutedUntil: null,
	createdAt: now,
	lastSeenAt: now,
	resolvedAt: null,
};

function render(item: AlertItem) {
	const cache = new QueryClient();
	cache.setQueryData(alertsQuery().queryKey, {
		enabled: false,
		environment: "local",
		posthog: false,
		timeZone: "UTC",
		targets: [],
		rules: [],
		deliveries: [],
		hasMore: false,
		counts: [{ state: item.state, n: 1 }],
		items: [item],
	});
	const html = renderToStaticMarkup(
		<QueryClientProvider client={cache}>
			<AdminAlertsPage />
		</QueryClientProvider>,
	);
	cache.clear();
	return html;
}

test("the alert inbox shows available actions for the current operator and requires manual recovery", () => {
	const open = render(incident);
	assert.match(open, /In-app only/);
	assert.match(open, /Organization frozen/);
	assert.match(open, />Claim</);
	assert.doesNotMatch(open, />Confirm recovery</);
	const claimed = { ...incident, state: "claimed" as const, assigned: true };
	assert.doesNotMatch(render(claimed), /Mute for 1 hour|Submit for review/);
	assert.match(render({ ...claimed, mine: true }), /Submit for review/);
	assert.match(
		render({ ...claimed, mine: true, state: "verifying" }),
		/Confirm recovery/,
	);
	assert.doesNotMatch(
		render({ ...claimed, mine: true, state: "resolved" }),
		/Mute for 1 hour|Confirm recovery/,
	);
});

test("query filters, paging and sensitive cache lifecycle are distinct", () => {
	const current = alertsQuery();
	assert.equal(current.gcTime, 0);
	assert.notDeepEqual(current.queryKey, alertsQuery("mine").queryKey);
	assert.notDeepEqual(current.queryKey, alertsQuery("active", 2).queryKey);
});
