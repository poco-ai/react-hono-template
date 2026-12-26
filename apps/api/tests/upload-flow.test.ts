import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ApiErrorCode } from "@workspace/shared";
import type { StorageAdapter } from "../src/core/lib/ports/platform";
import {
	assertStoredContentType,
	assertUploadedObject,
	DEFAULT_PENDING_UPLOAD_TTL_MS,
	loadPendingUpload,
	type PendingUploadRecord,
	type PendingUploadStore,
	reserveUpload,
} from "../src/core/lib/storage/upload-flow";

const createMemoryStore = () => {
	const rows = new Map<string, PendingUploadRecord>();
	const store: PendingUploadStore = {
		create: async (data) => {
			rows.set(data.key, { ...data, createdAt: new Date() });
		},
		findByKey: async (key) => rows.get(key) ?? null,
		deleteByKey: async (key) => {
			rows.delete(key);
		},
	};
	return { rows, store };
};

const createMockStorage = (
	overrides: Partial<StorageAdapter> = {},
): StorageAdapter => ({
	presignPut: async (key) => `https://storage.example/${key}`,
	presignGet: async (key) => `https://storage.example/${key}`,
	stat: async () => null,
	get: async () => null,
	put: async () => {},
	remove: async () => {},
	publicUrl: () => null,
	...overrides,
});

const isApiError = (code: ApiErrorCode) => (error: unknown) =>
	error instanceof ApiError && error.code === code;

test("reserveUpload stores pending record with default TTL and rolls back on presign error", async () => {
	const { rows, store } = createMemoryStore();
	const before = Date.now();
	const reserved = await reserveUpload({
		pendingUploadDao: store,
		storage: createMockStorage(),
		logLabel: "test",
		kind: "custom_upload",
		orgId: "org-1",
		userId: "user-1",
		key: "orgs/org-1/file.txt",
		targetId: "target-1",
		declaredSize: 128,
		contentType: "text/plain",
		expiresIn: 600,
	});
	assert.deepEqual(reserved, {
		key: "orgs/org-1/file.txt",
		uploadUrl: "https://storage.example/orgs/org-1/file.txt",
		expiresIn: 600,
	});
	const row = rows.get("orgs/org-1/file.txt");
	assert.ok(row);
	assert.ok(row.expiresAt.getTime() >= before + DEFAULT_PENDING_UPLOAD_TTL_MS);

	const failingStorage = createMockStorage({
		presignPut: async () => {
			throw new Error("presign boom");
		},
	});
	await assert.rejects(
		() =>
			reserveUpload({
				pendingUploadDao: store,
				storage: failingStorage,
				logLabel: "test",
				kind: "custom_upload",
				orgId: "org-1",
				userId: "user-1",
				key: "orgs/org-1/fail.txt",
				targetId: null,
				declaredSize: 64,
				contentType: "text/plain",
				expiresIn: 600,
				ttlMs: 30_000,
			}),
		/presign boom/,
	);
	assert.equal(rows.has("orgs/org-1/fail.txt"), false);
});

test("loadPendingUpload validates existence, expiry, org, user, kind, and targetId", async () => {
	const { rows, store } = createMemoryStore();
	const base = {
		id: "p1",
		key: "k1",
		kind: "avatar",
		orgId: "org-1",
		userId: "user-1",
		targetId: "target-1",
		declaredSize: 10,
		contentType: "image/png",
		expiresAt: new Date(Date.now() + 60_000),
		createdAt: new Date(),
	};
	rows.set("k1", base);

	const loaded = await loadPendingUpload({
		pendingUploadDao: store,
		key: "k1",
		orgId: "org-1",
		userId: "user-1",
		kind: "avatar",
		targetId: "target-1",
	});
	assert.equal(loaded.id, "p1");

	const cases: Array<Parameters<typeof loadPendingUpload>[0]> = [
		{
			pendingUploadDao: store,
			key: "missing",
			orgId: "org-1",
			userId: "user-1",
			kind: "avatar",
		},
		{
			pendingUploadDao: store,
			key: "k1",
			orgId: "org-2",
			userId: "user-1",
			kind: "avatar",
		},
		{
			pendingUploadDao: store,
			key: "k1",
			orgId: "org-1",
			userId: "user-2",
			kind: "avatar",
		},
		{
			pendingUploadDao: store,
			key: "k1",
			orgId: "org-1",
			userId: "user-1",
			kind: "org_logo",
		},
		{
			pendingUploadDao: store,
			key: "k1",
			orgId: "org-1",
			userId: "user-1",
			kind: "avatar",
			targetId: "target-2",
		},
	];
	for (const input of cases) {
		await assert.rejects(
			() => loadPendingUpload(input),
			isApiError(ApiErrorCode.UPLOAD_NOT_PENDING),
		);
	}

	rows.set("k1", { ...base, expiresAt: new Date(Date.now() - 1) });
	await assert.rejects(
		() =>
			loadPendingUpload({
				pendingUploadDao: store,
				key: "k1",
				orgId: "org-1",
				userId: "user-1",
				kind: "avatar",
			}),
		isApiError(ApiErrorCode.UPLOAD_NOT_PENDING),
	);
});

