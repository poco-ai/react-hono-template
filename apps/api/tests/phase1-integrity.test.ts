import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { updateQuotaPolicySchema } from "@workspace/shared";
import { sql } from "drizzle-orm";
import { createAdminUserDao } from "../src/core/dao/admin-user.dao";
import { createOrganizationDao } from "../src/core/dao/organization.dao";
import { createCleanupService } from "../src/core/services/cleanup.service";
import { createAiConversationDao } from "../src/features/ai/dao/ai-conversation.dao";
import { createAttachmentDao } from "../src/features/attachments/dao/attachment.dao";
import { createQuotaDao } from "../src/features/billing/dao/quota.dao";
import {
	createQuotaCleanupHandler,
	createQuotaService,
} from "../src/features/billing/services/quota.service";
import { createCommentDao } from "../src/features/comments/dao/comment.dao";
import { createCommentMentionDao } from "../src/features/comments/dao/comment-mention.dao";
import { createCommentReactionDao } from "../src/features/comments/dao/comment-reaction.dao";
import { createCommentService } from "../src/features/comments/services/comment.service";
import { createIssueDao } from "../src/features/issues/dao/issue.dao";
import { createLabelDao } from "../src/features/labels/dao/label.dao";
import { createNotificationDao } from "../src/features/notifications/dao/notification.dao";
import { createProjectUpdateDao } from "../src/features/project-updates/dao/project-update.dao";
import { createStatusDao } from "../src/features/statuses/dao/status.dao";
import { createViewDao } from "../src/features/views/dao/view.dao";
import { createWebhookDeliveryDao } from "../src/features/webhooks/dao/webhook-delivery.dao";
import {
	seedIssue,
	seedOrganization,
	seedProject,
	seedStatus,
	seedUser,
} from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

test("createManyWithNumbers builds every statement on tx and assigns contiguous numbers across chunks", async () => {
	const { sqlite, db, batches } = createTestDb();
	seedUser(sqlite, { id: "u1" });
	seedProject(sqlite, { id: "p1", orgId: "org", key: "WEB", nextNumber: 1 });
	seedStatus(sqlite, { id: "s1", orgId: "org", isDefault: true });
	const issueDao = createIssueDao(db);

	const rows = Array.from({ length: 14 }, (_, i) => ({
		id: `issue-${i}`,
		orgId: "org",
		projectId: "p1",
		title: `Bulk ${i}`,
		description: null,
		statusId: "s1",
		priority: 0,
		assigneeId: null,
		createdById: "u1",
		dueDate: null,
		estimate: null,
		parentId: null,
		cycleId: null,
	}));
	await issueDao.createManyWithNumbers("org", "p1", rows, []);
	assert.equal(batches.length, 1);
	const numbers = (
		sqlite
			.query(
				"SELECT number FROM issues WHERE project_id = 'p1' ORDER BY number",
			)
			.all() as { number: number }[]
	).map((r) => r.number);
	assert.deepEqual(
		numbers,
		Array.from({ length: 14 }, (_, i) => i + 1),
	);
});

test("project-update health rollup only applies when editing the newest health update", async () => {
	const { sqlite, db } = createTestDb();
	seedUser(sqlite, { id: "u1" });
	seedProject(sqlite, { id: "p1", orgId: "org", health: "on_track" });
	const dao = createProjectUpdateDao(db);

	await dao.create({
		id: "upd-old",
		orgId: "org",
		projectId: "p1",
		authorId: "u1",
		body: "older",
		health: "on_track",
	});
	sqlite.run(
		"UPDATE project_updates SET created_at = 1000 WHERE id = 'upd-old'",
	);
	await dao.create({
		id: "upd-new",
		orgId: "org",
		projectId: "p1",
		authorId: "u1",
		body: "newer",
		health: "at_risk",
	});
	sqlite.run(
		"UPDATE project_updates SET created_at = 2000 WHERE id = 'upd-new'",
	);

	await dao.update("org", "p1", "upd-old", { health: "off_track" });
	const afterOld = sqlite
		.query("SELECT health FROM projects WHERE id = 'p1'")
		.get() as { health: string };
	assert.equal(afterOld.health, "at_risk");

	await dao.update("org", "p1", "missing", { health: "off_track" });
	const afterMissing = sqlite
		.query("SELECT health FROM projects WHERE id = 'p1'")
		.get() as { health: string };
	assert.equal(afterMissing.health, "at_risk");

	await dao.update("org", "p1", "upd-new", { health: "off_track" });
	const afterNew = sqlite
		.query("SELECT health FROM projects WHERE id = 'p1'")
		.get() as { health: string };
	assert.equal(afterNew.health, "off_track");
});

