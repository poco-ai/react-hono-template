import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@workspace/shared";
import { Hono } from "hono";
import { createAuditDao } from "../src/core/dao/audit.dao";
import { isValidChannel, sendOpsMessage } from "../src/core/lib/ops-channels";
import type { OpsChannelResolver } from "../src/core/lib/ports/ops";
import type { SessionEnv } from "../src/core/middleware/auth";
import { createAuditService } from "../src/core/services/audit.service";
import {
	createAlertConfig,
	digestPeriod,
} from "../src/features/ops-alerts/config";
import {
	createOpsAlertIngress,
	createOpsAlertsRoutes,
} from "../src/features/ops-alerts/routes";
import { createOpsAlertsService } from "../src/features/ops-alerts/service";
import { seedOrganization, seedUser } from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

const token = "test-only".repeat(6);
const feishu = "https://open.feishu.cn/open-apis/bot/v2/hook/invalid-fixture";
const wecom =
	"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=invalid-fixture";
const data = {
	version: 2,
	config: { id: "growth" },
	event: "firing",
	incidents: [
		{
			fingerprint: "test-id",
			grouping_key: "fixture",
			message: "untrusted string",
		},
	],
};
const enabled = {
	OPS_ALERTS_ENABLED: "true",
	OPS_ALERTS_POSTHOG_TOKEN: token,
	OPS_ALERTS_POSTHOG_IDS: "growth",
	OPS_ALERTS_FEISHU_URL: feishu,
	OPS_ALERTS_WECOM_URL: wecom,
};
const fixture = (
	send: typeof sendOpsMessage = async () => ({ status: "accepted", code: 200 }),
	settings?: OpsChannelResolver,
) => {
	const { db, sqlite } = createTestDb();
	seedUser(sqlite, { id: "admin", role: "admin" });
	seedUser(sqlite, { id: "other", role: "admin" });
	const audit = createAuditService(createAuditDao(db));
	const ops = createOpsAlertsService({
		db,
		audit,
		config: createAlertConfig(enabled, settings),
		appWebUrl: "https://example.invalid",
		send,
	});
	const tasks: Promise<void>[] = [];
	const background = (task: () => Promise<void>) => {
		tasks.push(task());
	};
	const flush = () => Promise.all(tasks.splice(0));
	const read = () => ops.overview("admin", "all", 1);
	return { ops, sqlite, audit, background, flush, read };
};

test("ops alerts reject unexpected destinations, check the provider response and never return endpoint credentials", async () => {
	for (const url of [
		`${feishu}?q=extra`,
		feishu.replace("cn/", "cn:443/"),
		feishu.replace("cn/", "cn.example.com/"),
		"http://localhost/hook/abc",
	])
		assert.equal(isValidChannel("feishu", { url }), false);
	const attempts: RequestInit[] = [];
	const mock =
		(json: object, status = 200): typeof fetch =>
		async (_, init) => {
			if (init) attempts.push(init);
			return Response.json(json, { status, headers: { "Retry-After": "45" } });
		};
	assert.equal(
		(
			await sendOpsMessage(
				"feishu",
				{ url: feishu, secret: "test" },
				"check",
				mock({ code: 0 }),
			)
		).status,
		"accepted",
	);
	assert.ok(JSON.parse(String(attempts[0].body)).sign);
	assert.equal(attempts[0].redirect, "error");
	assert.equal(
		(
			await sendOpsMessage(
				"wecom",
				{ url: wecom },
				"check",
				mock({ errcode: 400 }),
			)
		).status,
		"failed",
	);
	assert.equal(
		(
			await sendOpsMessage(
				"telegram",
				{ token: "123456:invalid-fixture-token-value", chatId: "-12345" },
				"check",
				mock({ ok: true }),
			)
		).status,
		"accepted",
	);
	assert.equal(
		(
			await sendOpsMessage(
				"discord",
				{
					url: "https://discord.com/api/webhooks/12345678912345678/invalid-fixture-target",
				},
				"check",
				mock({ id: "456" }),
			)
		).status,
		"accepted",
	);
	assert.deepEqual(
		JSON.parse(String(attempts.at(-1)?.body)).allowed_mentions.parse,
		[],
	);
	assert.deepEqual(
		await sendOpsMessage("feishu", { url: feishu }, "check", mock({}, 429)),
		{ status: "retry", code: 429, retryAfter: 45 },
	);
	assert.deepEqual(
		await sendOpsMessage("feishu", { url: feishu }, "check", async () => {
			throw new Error(feishu);
		}),
		{ status: "unknown" },
	);
});

