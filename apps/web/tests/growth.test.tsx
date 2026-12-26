import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { type GrowthReport, growthQuery } from "../src/features/analytics/data";
import { GrowthPage } from "../src/features/analytics/growth-page";

function render(report: GrowthReport) {
	const cache = new QueryClient();
	cache.setQueryData(growthQuery(7).queryKey, report);
	const html = renderToStaticMarkup(
		<QueryClientProvider client={cache}>
			<GrowthPage />
		</QueryClientProvider>,
	);
	cache.clear();
	return html;
}

const report: GrowthReport = {
	status: "ready",
	capture: true,
	dashboardUrl: null,
	updatedAt: "2026-12-26T10:00:00Z",
	from: "2026-12-12",
	to: "2026-12-18",
	retentionFrom: "2026-12-05",
	retentionTo: "2026-12-11",
	sources: [
		{
			source: "email",
			signups: 10,
			joined: 8,
			activated: 5,
			eligible: 4,
			retained: 3,
		},
	],
};

test("growth shows activation and retention with their own denominators and no secondary copy", () => {
	const html = render(report);
	assert.match(html, /Activation rate/);
	assert.match(html, /50%/);
	assert.match(html, /75%/);
	assert.match(html, /Email signup/);
	assert.doesNotMatch(
		html,
		/data-slot="card-description"|<p\b|7-day activation/,
	);
});

test("missing reporting credentials show a single status without setup steps or empty metrics", () => {
	const html = render({
		...report,
		status: "unconfigured",
		updatedAt: null,
		sources: [],
	});
	assert.match(html, /PostHog report not configured/);
	assert.doesNotMatch(
		html,
		/<ol\b|<table\b|data-slot="card-description"|Test connection/,
	);
});