test("quota schema accepts 5 GiB Pro storage and rejects unsafe integers", () => {
	const fiveGiB = 5 * 1024 * 1024 * 1024;
	assert.equal(
		updateQuotaPolicySchema.safeParse({
			meter: "storage.bytes",
			mode: "independent",
			included: fiveGiB,
			creditRate: 1024 * 1024,
		}).success,
		true,
	);
	assert.equal(
		updateQuotaPolicySchema.safeParse({
			meter: "storage.bytes",
			mode: "independent",
			included: Number.MAX_SAFE_INTEGER + 1,
			creditRate: 1024,
		}).success,
		false,
	);
});

test("deleteComment batches attachment and notification cleanup and refunds exact bytes after commit", async () => {
	const { sqlite, db, batches } = createTestDb();
	seedUser(sqlite, { id: "u1" });
	seedProject(sqlite, { id: "p1", orgId: "org" });
	seedStatus(sqlite, { id: "s1", orgId: "org", isDefault: true });
	seedIssue(sqlite, {
		id: "i1",
		orgId: "org",
		projectId: "p1",
		number: 1,
		statusId: "s1",
	});
	const commentDao = createCommentDao(db);
	const attachmentDao = createAttachmentDao(db);
	const notificationDao = createNotificationDao(db);
	await commentDao.create({
		id: "c1",
		orgId: "org",
		issueId: "i1",
		authorId: "u1",
		body: "hello",
	});
	await attachmentDao.create({
		id: "a1",
		orgId: "org",
		issueId: "i1",
		commentId: "c1",
		uploaderId: "u1",
		key: "orgs/org/issues/i1/comments/c1/file.txt",
		filename: "file.txt",
		contentType: "text/plain",
		size: 4096,
	});
	await notificationDao.createMany([
		{
			id: "n1",
			orgId: "org",
			userId: "u1",
			type: "issue_commented",
			issueId: "i1",
			commentId: "c1",
			actorId: "u1",
		},
	]);

	const events: string[] = [];
	const service = createCommentService({
		commentDao,
		issueDao: createIssueDao(db),
		projectDao: {
			findById: async () => ({ id: "p1", orgId: "org", archived: false }),
		} as never,
		files: {
			forComments: async () => new Map(),
			keysForComment: (orgId, cid) =>
				attachmentDao.listKeysForCommentThread(orgId, cid),
			threadObjectsForComment: (orgId, cid) =>
				attachmentDao.listObjectsForCommentThread(orgId, cid),
			deleteCommentThreadRows: (orgId, cid) =>
				attachmentDao.deleteForCommentThread(orgId, cid),
			deleteCommentThreadStatements: (tx, orgId, cid) => [
				attachmentDao.deleteForCommentThreadStatement(tx, orgId, cid),
			],
			removeObjects: async (keys) => {
				events.push(`remove:${keys.join(",")}`);
			},
		},
		notifications: {
			onCommentCreated: async () => {},
			onCommentResolved: async () => {},
			clearCommentReferencesStatements: (tx, orgId, cids) =>
				notificationDao.clearCommentReferencesStatements(tx, orgId, cids),
		},
		storageUsage: {
			getOrgUsage: async () => ({
				attachments: 1000,
				pending: 0,
				media: 0,
				total: 1000,
			}),
			refundGauge: async (_orgId, prev, next, sourceId) => {
				events.push(`refund:${prev}->${next}:${sourceId}`);
			},
		},
	});

	const beforeBatches = batches.length;
	await service.deleteComment("org", "p1", 1, "c1", "u1");
	assert.equal(batches.length - beforeBatches, 1);
	assert.equal(
		await attachmentDao.existsByKey("orgs/org/issues/i1/comments/c1/file.txt"),
		false,
	);
	const notif = sqlite
		.query("SELECT comment_id FROM notifications WHERE id = 'n1'")
		.get() as { comment_id: string | null };
	assert.equal(notif.comment_id, null);
	assert.deepEqual(events, [
		"refund:5096->1000:c1",
		"remove:orgs/org/issues/i1/comments/c1/file.txt",
	]);
});