test("outbound requires deployment opt-in and a revoked dynamic channel cannot fall back to env", async () => {
	assert.equal(
		await createAlertConfig({ OPS_ALERTS_FEISHU_URL: feishu }).resolve(
			"feishu",
		),
		null,
	);
	assert.equal(
		await createAlertConfig(enabled, {
			resolveChannel: async () => null,
		}).resolve("feishu"),
		null,
	);
	assert.equal(
		(
			await createAlertConfig(enabled, {
				resolveChannel: async () => undefined,
			}).resolve("feishu")
		)?.url,
		feishu,
	);
	assert.equal(
		await createAlertConfig(enabled, {
			resolveChannel: async () => {
				throw new Error();
			},
		}).resolve("feishu"),
		null,
	);
});

test("only a trusted relay and the configured PostHog v2 source are accepted", async () => {
	const { ops, read } = fixture();
	const app = new Hono<SessionEnv>()
		.onError((error, c) =>
			c.body(null, error instanceof ApiError ? (error.status as 400) : 500),
		)
		.route("/", createOpsAlertIngress(ops))
		.route("/", createOpsAlertsRoutes(ops));
	const post = (body: object, auth = token) =>
		app.request("/api/ops/alerts/posthog", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${auth}`,
			},
			body: JSON.stringify(body),
		});
	assert.equal((await post(data, "invalid")).status, 401);
	assert.equal((await post({ ...data, version: 1 })).status, 400);
	assert.equal((await post({ ...data, config: { id: "other" } })).status, 400);
	assert.equal((await post({ ...data, raw: "x".repeat(70_000) })).status, 413);
	assert.equal((await post(data)).status, 202);
	const view = await read();
	assert.equal(view.items.length, 1);
	assert.doesNotMatch(
		JSON.stringify(view),
		/invalid-fixture|untrusted string|test-only/,
	);
	assert.equal(
		(await app.request("/api/admin/alerts?filter=active&page=1")).status,
		403,
	);
	assert.equal(
		(await app.request("/api/admin/alerts/test", { method: "POST" })).status,
		403,
	);
});

test("ten matching incidents generate one initial delivery, independent manual review, then one recovery", async () => {
	const sent: string[] = [];
	const { ops, read, background, flush } = fixture(
		async (_channel, _credentials, text) => {
			sent.push(text);
			return { status: "accepted", code: 200 };
		},
	);
	await ops.changeRule("admin", {
		rule: "posthog",
		enabled: true,
		targets: ["feishu"],
	});
	for (let i = 0; i < 10; i++) await ops.ingest(data, background);
	await flush();
	let current = await read();
	assert.equal(current.items.length, 1);
	assert.equal(current.items[0].occurrences, 10);
	assert.equal(sent.length, 1);
	assert.doesNotMatch(sent[0], /untrusted string/);
	const { id } = current.items[0];
	await assert.rejects(ops.change("admin", id, "resolve", background));
	await ops.change("admin", id, "claim", background);
	await assert.rejects(ops.change("other", id, "claim", background));
	await assert.rejects(ops.change("other", id, "verify", background));
	await ops.change("admin", id, "silence", background);
	assert.ok((await read()).items[0].mutedUntil);
	await ops.change("admin", id, "verify", background);
	await ops.ingest({ ...data, event: "updated" }, background);
	assert.equal((await read()).items[0].state, "verifying");
	await ops.change("admin", id, "resolve", background);
	await flush();
	assert.equal(sent.length, 2);
	assert.match(sent[1], /Recovered/);
	await ops.ingest(data, background);
	await flush();
	current = await read();
	assert.equal(current.items.length, 2);
	assert.equal(sent.length, 3);
});

test("delivery attempts are bounded and retry only the failed channel", async () => {
	let attempts = 0;
	const { ops, read, background, flush } = fixture(async (channel) => {
		if (channel === "wecom") return { status: "accepted", code: 200 };
		attempts++;
		return {
			status: attempts > 3 ? "accepted" : "retry",
			code: attempts > 3 ? 200 : 503,
		};
	});
	await ops.changeRule("admin", {
		rule: "posthog",
		enabled: true,
		targets: ["feishu", "wecom"],
	});
	await ops.ingest(data, background);
	await flush();
	for (let i = 1; i < 5; i++)
		await ops.run(new Date(Date.now() + i * 15 * 60_000));
	const { deliveries } = await read();
	const failed = deliveries.find((x) => x.channel === "feishu");
	assert.ok(failed);
	assert.equal(failed.attempts, 3);
	assert.equal(failed.status, "failed");
	assert.equal(deliveries.find((x) => x.channel === "wecom")?.attempts, 1);
	await ops.retry("admin", failed.id, background);
	await flush();
	const sent = await read();
	assert.equal(
		sent.deliveries.find((x) => x.channel === "feishu")?.status,
		"accepted",
	);
	assert.equal(sent.deliveries.find((x) => x.channel === "wecom")?.attempts, 1);
	await assert.rejects(ops.retry("admin", failed.id, background));
});

test("sensitive changes and daily digests survive cron replay and security incidents escalate once", async () => {
	const seen: string[] = [];
	const { ops, read, audit } = fixture(async (_channel, _credentials, text) => {
		seen.push(text);
		return { status: "accepted" };
	});
	await ops.changeRule("admin", {
		rule: "security",
		enabled: true,
		targets: ["wecom"],
	});
	await audit.record({
		actorType: "user",
		actorId: "admin",
		orgId: null,
		action: "admin.user.role_changed",
	});
	const later = new Date(Date.now() + 1000);
	for (const delta of [0, 0, 31, 46])
		await ops.run(new Date(later.getTime() + delta * 60_000));
	assert.equal(
		(await read()).items.filter((i) => i.rule === "security").length,
		1,
	);
	assert.equal(seen.length, 2);
	assert.match(seen[1], /Unclaimed/);
	const after = new Date(Date.now() + 86_400_000);
	after.setUTCHours(10, 0, 0, 0);
	await ops.run(after);
	await ops.run(after);
	assert.equal(
		(await read()).items.filter(
			(i) =>
				i.digest?.day ===
				new Date(after.getTime() - 86_400_000).toISOString().slice(0, 10),
		).length,
		1,
	);
});

test("daily reports cover local days across DST, including a 23-hour day", () => {
	assert.equal(
		digestPeriod(new Date("2026-03-09T13:14:00Z"), "America/New_York"),
		null,
	);
	const day = digestPeriod(
		new Date("2026-03-09T13:15:00Z"),
		"America/New_York",
	);
	assert.equal(day?.day, "2026-03-08");
	assert.equal(day?.from.toISOString(), "2026-03-08T05:00:00.000Z");
	assert.equal(day?.to.toISOString(), "2026-03-09T04:00:00.000Z");
});

test("security scans keep all events sharing a timestamp, including organization freezes", async () => {
	const { ops, audit, sqlite, read } = fixture();
	seedOrganization(sqlite, { id: "customer" });
	for (let i = 0; i < 31; i++) {
		await audit.record({
			actorType: "user",
			actorId: "admin",
			orgId: "customer",
			action: "admin.org.frozen",
		});
	}
	const at = Date.now();
	sqlite.run("UPDATE audit_events SET created_at = ?", at);
	for (let i = 1; i < 4; i++) await ops.run(new Date(at + i * 1000));
	const view = await read();
	assert.equal(view.counts.find((row) => row.state === "open")?.n, 31);
	assert.ok(view.items.some((row) => row.subject === "admin.org.frozen"));
	assert.doesNotMatch(JSON.stringify(view), /customer/);
	assert.equal(
		view.rules.some((row) => row.rule === "delivery"),
		false,
	);
});

test("an interrupted dispatch can be muted, resumed and reviewed without blind retries", async () => {
	let sent = 0;
	const { ops, read, background, flush } = fixture(async () => {
		sent++;
		return { status: "unknown" };
	});
	await ops.changeRule("admin", {
		rule: "posthog",
		enabled: true,
		targets: ["feishu"],
	});
	await ops.ingest(data, () => {});
	const { id } = (await read()).items[0];
	const now = Date.now();
	await ops.change("admin", id, "silence", background);
	await ops.run(new Date(now + 1000));
	assert.equal(sent, 0);
	await ops.change("admin", id, "silence", background);
	await flush();
	assert.equal(sent, 1);
	await ops.run(new Date(now + 3600_000));
	const { deliveries } = await read();
	assert.equal(deliveries[0].status, "unknown");
	assert.equal(sent, 1);
	await ops.retry("admin", deliveries[0].id, background);
	await flush();
	assert.equal(sent, 2);
});

test("removing a channel cancels pending deliveries and tests are throttled", async () => {
	let sent = 0;
	const { ops, read } = fixture(async () => {
		sent++;
		return { status: "accepted", code: 200 };
	});
	await ops.changeRule("admin", {
		rule: "posthog",
		enabled: true,
		targets: ["feishu"],
	});
	await ops.ingest(data, () => {});
	await ops.changeRule("admin", {
		rule: "posthog",
		enabled: true,
		targets: [],
	});
	await ops.run(new Date());
	assert.equal((await read()).deliveries[0].status, "canceled");
	assert.equal(sent, 0);
	assert.equal((await ops.test("admin", "feishu")).status, "accepted");
	await assert.rejects(
		ops.test("admin", "feishu"),
		(err) => err instanceof ApiError && err.status === 429,
	);
	assert.equal(sent, 1);
	const result = await ops.cleanup(new Date(Date.now() + 31 * 86_400_000));
	assert.equal(result.opsAlertDeliveries, 1);
	assert.ok((await read()).items.some((x) => x.state === "open"));
	assert.equal(
		createAlertConfig({ OPS_ALERTS_TIMEZONE: "not-a-zone" }).timeZone,
		"UTC",
	);
});

test("revoking a channel between enqueue and send blocks the old deployment credential", async () => {
	let live = true;
	let calls = 0;
	const { ops, read } = fixture(
		async () => {
			calls++;
			return { status: "accepted" };
		},
		{
			resolveChannel: async () => (live ? { url: feishu } : null),
		},
	);

	await ops.changeRule("admin", {
		rule: "posthog",
		targets: ["feishu"],
		enabled: true,
	});
	await ops.ingest(data, () => {});
	live = false;
	await ops.run(new Date());
	assert.equal(calls, 0);
	const view = await read();
	assert.equal(view.deliveries[0].status, "failed");
	assert.equal(view.targets.find((x) => x.channel === "feishu")?.ready, false);
	await ops.changeRule("admin", {
		rule: "posthog",
		enabled: false,
		targets: ["feishu"],
	});
	assert.deepEqual(
		(await read()).rules.find((x) => x.rule === "posthog")?.targets,
		["feishu"],
	);
});

test("cron repairs an interrupted enqueue and refuses to replay an abandoned send", async () => {
	let sent = 0;
	const { ops, sqlite, read } = fixture(async () => {
		sent++;
		return { status: "accepted" };
	});
	await ops.changeRule("admin", {
		rule: "posthog",
		targets: ["feishu"],
		enabled: true,
	});
	await ops.ingest(data, () => {});
	sqlite.run("DELETE FROM ops_alert_deliveries");
	sqlite.run("UPDATE ops_alerts SET notified_at = NULL");
	const now = Date.now();
	await Promise.all([ops.run(new Date(now)), ops.run(new Date(now))]);
	assert.equal(sent, 1);
	sqlite.run("UPDATE ops_alert_deliveries SET status='sending'");
	await ops.run(new Date(now + 61_000));
	assert.equal((await read()).deliveries[0].status, "unknown");
	assert.equal(sent, 1);
});