test("assertUploadedObject checks presence and size against maxSize and declaredSize", async () => {
	await assert.rejects(
		() =>
			assertUploadedObject({
				storage: createMockStorage({ stat: async () => null }),
				key: "k",
				declaredSize: 100,
				maxSize: 200,
				missingCode: ApiErrorCode.STORAGE_ERROR,
				missingMessage: "missing",
				tooLargeMessage: (size) => `too large: ${size}`,
			}),
		isApiError(ApiErrorCode.STORAGE_ERROR),
	);

	await assert.rejects(
		() =>
			assertUploadedObject({
				storage: createMockStorage({
					stat: async () => ({ size: 150, contentType: "text/plain" }),
				}),
				key: "k",
				declaredSize: 100,
				maxSize: 200,
				missingCode: ApiErrorCode.STORAGE_ERROR,
				missingMessage: "missing",
				tooLargeMessage: (size) => `too large: ${size}`,
			}),
		(error) =>
			isApiError(ApiErrorCode.FILE_TOO_LARGE)(error) &&
			(error as ApiError).message === "too large: 150",
	);

	await assert.rejects(
		() =>
			assertUploadedObject({
				storage: createMockStorage({
					stat: async () => ({ size: 250, contentType: "text/plain" }),
				}),
				key: "k",
				declaredSize: 300,
				maxSize: 200,
				missingCode: ApiErrorCode.STORAGE_ERROR,
				missingMessage: "missing",
				tooLargeMessage: (size) => `too large: ${size}`,
			}),
		isApiError(ApiErrorCode.FILE_TOO_LARGE),
	);

	const stat = await assertUploadedObject({
		storage: createMockStorage({
			stat: async () => ({ size: 100, contentType: "text/plain" }),
		}),
		key: "k",
		declaredSize: 100,
		maxSize: 200,
		missingCode: ApiErrorCode.STORAGE_ERROR,
		missingMessage: "missing",
		tooLargeMessage: (size) => `too large: ${size}`,
	});
	assert.deepEqual(stat, { size: 100, contentType: "text/plain" });
});

test("assertStoredContentType allows matching prefix and rejects null or mismatches", () => {
	assertStoredContentType({
		stat: { size: 10, contentType: "text/plain; charset=utf-8" },
		declaredContentType: "text/plain",
		code: ApiErrorCode.VALIDATION,
		message: "mismatch",
	});
	assert.throws(
		() =>
			assertStoredContentType({
				stat: { size: 10, contentType: null },
				declaredContentType: "image/png",
				code: ApiErrorCode.VALIDATION,
				message: "mismatch",
			}),
		isApiError(ApiErrorCode.VALIDATION),
	);
	assert.throws(
		() =>
			assertStoredContentType({
				stat: { size: 10, contentType: "application/octet-stream" },
				declaredContentType: "image/png",
				code: ApiErrorCode.UNSUPPORTED_MEDIA_TYPE,
				message: "mismatch",
			}),
		isApiError(ApiErrorCode.UNSUPPORTED_MEDIA_TYPE),
	);
});