test("quotaDao finalizeReservation checks preconditions and cleanup reconciles stale holds", async () => {
	const { sqlite, db, batches } = createTestDb();
	seedOrganization(sqlite, { id: "org" });
	seedUser(sqlite, { id: "u1" });
	seedProject(sqlite, { id: "p1", orgId: "org" });
	seedStatus(sqlite, { id: "s1", orgId: "org", isDefault: true });
	seedIssue(sqlite, {
		id: "i1",
		orgId: "org",
		projectId: "p1",
		statusId: "s1",
	});
	const dao = createQuotaDao(db);

	await dao.ensureUsageBalance("org", "ai.tokens", "2026-12", 100);
	const held = await dao.reserve({
		orgId: "org",
		meter: "ai.tokens",
		periodKey: "2026-12",
		estimated: 50,
		meterHeld: 50,
		creditsHeld: 0,
		idempotencyKey: "ai:drift",
		actorId: null,
		dimensions: null,
	});
	assert.ok(held);
	// Reserve with creditsHeld=0 skips updating credit_balances.reserved.
	const lastReserveSql = (
		batches.at(-1) as { toSQL: () => { sql: string } }[]
	).map((s) => s.toSQL().sql);
	assert.ok(
		!lastReserveSql.some((q) => q.startsWith('update "credit_balances"')),
	);

	// Drift reserved down below meterHeld: finalize must refuse to flip status.
	sqlite.run(
		"UPDATE usage_balances SET reserved = 10 WHERE org_id = 'org' AND meter = 'ai.tokens' AND period_key = '2026-12'",
	);
	const won = await dao.finalizeReservation({
		reservationId: held.id,
		orgId: "org",
		meter: "ai.tokens",
		periodKey: "2026-12",
		status: "settled",
		settled: 50,
		meterHeld: 50,
		meterUsed: 50,
		creditsHeld: 0,
		creditsUsed: 0,
		ledger: {
			id: "led-1",
			orgId: "org",
			meter: "ai.tokens",
			quantity: 50,
			creditsDelta: 0,
			actorType: null,
			actorId: null,
			sourceType: "settle",
			sourceId: held.id,
			dimensions: null,
			idempotencyKey: `settle:${held.id}`,
			periodKey: "2026-12",
		},
	});
	assert.equal(won, false);
	assert.equal((await dao.findReservationById(held.id))?.status, "held");
	const finalizeSql = (
		batches.at(-1) as { toSQL: () => { sql: string } }[]
	).map((s) => s.toSQL().sql);
	assert.match(finalizeSql[0] ?? "", /insert into "credit_balances"/i);

	// Stale storage hold reconciliation: settle when registered, release when absent.
	const now = new Date("2026-12-26T00:00:00.000Z");
	sqlite.run(
		"UPDATE quota_reservations SET updated_at = 1 WHERE id = ?",
		held.id,
	);
	sqlite.run(
		"INSERT INTO quota_reservations (id, org_id, meter, period_key, estimated, meter_held, credits_held, status, idempotency_key, updated_at) VALUES ('res-registered', 'org', 'storage.bytes', 'gauge', 100, 0, 0, 'held', 'storage:k-ok', 1), ('res-orphan', 'org', 'storage.bytes', 'gauge', 100, 0, 0, 'held', 'storage:k-gone', 1)",
	);
	const actions: string[] = [];
	const cleanup = createQuotaCleanupHandler({
		quotaDao: dao,
		quotaService: {
			settle: async ({ idempotencyKey }) => {
				actions.push(`settle:${idempotencyKey}`);
			},
			release: async ({ idempotencyKey }) => {
				actions.push(`release:${idempotencyKey}`);
			},
		},
		storageExists: async (key) => key === "k-ok",
	});
	const res = await cleanup(now);
	assert.equal(res.reconciledReservations, 3);
	assert.ok(actions.includes("settle:storage:k-ok"));
	assert.ok(actions.includes("release:storage:k-gone"));
	assert.ok(actions.includes("release:ai:drift"));
});

