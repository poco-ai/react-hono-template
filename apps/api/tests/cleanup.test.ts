import assert from "node:assert/strict";
import { test } from "node:test";
import type { MemberDao } from "../src/core/dao/member.dao";
import { createCleanupScheduledJob } from "../src/core/jobs/cleanup-job";
import type { BackgroundFn } from "../src/core/lib/background";
import type { StorageAdapter } from "../src/core/lib/ports/platform";
import { createCleanupService } from "../src/core/services/cleanup.service";
import { createAiConversationCleanupHandler } from "../src/features/ai/services/ai-conversation.service";
import { createAttachmentDao } from "../src/features/attachments/dao/attachment.dao";
import {
	createMediaAssetDao,
	type MediaAssetDao,
} from "../src/features/attachments/dao/media-asset.dao";
import {
	createPendingUploadDao,
	type PendingUploadDao,
} from "../src/features/attachments/dao/pending-upload.dao";
import { createStorageCleanupHandler } from "../src/features/attachments/services/attachment.service";
import {
	createNotificationCleanupHandler,
	NOTIFICATION_CLEANUP_LIMIT,
	READ_NOTIFICATION_TTL_MS,
	UNREAD_NOTIFICATION_TTL_MS,
} from "../src/features/notifications/services/notification.service";
import { createRecurrenceScheduledJob } from "../src/features/recurrences/module";
import type { WebhookDeliveryDao } from "../src/features/webhooks/dao/webhook-delivery.dao";
import {
	ABANDONED_DELIVERY_AGE_MS,
	ABANDONED_DELIVERY_ERROR,
	createWebhookCleanupHandler,
} from "../src/features/webhooks/services/webhook-delivery.service";
import { handleScheduled } from "../src/scheduled";
import {
	seedIssue,
	seedOrganization,
	seedProject,
	seedStatus,
	seedUser,
} from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

type InvitationRow = {
	id: string;
	status: string;
	expiresAt: Date | null;
};

type DeliveryRow = {
	id: string;
	status: string;
	attempts: number;
	createdAt: Date;
	lastError: string | null;
	lastAttemptAt: Date | null;
};

test("cleanup deletes expired pending invitations and fails never-attempted stale deliveries", async () => {
	const now = new Date("2026-10-20T12:00:00.000Z");
	const invitations: InvitationRow[] = [
		{
			id: "expired",
			status: "pending",
			expiresAt: new Date(now.getTime() - 1_000),
		},
		{ id: "no-expiry", status: "pending", expiresAt: null },
		{
			id: "future",
			status: "pending",
			expiresAt: new Date(now.getTime() + 60_000),
		},
		{
			id: "accepted",
			status: "accepted",
			expiresAt: new Date(now.getTime() - 60_000),
		},
	];
	const deliveries: DeliveryRow[] = [
		{
			id: "stale",
			status: "pending",
			attempts: 0,
			createdAt: new Date(now.getTime() - ABANDONED_DELIVERY_AGE_MS - 1),
			lastError: null,
			lastAttemptAt: null,
		},
		{
			id: "retrying",
			status: "pending",
			attempts: 1,
			createdAt: new Date(now.getTime() - ABANDONED_DELIVERY_AGE_MS - 1),
			lastError: null,
			lastAttemptAt: null,
		},
		{
			id: "fresh",
			status: "pending",
			attempts: 0,
			createdAt: new Date(now.getTime() - 60_000),
			lastError: null,
			lastAttemptAt: null,
		},
		{
			id: "borderline",
			status: "pending",
			attempts: 0,
			createdAt: new Date(now.getTime() - ABANDONED_DELIVERY_AGE_MS + 1),
			lastError: null,
			lastAttemptAt: null,
		},
	];

	const memberDao = {
		deleteExpiredPending: async (asOf: Date) => {
			const doomed = invitations.filter(
				(row) =>
					row.status === "pending" &&
					row.expiresAt !== null &&
					row.expiresAt.getTime() < asOf.getTime(),
			);
			for (const row of doomed) {
				const index = invitations.findIndex((item) => item.id === row.id);
				invitations.splice(index, 1);
			}
			return doomed.length;
		},
	} as unknown as MemberDao;

	const deliveryDao = {
		failAbandoned: async (
			olderThan: Date,
			attemptedAt: Date,
			lastError: string,
		) => {
			let count = 0;
			for (const row of deliveries) {
				if (
					row.status !== "pending" ||
					row.attempts !== 0 ||
					row.createdAt.getTime() >= olderThan.getTime()
				) {
					continue;
				}
				row.status = "failed";
				row.lastError = lastError;
				row.lastAttemptAt = attemptedAt;
				count += 1;
			}
			return count;
		},
	} as unknown as WebhookDeliveryDao;

	const counts = await createCleanupService({
		memberDao,
		handlers: [createWebhookCleanupHandler(deliveryDao)],
	}).cleanup(now);

	assert.equal(counts.expiredInvitations, 1);
	assert.equal(counts.failedDeliveries, 1);
	assert.deepEqual(
		invitations.map((row) => row.id),
		["no-expiry", "future", "accepted"],
	);
	const stale = deliveries.find((row) => row.id === "stale");
	assert.equal(stale?.status, "failed");
	assert.equal(stale?.attempts, 0);
	assert.equal(stale?.lastError, ABANDONED_DELIVERY_ERROR);
	assert.equal(stale?.lastError, "delivery timed out");
	assert.equal(stale?.lastAttemptAt?.getTime(), now.getTime());
	assert.equal(
		deliveries.find((row) => row.id === "retrying")?.status,
		"pending",
	);
	assert.equal(deliveries.find((row) => row.id === "retrying")?.attempts, 1);
	assert.equal(deliveries.find((row) => row.id === "fresh")?.status, "pending");
	assert.equal(deliveries.find((row) => row.id === "fresh")?.lastError, null);
	assert.equal(
		deliveries.find((row) => row.id === "borderline")?.status,
		"pending",
	);
});

