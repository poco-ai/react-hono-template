import assert from "node:assert/strict";
import { test } from "node:test";
import { createAlertConfig } from "../src/features/ops-alerts/config";
import { createOpsAlertsService } from "../src/features/ops-alerts/service";
import { createWebhookDeliveryDao } from "../src/features/webhooks/dao/webhook-delivery.dao";
import { seedOrganization } from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

test("webhook failures and overdue jobs generate an aggregate-only internal alert", async () => {
	const { db, sqlite } = createTestDb();
	seedOrganization(sqlite, { id: "workspace" });
	sqlite.run(
		"INSERT INTO webhooks(id,org_id,url,secret,events) VALUES('w','workspace','https://invalid.example','private-token','[]')",
	);
	const { create, countStalled } = createWebhookDeliveryDao(db);
	const ops = createOpsAlertsService({
		db,
		config: createAlertConfig({}),
		audit: { record: async () => {} },
		appWebUrl: "https://example.invalid",
		countStalled,
	});
	for (const status of ["pending", "failed", "success"]) {
		await create({
			id: status,
			status,
			webhookId: "w",
			orgId: "workspace",
			event: "issue.created",
			payload: "private-payload",
		});
	}
	const at = Date.now();
	await ops.run(new Date(at + 1000));
	const read = async () => await ops.overview("admin", "active", 1);
	const view = await read();
	assert.equal(view.items[0].rule, "delivery");
	assert.equal(view.items[0].subject, "1");
	assert.equal(view.deliveries.length, 0);
	assert.doesNotMatch(
		JSON.stringify(view),
		/private-|invalid.example|workspace/,
	);
	await ops.run(new Date(at + 16 * 60_000));
	const next = await read();
	assert.equal(next.items.length, 1);
	assert.equal(next.items[0].occurrences, 2);
	assert.equal(next.items[0].subject, "1");
});