test("chunked inArray queries handle 120 IDs safely under D1 limits", async () => {
	const { sqlite, db } = createTestDb();
	seedUser(sqlite, { id: "u1" });
	seedOrganization(sqlite, { id: "org" });
	seedOrganization(sqlite, { id: "other" });
	seedProject(sqlite, { id: "p1", orgId: "org" });
	seedStatus(sqlite, { id: "s1", orgId: "org", isDefault: true });
	seedIssue(sqlite, {
		id: "i1",
		orgId: "org",
		projectId: "p1",
		statusId: "s1",
	});

	const ids = Array.from({ length: 120 }, (_, i) => `id-${i}`);
	for (const id of ids) {
		sqlite.run(
			"INSERT INTO comments (id, org_id, issue_id, author_id, body) VALUES (?, 'org', 'i1', 'u1', ?)",
			id,
			`Body ${id}`,
		);
		sqlite.run(
			"INSERT INTO labels (id, org_id, name) VALUES (?, 'org', ?)",
			id,
			`label-${id}`,
		);
	}
	assert.equal(
		(await createAttachmentDao(db).listByCommentIds("org", ids)).length,
		0,
	);
	assert.equal(
		(await createCommentReactionDao(db).listByComments(ids)).length,
		0,
	);
	assert.equal(
		(await createCommentMentionDao(db).listByComments(ids)).length,
		0,
	);
	assert.equal((await createLabelDao(db).findByIds("org", ids)).length, 120);

	// Notification excerpt lookup is org-scoped and chunked.
	sqlite.run(
		"INSERT INTO comments (id, org_id, issue_id, author_id, body) VALUES ('foreign-comment', 'other', 'i1', 'u1', 'secret')",
	);
	sqlite.run(
		"INSERT INTO notifications (id, org_id, user_id, type, issue_id, comment_id) VALUES ('n-foreign', 'org', 'u1', 'issue_commented', 'i1', 'foreign-comment')",
	);
	const page = await createNotificationDao(db).listByUser("org", "u1", {
		filter: "all",
		page: 1,
		pageSize: 20,
	});
	assert.equal(page.items[0]?.commentExcerpt, null);
});

test("instrMatch search escapes wildcards and matches case-insensitively", async () => {
	const { sqlite, db } = createTestDb();
	seedOrganization(sqlite, {
		id: "o1",
		name: "Acme 100% Corp",
		slug: "acme-100",
	});
	seedOrganization(sqlite, {
		id: "o2",
		name: "Acme 1000 Corp",
		slug: "acme-1000",
	});
	seedUser(sqlite, {
		id: "u1",
		name: "Alice_Dev",
		email: "alice_dev@example.com",
	});
	seedUser(sqlite, {
		id: "u2",
		name: "AliceXDev",
		email: "alicexdev@example.com",
	});
	const convDao = createAiConversationDao(db);
	await convDao.create({
		id: "c1",
		orgId: "o1",
		userId: "u1",
		title: "50% savings",
		contextType: null,
		contextId: null,
	});
	await convDao.create({
		id: "c2",
		orgId: "o1",
		userId: "u1",
		title: "500 savings",
		contextType: null,
		contextId: null,
	});

	const orgs = await createOrganizationDao(db).list({
		page: 1,
		pageSize: 10,
		search: "100%",
	});
	assert.deepEqual(
		orgs.items.map((o) => o.id),
		["o1"],
	);

	const users = await createAdminUserDao(db).list({
		page: 1,
		pageSize: 10,
		search: "alice_dev",
	});
	assert.deepEqual(
		users.items.map((u) => u.id),
		["u1"],
	);

	const convs = await convDao.listByUser("o1", "u1", {
		limit: 10,
		search: "50%",
	});
	assert.deepEqual(
		convs.items.map((c) => c.id),
		["c1"],
	);
});