const recurrencesStub = {
	processDue: async () => ({ created: 0, skipped: 0, failed: 0 }),
};

test("scheduled handler logs cleanup counts and swallows failures", async () => {
	const logs: string[] = [];
	const errors: string[] = [];
	const originalInfo = console.info;
	const originalError = console.error;
	console.info = (...args: unknown[]) => {
		logs.push(args.join(" "));
	};
	console.error = (...args: unknown[]) => {
		errors.push(args.join(" "));
	};
	try {
		await handleScheduled([
			createCleanupScheduledJob({
				cleanup: async () => ({
					expiredInvitations: 2,
					failedDeliveries: 1,
					deletedConversations: 3,
					deletedNotifications: 6,
					expiredPendingUploads: 4,
					supersededMedia: 5,
				}),
			}),
			createRecurrenceScheduledJob(recurrencesStub),
		]);
		const parsedLogs = logs.map(
			(line) => JSON.parse(line) as { component?: string; msg?: string },
		);
		assert.ok(
			parsedLogs.some(
				(entry) =>
					entry.component === "cron" &&
					entry.msg ===
						"cleanup expiredInvitations=2 failedDeliveries=1 deletedConversations=3 deletedNotifications=6 expiredPendingUploads=4 supersededMedia=5",
			),
		);
		await handleScheduled([
			createCleanupScheduledJob({
				cleanup: async () => {
					throw new Error("db down");
				},
			}),
			createRecurrenceScheduledJob(recurrencesStub),
		]);
		const parsedErrors = errors.map(
			(line) =>
				JSON.parse(line) as { msg?: string; err?: { message?: string } },
		);
		const failure = parsedErrors.find(
			(entry) => entry.msg === "[cron] cleanup failed:",
		);
		assert.ok(failure);
		assert.equal(failure.err?.message, "db down");
	} finally {
		console.info = originalInfo;
		console.error = originalError;
	}
});

test("scheduled handler forwards the background runner to recurrences", async () => {
	const background: BackgroundFn = () => {};
	let received: BackgroundFn | undefined;
	await handleScheduled(
		[
			createCleanupScheduledJob({
				cleanup: async () => ({
					expiredInvitations: 0,
					failedDeliveries: 0,
					deletedConversations: 0,
					deletedNotifications: 0,
					expiredPendingUploads: 0,
					supersededMedia: 0,
				}),
			}),
			createRecurrenceScheduledJob({
				processDue: async (_at?: Date, runner?: BackgroundFn) => {
					received = runner;
					return { created: 0, skipped: 0, failed: 0 };
				},
			}),
		],
		background,
	);
	assert.equal(received, background);
});

