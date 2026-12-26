import assert from "node:assert/strict";
import { test } from "node:test";
import { composeModules } from "../src/core/compose";
import { platformFromBindings } from "../src/core/platform/cloudflare";
import { platformFromProcess } from "../src/core/platform/server";
import { analyticsModule } from "../src/features/analytics/module";
import { opsAlertsModule } from "../src/features/ops-alerts/module";
import { opsSettingsModule } from "../src/features/ops-settings/module";
import { supportViewModule } from "../src/features/support-view/module";
import { createTestDb } from "./helpers/test-db";

test("Worker and Bun forward private operations settings through the same module ports", async () => {
	const modules = [
		analyticsModule,
		opsSettingsModule,
		opsAlertsModule,
		supportViewModule,
	];
	const env = {
		SQL_DIALECT: "sqlite",
		DATABASE_URL: ":memory:",
		BETTER_AUTH_SECRET: "test-only-local-development-123456789",
		POSTHOG_API_HOST: "https://eu.posthog.com",
		POSTHOG_PROJECT_ID: "1234",
		POSTHOG_DASHBOARD_ID: "5678",
		OPS_SETTINGS_KEY: btoa("ab".repeat(16)),
		OPS_ALERTS_ENV: "ci",
		OPS_ALERTS_ENABLED: "true",
		OPS_ALERTS_TIMEZONE: "Asia/Shanghai",
		OPS_ALERTS_POSTHOG_TOKEN: "fixture".repeat(6),
		OPS_ALERTS_POSTHOG_IDS: "growth",
		OPS_ALERTS_FEISHU_URL:
			"https://open.feishu.cn/open-apis/bot/v2/hook/local-fixture",
		SUPPORT_VIEW_ENABLED: "true",
	};
	const worker = platformFromBindings(
		{ ...env, DB: {}, KV: {} } as unknown as Env,
		modules,
	);
	const runtime = platformFromProcess(env, modules);
	const { sqlite, db } = createTestDb();
	try {
		for (const key of [
			"analyticsConfig",
			"opsAlertsEnv",
			"opsSettingsEnv",
			"supportViewEnv",
		] as const) {
			assert.deepEqual(runtime.platform[key], worker[key], key);
		}
		const { services } = composeModules(
			{ ...runtime.platform, db },
			modules,
		).dependencies;
		const settings = await services.opsSettingsService.list();
		assert.equal(settings.configured, true);
		assert.equal(settings.deliveryEnabled, true);
		assert.equal(services.supportViewService.enabled, true);
		// A private dashboard link alone must never make a request to PostHog.
		const growth = await services.growthService.read(7);
		assert.equal(
			growth.dashboardUrl,
			"https://eu.posthog.com/project/1234/dashboard/5678",
		);
		assert.equal(growth.capture, false);
		assert.equal(growth.status, "unconfigured");
		const inbox = await services.opsAlertsService.overview("admin", "all", 1);
		assert.equal(inbox.environment, "ci");
		assert.equal(inbox.timeZone, "Asia/Shanghai");
		assert.equal(inbox.posthog, true);
		assert.equal(
			inbox.targets.find((t) => t.channel === "feishu")?.ready,
			true,
		);
		const payload = JSON.stringify([growth, settings, inbox]);
		for (const secret of [
			env.OPS_SETTINGS_KEY,
			env.OPS_ALERTS_POSTHOG_TOKEN,
			env.OPS_ALERTS_FEISHU_URL,
		])
			assert.ok(!payload.includes(secret));
	} finally {
		await runtime.close();
		sqlite.close();
	}
});