test("issue DESC sort puts NULL due dates and estimates last and NOT EXISTS scopes labels", async () => {
	const { sqlite, db } = createTestDb();
	seedProject(sqlite, { id: "p1", orgId: "org" });
	seedStatus(sqlite, { id: "s1", orgId: "org", isDefault: true });
	seedIssue(sqlite, {
		id: "i-null",
		orgId: "org",
		projectId: "p1",
		number: 1,
		statusId: "s1",
		dueDate: null,
		estimate: null,
	});
	seedIssue(sqlite, {
		id: "i-low",
		orgId: "org",
		projectId: "p1",
		number: 2,
		statusId: "s1",
		dueDate: 1000,
		estimate: 2,
	});
	seedIssue(sqlite, {
		id: "i-high",
		orgId: "org",
		projectId: "p1",
		number: 3,
		statusId: "s1",
		dueDate: 2000,
		estimate: 8,
	});
	const issueDao = createIssueDao(db);
	const byDueDesc = await issueDao.list("org", "p1", {
		page: 1,
		pageSize: 10,
		sort: "updated",
		sorts: [{ field: "dueDate", direction: "desc" }],
	});
	assert.deepEqual(
		byDueDesc.items.map((i) => i.id),
		["i-high", "i-low", "i-null"],
	);
	const byEstDesc = await issueDao.list("org", "p1", {
		page: 1,
		pageSize: 10,
		sort: "updated",
		sorts: [{ field: "estimate", direction: "desc" }],
	});
	assert.deepEqual(
		byEstDesc.items.map((i) => i.id),
		["i-high", "i-low", "i-null"],
	);
});

test("status and view default switches keep existing default when target is missing", async () => {
	const { sqlite, db } = createTestDb();
	seedOrganization(sqlite, { id: "org" });
	seedUser(sqlite, { id: "u1" });
	const statusDao = createStatusDao(db);
	await statusDao.create({
		id: "s1",
		orgId: "org",
		name: "Todo",
		category: "unstarted",
		color: "#000000",
		position: 0,
		isDefault: true,
	});
	assert.equal(
		await statusDao.updateWithDefault("org", "missing", { name: "X" }, true),
		null,
	);
	assert.equal((await statusDao.findById("org", "s1"))?.isDefault, true);

	const viewDao = createViewDao(db);
	await viewDao.create({
		id: "v1",
		orgId: "org",
		projectId: null,
		name: "Default",
		description: null,
		ownerId: "u1",
		shared: false,
		query: {},
		layout: "list",
		isDefault: true,
	});
	assert.equal(await viewDao.setDefault("org", "missing", "u1", true), null);
	assert.equal((await viewDao.findById("org", "v1"))?.isDefault, true);
});

test("cleanup service isolates failures across memberDao and feature handlers", async () => {
	const cleanup = createCleanupService({
		memberDao: {
			deleteExpiredPending: async () => {
				throw new Error("invitation boom");
			},
		},
		handlers: [
			async () => {
				throw new Error("handler 1 boom");
			},
			async () => ({ okCount: 7 }),
		],
	});
	const origError = console.error;
	console.error = () => {};
	try {
		const counts = await cleanup.cleanup(new Date());
		assert.equal(counts.expiredInvitations, 0);
		assert.equal(counts.okCount, 7);
	} finally {
		console.error = origError;
	}
});

