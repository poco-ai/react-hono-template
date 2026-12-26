import assert from "node:assert/strict";
import { test } from "node:test";
import { createWebhookDeliveryDao } from "../src/features/webhooks/dao/webhook-delivery.dao";
import { seedOrganization } from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

/**
 * Guards the conditional UPDATE behind `claimAttempt`: it is the only thing
 * that prevents an at-least-once queue message from POSTing twice. Uses the
 * real migrations so the column/index shape matches production D1.
 */
const seedDelivery = async () => {
	const { db, sqlite } = createTestDb();
	seedOrganization(sqlite, { id: "org-1" });
	sqlite.run(
		"INSERT INTO webhooks (id, org_id, url, secret, events, active) VALUES ('hook-1', 'org-1', 'https://example.com/hook', 'secret', '[]', 1)",
	);
	const dao = createWebhookDeliveryDao(db);
	await dao.create({
		id: "del-1",
		orgId: "org-1",
		webhookId: "hook-1",
		event: "issue.created",
		payload: "{}",
		status: "pending",
	});
	return dao;
};

test("claimAttempt wins once per attempt and refuses unknown rows", async () => {
	const dao = await seedDelivery();
	assert.equal(await dao.claimAttempt("missing", 1), false);
	assert.equal(await dao.claimAttempt("del-1", 1), true);
	// A duplicate of the same queue message loses the claim.
	assert.equal(await dao.claimAttempt("del-1", 1), false);
});

test("claimAttempt allows the next attempt after a failure but never after success", async () => {
	const dao = await seedDelivery();
	assert.equal(await dao.claimAttempt("del-1", 1), true);
	await dao.recordAttempt("del-1", {
		attempts: 1,
		status: "failed",
		responseStatus: 500,
		lastError: "HTTP 500",
		lastAttemptAt: new Date(),
	});
	assert.equal(await dao.claimAttempt("del-1", 2), true);
	await dao.recordAttempt("del-1", {
		attempts: 2,
		status: "success",
		responseStatus: 204,
		lastError: null,
		lastAttemptAt: new Date(),
	});
	assert.equal(await dao.claimAttempt("del-1", 3), false);

	const row = await dao.findByIdUnscoped("del-1");
	assert.equal(row?.status, "success");
	assert.equal(row?.attempts, 2);
});

test("a late consumer cannot overwrite the outcome of a newer attempt", async () => {
	const dao = await seedDelivery();
	assert.equal(await dao.claimAttempt("del-1", 1), true);
	assert.equal(await dao.claimAttempt("del-1", 2), true);
	const result = {
		attempts: 2,
		status: "success",
		responseStatus: 204,
		lastAttemptAt: new Date(),
		lastError: null,
	};
	await dao.recordAttempt("del-1", result);
	await dao.recordAttempt("del-1", {
		...result,
		attempts: 1,
		status: "failed",
		responseStatus: 503,
	});
	const row = await dao.findByIdUnscoped("del-1");
	assert.equal(row?.status, "success");
	assert.equal(row?.attempts, 2);
});