test("cleanup applies 30/90-day notification retention in bounded batches", async () => {
	const now = new Date("2026-10-20T12:00:00.000Z");
	const day = 24 * 60 * 60 * 1000;
	let received:
		| { readBefore: Date; unreadBefore: Date; limit: number }
		| undefined;
	const counts = await createCleanupService({
		memberDao: {
			deleteExpiredPending: async () => 0,
		} as unknown as MemberDao,
		handlers: [
			createWebhookCleanupHandler({
				failAbandoned: async () => 0,
			} as unknown as WebhookDeliveryDao),
			createNotificationCleanupHandler({
				deleteOlderThan: async (args) => {
					received = args;
					return 7;
				},
			}),
		],
	}).cleanup(now);

	assert.equal(READ_NOTIFICATION_TTL_MS, 30 * day);
	assert.equal(UNREAD_NOTIFICATION_TTL_MS, 90 * day);
	assert.equal(NOTIFICATION_CLEANUP_LIMIT, 500);
	assert.equal(counts.deletedNotifications, 7);
	assert.equal(received?.readBefore.getTime(), now.getTime() - 30 * day);
	assert.equal(received?.unreadBefore.getTime(), now.getTime() - 90 * day);
	assert.equal(received?.limit, NOTIFICATION_CLEANUP_LIMIT);
});

test("cleanup removes expired pending objects but keeps registered ones", async () => {
	const now = new Date("2026-10-20T12:00:00.000Z");
	const rows = [
		{
			key: "old-key",
			expiresAt: new Date(now.getTime() - 1_000),
		},
		{
			key: "registered-key",
			expiresAt: new Date(now.getTime() - 1_000),
		},
		{
			key: "fresh-key",
			expiresAt: new Date(now.getTime() + 60_000),
		},
	];
	const removed: string[] = [];
	const counts = await createCleanupService({
		memberDao: {
			deleteExpiredPending: async () => 0,
		} as unknown as MemberDao,
		handlers: [
			createWebhookCleanupHandler({
				failAbandoned: async () => 0,
			} as unknown as WebhookDeliveryDao),
			createStorageCleanupHandler({
				pendingUploadDao: {
					findExpired: async (asOf: Date) =>
						rows.filter((row) => row.expiresAt.getTime() < asOf.getTime()),
					claimExpired: async () => true,
					deleteByKeyIfExpired: async (key: string, asOf: Date) => {
						const index = rows.findIndex(
							(row) =>
								row.key === key && row.expiresAt.getTime() < asOf.getTime(),
						);
						if (index < 0) return false;
						rows.splice(index, 1);
						return true;
					},
				} as unknown as Pick<
					PendingUploadDao,
					"findExpired" | "claimExpired" | "deleteByKeyIfExpired"
				>,
				attachmentDao: {
					existsByKey: async (key: string) => key === "registered-key",
				},
				mediaAssetDao: {
					findSupersededBefore: async () => [],
					deleteById: async () => true,
					existsByKey: async () => false,
				},
				storage: {
					remove: async (key: string) => {
						removed.push(key);
					},
				} as StorageAdapter,
			}),
		],
	}).cleanup(now);

	assert.equal(counts.expiredPendingUploads, 2);
	assert.equal(counts.supersededMedia, 0);
	assert.deepEqual(removed, ["old-key"]);
	assert.deepEqual(
		rows.map((row) => row.key),
		["fresh-key"],
	);
});