test("webhook delivery fencing token blocks stale workers and rejects in-flight redelivery", async () => {
	const { sqlite, db } = createTestDb();
	seedOrganization(sqlite, { id: "org" });
	sqlite.run(
		"INSERT INTO webhooks (id, org_id, url, secret, events, active) VALUES ('h1', 'org', 'https://example.com', 'sec', '[]', 1)",
	);
	const dao = createWebhookDeliveryDao(db);
	await dao.create({
		id: "d1",
		orgId: "org",
		webhookId: "h1",
		event: "ping",
		payload: "{}",
		status: "pending",
	});
	assert.equal(await dao.claimAttempt("d1", 1, "tok-1"), true);
	// Active in-flight attempt cannot be reset for redelivery.
	assert.equal(await dao.resetForRedelivery("org", "d1"), false);
	// Once failed, redelivery clears the fencing token.
	assert.equal(
		await dao.recordAttempt("d1", {
			attempts: 1,
			attemptToken: "tok-1",
			status: "failed",
			responseStatus: 500,
			lastError: "boom",
			lastAttemptAt: new Date(),
		}),
		true,
	);
	assert.equal(await dao.resetForRedelivery("org", "d1"), true);
	assert.equal(await dao.claimAttempt("d1", 1, "tok-2"), true);
	// Stale worker from before reset cannot overwrite attempt 1 with tok-1.
	assert.equal(
		await dao.recordAttempt("d1", {
			attempts: 1,
			attemptToken: "tok-1",
			status: "failed",
			responseStatus: 503,
			lastError: "stale",
			lastAttemptAt: new Date(),
		}),
		false,
	);
	assert.equal((await dao.findByIdUnscoped("d1"))?.status, "pending");
	// New worker with tok-2 succeeds.
	assert.equal(
		await dao.recordAttempt("d1", {
			attempts: 1,
			attemptToken: "tok-2",
			status: "success",
			responseStatus: 200,
			lastError: null,
			lastAttemptAt: new Date(),
		}),
		true,
	);
	assert.equal((await dao.findByIdUnscoped("d1"))?.status, "success");
	const publicDto = await dao.findByIdUnscoped("d1");
	assert.ok(publicDto);
	assert.equal("attemptToken" in publicDto, false);
	// Matching attemptToken === null only updates when token is actually null.
	assert.equal(await dao.resetForRedelivery("org", "d1"), true);
	assert.equal(
		await dao.recordAttempt("d1", {
			attempts: 0,
			attemptToken: null,
			status: "failed",
			responseStatus: null,
			lastError: "null-token-match",
			lastAttemptAt: new Date(),
		}),
		true,
	);
});

test("stale quota cleanup advances cursor past un-reconcilable holds and counts only actual updates", async () => {
	const { sqlite, db } = createTestDb();
	seedOrganization(sqlite, { id: "org" });
	const dao = createQuotaDao(db);
	const quotaService = createQuotaService({
		dao,
		plans: { getPlanForOrg: async () => "free" },
	});
	// Seed 105 drifted holds (page size is 100) plus 1 healthy hold at the end.
	await dao.ensureUsageBalance("org", "ai.tokens", "2026-12", 1000);
	for (let i = 0; i < 105; i++) {
		sqlite.run(
			"INSERT INTO quota_reservations (id, org_id, meter, period_key, estimated, meter_held, credits_held, status, idempotency_key, updated_at) VALUES (?, 'org', 'ai.tokens', '2026-12', 10, 10, 0, 'held', ?, ?)",
			`drift-${String(i).padStart(3, "0")}`,
			`ai:drift-${i}`,
			1000 + i,
		);
	}
	sqlite.run(
		"INSERT INTO quota_reservations (id, org_id, meter, period_key, estimated, meter_held, credits_held, status, idempotency_key, updated_at) VALUES ('healthy-last', 'org', 'ai.tokens', '2026-12', 10, 0, 0, 'held', 'ai:healthy-last', 2000)",
	);
	const origWarn = console.warn;
	console.warn = () => {};
	try {
		const cleanup = createQuotaCleanupHandler({
			quotaDao: dao,
			quotaService,
		});
		const result = await cleanup(new Date("2026-12-26T00:00:00.000Z"));
		assert.equal(result.reconciledReservations, 1);
	} finally {
		console.warn = origWarn;
	}
	assert.equal(
		(await dao.findReservationById("healthy-last"))?.status,
		"released",
	);
	assert.equal((await dao.findReservationById("drift-000"))?.status, "held");
});

