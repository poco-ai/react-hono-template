import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ApiErrorCode } from "@workspace/shared";
import { Hono } from "hono";
import { createAuditDao } from "../src/core/dao/audit.dao";
import type { SessionData } from "../src/core/lib/auth";
import { createMemoryCache } from "../src/core/lib/local/cache";
import type { SessionEnv } from "../src/core/middleware/auth";
import { createAuditService } from "../src/core/services/audit.service";
import { createOpsSettingsRoutes } from "../src/features/ops-settings/routes";
import { createOpsSettingsService } from "../src/features/ops-settings/service";
import { seedUser } from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

const key = () =>
	btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const channel = "feishu" as const;
const credential = {
	url: "https://open.feishu.cn/open-apis/bot/v2/hook/testing-only",
	secret: "private-signing-value",
};
const publish = {
	action: "publish",
	label: "On call",
	channel,
	credential,
	version: 0,
} as const;
const rejects = (code: ApiErrorCode) => (error: unknown) =>
	error instanceof ApiError && error.code === code;
function setup() {
	const { db, sqlite } = createTestDb();
	seedUser(sqlite, { id: "operator", role: "admin" });
	const audit = createAuditService(createAuditDao(db));
	const cache = createMemoryCache();
	const primary = key();
	let sent = 0;
	const create = (
		main = primary,
		previous?: string,
		deliveryEnabled = false,
		disabled = false,
	) =>
		createOpsSettingsService({
			db,
			audit,
			cache,
			deliveryEnabled,
			env: {
				OPS_SETTINGS_KEY: main,
				OPS_SETTINGS_PREVIOUS_KEY: previous,
				OPS_SETTINGS_DISABLED: String(disabled),
			},
			send: async () => {
				sent++;
				return { status: "accepted" };
			},
		});
	return { sqlite, create, primary, sent: () => sent };
}

test("private settings never expose stored credentials and enforce version checks", async () => {
	const { sqlite, create } = setup();
	const store = create();
	assert.equal(await store.resolveChannel(channel), undefined);
	await store.update("operator", publish);
	assert.deepEqual(await store.resolveChannel(channel), credential);
	await assert.rejects(
		store.update("operator", publish),
		rejects(ApiErrorCode.CONFLICT),
	);
	const result = await store.list();
	assert.equal(result.channels[0].status, "ready");
	const serialized = JSON.stringify([
		result,
		sqlite.query("SELECT * FROM ops_channel_versions").all(),
		sqlite.query("SELECT * FROM audit_events").all(),
	]);
	for (const value of Object.values(credential))
		assert.ok(!serialized.includes(value));
	assert.ok(!JSON.stringify(result).includes("ciphertext"));
});

test("rollback re-encrypts under the new deployment key, revocation destroys history", async () => {
	const { sqlite, create, primary } = setup();
	const next = key();
	await create().update("operator", publish);
	assert.equal(await create(next).resolveChannel(channel), null);
	const rotated = create(next, primary);
	assert.deepEqual(await rotated.resolveChannel(channel), credential);
	await rotated.update("operator", {
		...publish,
		version: 1,
		credential: { ...credential, secret: "second" },
	});
	assert.equal(
		(await create(next).list()).channels[0].history[1].canRestore,
		false,
	);
	await rotated.update("operator", {
		channel,
		version: 2,
		action: "restore",
		restoreVersion: 1,
	});
	assert.deepEqual(await create(next).resolveChannel(channel), credential);
	await rotated.update("operator", { channel, version: 3, action: "revoke" });
	assert.equal(await rotated.resolveChannel(channel), null);
	assert.equal(sqlite.query("SELECT id FROM audit_events").all().length, 4);
	assert.equal(
		sqlite
			.query("SELECT 1 FROM ops_channel_versions WHERE ciphertext IS NOT NULL")
			.all().length,
		0,
	);
	await assert.rejects(
		rotated.update("operator", {
			channel,
			version: 4,
			action: "restore",
			restoreVersion: 2,
		}),
		rejects(ApiErrorCode.VALIDATION),
	);
});

test("invalid keys, disabled vault and altered rows fail closed independently", async () => {
	const { sqlite, create, primary } = setup();
	await assert.rejects(
		create("invalid").update("operator", publish),
		rejects(ApiErrorCode.SERVICE_UNAVAILABLE),
	);
	await create().update("operator", publish);
	assert.equal(
		await create(primary, undefined, true, true).resolveChannel(channel),
		null,
	);
	sqlite.run("UPDATE ops_channel_versions SET label='changed'");
	assert.equal(await create().resolveChannel(channel), null);
	assert.equal((await create().list()).channels[0].status, "unavailable");
	assert.equal(await create().resolveChannel("discord"), undefined);
});

test("connection checks reject arbitrary destinations, require opt-in and throttle tests", async () => {
	const { create, primary, sent } = setup();
	const input = { channel, credential, send: true };
	const enabled = create(primary, undefined, true);
	assert.equal((await create().check("operator", input)).status, "disabled");
	assert.equal(
		(await enabled.check("operator", { ...input, send: false })).status,
		"valid",
	);
	const unsafe = {
		url: "https://open.feishu.cn.evil.example/open-apis/bot/v2/hook/testing-only",
	};
	assert.equal(
		(await enabled.check("operator", { ...input, credential: unsafe })).status,
		"invalid",
	);
	await assert.rejects(
		enabled.update("operator", { ...publish, credential: unsafe }),
		rejects(ApiErrorCode.VALIDATION),
	);
	assert.equal(sent(), 0);
	assert.equal((await enabled.check("operator", input)).status, "accepted");
	await assert.rejects(
		enabled.check("operator", input),
		rejects(ApiErrorCode.RATE_LIMITED),
	);
	assert.equal(sent(), 1);
});

test("non-admin sessions cannot list, publish or test credentials", async () => {
	const { create } = setup();
	const app = new Hono<SessionEnv>()
		.use("*", async (c, next) => {
			c.set("session", {
				user: { id: "visitor", role: "user" },
			} as unknown as SessionData);
			await next();
		})
		.route("/", createOpsSettingsRoutes(create()));
	app.onError((error, c) =>
		c.text("denied", rejects(ApiErrorCode.FORBIDDEN)(error) ? 403 : 500),
	);
	for (const method of ["GET", "PUT", "POST"]) {
		const path = `/api/admin/ops/settings${method === "POST" ? "/check" : ""}`;
		assert.equal((await app.request(path, { method })).status, 403);
	}
});