test("superseded avatars and logos are deleted after the one-day grace period", async () => {
	const now = new Date("2026-06-01T00:00:00.000Z");
	const day = 24 * 60 * 60 * 1000;
	const assets = [
		{
			id: "old",
			key: "old-logo",
			supersededAt: new Date(now.getTime() - day - 1000),
		},
		{
			id: "fresh",
			key: "fresh-logo",
			supersededAt: new Date(now.getTime() - 60 * 60 * 1000),
		},
	];
	const removed: string[] = [];
	const counts = await createCleanupService({
		memberDao: {
			deleteExpiredPending: async () => 0,
		} as unknown as MemberDao,
		handlers: [
			createStorageCleanupHandler({
				pendingUploadDao: {
					findExpired: async () => [],
					claimExpired: async () => false,
					deleteByKeyIfExpired: async () => false,
				} as unknown as Pick<
					PendingUploadDao,
					"findExpired" | "claimExpired" | "deleteByKeyIfExpired"
				>,
				mediaAssetDao: {
					findSupersededBefore: async (before: Date) =>
						assets.filter(
							(asset) => asset.supersededAt.getTime() < before.getTime(),
						),
					deleteById: async (id: string) => {
						const index = assets.findIndex((asset) => asset.id === id);
						if (index >= 0) assets.splice(index, 1);
					},
					existsByKey: async () => false,
				} as unknown as Pick<
					MediaAssetDao,
					"findSupersededBefore" | "deleteById" | "existsByKey"
				>,
				storage: {
					remove: async (key: string) => {
						removed.push(key);
					},
				} as StorageAdapter,
			}),
		],
	}).cleanup(now);

	assert.equal(counts.supersededMedia, 1);
	assert.deepEqual(removed, ["old-logo"]);
	assert.deepEqual(
		assets.map((asset) => asset.id),
		["fresh"],
	);
});

test("an interrupted cleanup keeps its reservation until storage and quota both finish", async () => {
	const { sqlite, db } = createTestDb();
	seedOrganization(sqlite, { id: "org" });
	seedUser(sqlite, { id: "user" });
	seedProject(sqlite, { id: "p1", orgId: "org" });
	seedStatus(sqlite, { id: "s1", orgId: "org" });
	seedIssue(sqlite, {
		id: "issue",
		orgId: "org",
		projectId: "p1",
		statusId: "s1",
	});
	const pendingUploadDao = createPendingUploadDao(db);
	const mediaAssetDao = createMediaAssetDao(db);
	const attachmentDao = createAttachmentDao(db);
	const key = "expired-attachment";
	await pendingUploadDao.create({
		id: "pending",
		key,
		kind: "issue_attachment",
		orgId: "org",
		userId: "user",
		targetId: "issue",
		declaredSize: 7,
		contentType: "text/plain",
		expiresAt: new Date(1),
	});
	let removals = 0;
	let releases = 0;
	const cleanup = createStorageCleanupHandler({
		pendingUploadDao,
		mediaAssetDao,
		attachmentDao,
		storage: {
			remove: async () => {
				if (++removals === 1) throw new Error("temporary storage outage");
			},
		},
		quota: {
			release: async () => {
				if (++releases === 1) throw new Error("temporary database outage");
			},
		},
	});
	const now = new Date();
	await cleanup(now);
	assert.ok(await pendingUploadDao.findByKey(key));
	const data = {
		id: "asset",
		orgId: "org",
		issueId: "issue",
		uploaderId: "user",
		key,
		filename: "test",
		contentType: "text/plain",
		size: 7,
	};
	await assert.rejects(attachmentDao.create(data, undefined, key), {
		code: "UPLOAD_NOT_PENDING",
	});
	assert.equal(await attachmentDao.existsByKey(key), false);
	await cleanup(now);
	assert.ok(await pendingUploadDao.findByKey(key));
	await cleanup(now);
	assert.equal(await pendingUploadDao.findByKey(key), null);
	assert.equal(releases, 2);
	const freshKey = "fresh-attachment";
	await pendingUploadDao.create({
		id: "new",
		key: freshKey,
		kind: "issue_attachment",
		orgId: "org",
		userId: "user",
		targetId: "issue",
		declaredSize: 7,
		contentType: "text/plain",
		expiresAt: new Date(Date.now() + 60_000),
	});
	const saved = await attachmentDao.create(
		{ ...data, key: freshKey },
		undefined,
		freshKey,
	);
	assert.equal(saved.key, freshKey);
	assert.equal(await pendingUploadDao.findByKey(freshKey), null);
});

test("cleanup deletes expired AI conversations via cleanup handler", async () => {
	const now = new Date("2026-10-20T12:00:00.000Z");
	const counts = await createCleanupService({
		memberDao: {
			deleteExpiredPending: async () => 0,
		} as unknown as MemberDao,
		handlers: [
			createAiConversationCleanupHandler({
				deleteExpired: async (asOf) => (asOf === now ? 4 : 0),
			}),
		],
	}).cleanup(now);
	assert.equal(counts.deletedConversations, 4);
});