test("sqlite migration preserves seeded oauth_access_token rows with foreign_keys ON inside a transaction", () => {
	const sqlite = new Database(":memory:");
	try {
		sqlite.exec("PRAGMA foreign_keys = ON");
		const execStatements = (relativePath: string) => {
			const content = readFileSync(
				fileURLToPath(new URL(relativePath, import.meta.url).href),
				"utf8",
			);
			for (const stmt of content.split("--> statement-breakpoint")) {
				const trimmed = stmt.trim();
				if (trimmed) sqlite.exec(trimmed);
			}
		};
		for (const path of [
			"../drizzle/20261124084721_init/migration.sql",
			"../drizzle/20261124084722_search_fts/migration.sql",
			"../drizzle/20261209080242_stripe_webhook_events/migration.sql",
			"../drizzle/20261212140011_activity_project_recent/migration.sql",
		]) {
			execStatements(path);
		}
		sqlite.run(
			"INSERT INTO user (id, name, email, role) VALUES ('u1', 'Ada', 'ada@example.com', 'user')",
		);
		sqlite.run(
			"INSERT INTO oauth_client (id, client_id, redirect_uris) VALUES ('oc1', 'cid-1', '[]')",
		);
		sqlite.run(
			"INSERT INTO oauth_refresh_token (id, token, client_id, user_id, scopes) VALUES ('rt1', 'rt-tok', 'cid-1', 'u1', '[]')",
		);
		sqlite.run(
			"INSERT INTO oauth_access_token (id, token, client_id, user_id, refresh_id, scopes) VALUES ('at1', 'at-tok', 'cid-1', 'u1', 'rt1', '[]')",
		);
		sqlite.run(
			"INSERT INTO oauth_consent (id, client_id, user_id, scopes) VALUES ('cs1', 'cid-1', 'u1', '[]')",
		);

		sqlite.exec("BEGIN");
		try {
			execStatements("../drizzle/20261226022047_busy_hitman/migration.sql");
			sqlite.exec("COMMIT");
		} catch (error) {
			sqlite.exec("ROLLBACK");
			throw error;
		}

		assert.deepEqual(sqlite.query("PRAGMA foreign_key_check").all(), []);
		assert.deepEqual(
			sqlite.query("SELECT id, refresh_id FROM oauth_access_token").all(),
			[{ id: "at1", refresh_id: "rt1" }],
		);
		assert.deepEqual(sqlite.query("SELECT id FROM oauth_refresh_token").all(), [
			{ id: "rt1" },
		]);
		assert.deepEqual(sqlite.query("SELECT id FROM oauth_consent").all(), [
			{ id: "cs1" },
		]);
		sqlite.run("DELETE FROM user WHERE id = 'u1'");
		assert.equal(
			(
				sqlite.query("SELECT count(*) AS n FROM oauth_access_token").get() as {
					n: number;
				}
			).n,
			0,
		);
		assert.equal(
			(
				sqlite.query("SELECT count(*) AS n FROM oauth_refresh_token").get() as {
					n: number;
				}
			).n,
			0,
		);
		assert.equal(
			(
				sqlite.query("SELECT count(*) AS n FROM oauth_consent").get() as {
					n: number;
				}
			).n,
			0,
		);
	} finally {
		sqlite.close();
	}
});

test("deleting a user cascades through oauth tokens and consents with foreign_keys ON", async () => {
	const { sqlite, db } = createTestDb();
	seedUser(sqlite, { id: "u-oauth" });
	sqlite.run(
		"INSERT INTO oauth_client (id, client_id, redirect_uris) VALUES ('oc1', 'cid-1', '[]')",
	);
	sqlite.run(
		"INSERT INTO oauth_refresh_token (id, token, client_id, user_id, scopes) VALUES ('rt1', 'rt-tok', 'cid-1', 'u-oauth', '[]')",
	);
	sqlite.run(
		"INSERT INTO oauth_access_token (id, token, client_id, user_id, refresh_id, scopes) VALUES ('at1', 'at-tok', 'cid-1', 'u-oauth', 'rt1', '[]')",
	);
	sqlite.run(
		"INSERT INTO oauth_consent (id, client_id, user_id, scopes) VALUES ('cs1', 'cid-1', 'u-oauth', '[]')",
	);
	await db.run(sql`DELETE FROM "user" WHERE id = 'u-oauth'`);
	for (const table of [
		"oauth_refresh_token",
		"oauth_access_token",
		"oauth_consent",
	]) {
		const row = sqlite.query(`SELECT count(*) AS n FROM ${table}`).get() as {
			n: number;
		};
		assert.equal(row.n, 0, `${table} must cascade on user delete`);
	}
});
