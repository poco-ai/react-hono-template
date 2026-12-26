import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ApiError,
	ApiErrorCode,
	adminAuditListQuerySchema,
} from "@workspace/shared";
import { Hono } from "hono";
import { createAuditController } from "../src/core/controllers/audit.controller";
import { createAdminUserDao } from "../src/core/dao/admin-user.dao";
import { createAuditDao } from "../src/core/dao/audit.dao";
import { createMemberDao } from "../src/core/dao/member.dao";
import { createOrganizationDao } from "../src/core/dao/organization.dao";
import type { SessionData } from "../src/core/lib/auth";
import type { SessionEnv } from "../src/core/middleware/auth";
import { createAuditService } from "../src/core/services/audit.service";
import { createOpsConsoleRoutes } from "../src/features/ops-console/routes";
import {
	type ConsoleSources,
	createOpsConsoleService,
} from "../src/features/ops-console/service";
import {
	seedIssue,
	seedMember,
	seedOrganization,
	seedUser,
} from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

function setup(sources: Partial<ConsoleSources> = {}) {
	const { sqlite, db } = createTestDb();
	const service = createOpsConsoleService({
		db,
		daos: {
			adminUserDao: createAdminUserDao(db),
			organizationDao: createOrganizationDao(db),
			memberDao: createMemberDao(db),
		},
		...sources,
	});
	return { sqlite, db, service };
}

test("overview compares complete UTC days and omits unreliable Pro totals", async () => {
	const { sqlite, service } = setup();
	for (const day of ["01", "08", "14", "15"]) {
		seedUser(sqlite, { id: day });
		sqlite.run(
			"UPDATE user SET created_at=? WHERE id=?",
			Date.parse(`2026-01-${day}T00:00:00Z`),
			day,
		);
	}
	const result = await service.overview(7, new Date("2026-01-15T20:00:00Z"));
	assert.equal(result.users.length, 7);
	assert.deepEqual(result.users[0], {
		date: "2026-01-08",
		value: 1,
		previous: 1,
	});
	assert.deepEqual(result.users[6], {
		date: "2026-01-14",
		value: 1,
		previous: 0,
	});
	assert.equal(
		result.users.reduce((n, p) => n + p.value, 0),
		2,
	);
	assert.equal(result.totals.users, 4);
	assert.equal(result.totals.proOrgs, null);
	assert.equal((await service.overview(28)).orgs.length, 28);
});

test("support details omit sensitive fields and isolate optional source failures", async () => {
	const { sqlite, service } = setup({
		remote: true,
		billing: async () => {
			throw new Error("billing is down");
		},
		usage: async (_, from, to) => {
			assert.equal(from, "2026-01-01");
			assert.equal(to, "2026-01-10");
			return { requests: 1, inputTokens: 7, outputTokens: 3, toolCalls: 0 };
		},
	});
	seedUser(sqlite, { id: "u", name: "private@example.org" });
	seedMember(sqlite, { userId: "u", orgId: "o" });
	const profile = await service.user("u");
	assert.equal(profile.name, "p•••");
	assert.equal("email" in profile, false);
	assert.equal(profile.memberships.length, 1);
	const org = await service.org("o", 1, new Date("2026-01-10T00:00:00Z"));
	assert.equal(org.members.items[0]?.name, "p•••");
	assert.equal(org.plan, "unavailable");
	assert.deepEqual(org.ai, {
		requests: 1,
		inputTokens: 7,
		outputTokens: 3,
		toolCalls: 0,
	});
	assert.equal((await service.overview(7)).totals.proOrgs, null);
});

test("timeline cursor disambiguates equal timestamps and revalidates the selected organization", async () => {
	const { sqlite, db, service } = setup();
	const scope = { orgId: "o", userId: "u" };
	seedMember(sqlite, scope);
	seedOrganization(sqlite, { id: "other" });
	seedIssue(sqlite, { id: "i", orgId: "o", projectId: "p" });
	for (let i = 0; i < 14; i++)
		sqlite.run(
			"INSERT INTO activities (id,org_id,project_id,issue_id,actor_id,action,new_value,created_at) VALUES (?, 'o','p','i','u','issue.updated','private',?)",
			String(i),
			1700000000000,
		);
	const audit = createAuditService(createAuditDao(db));
	await audit.record({
		actorType: "user",
		actorId: "u",
		orgId: "other",
		action: "billing.plan_changed",
	});
	await audit.record({
		actorType: "user",
		actorId: "u",
		orgId: "o",
		action: "apikey.created",
		after: { name: "private" },
	});
	const first = await service.timeline(scope, true);
	assert.ok(first.next);
	const second = await service.timeline({ ...scope, cursor: first.next }, true);
	const events = [...first.items, ...second.items];
	assert.equal(events.length, 17);
	assert.equal(new Set(events.map((row) => row.id)).size, 17);
	assert.equal(
		events.some((row) => row.action === "billing.plan_changed"),
		false,
	);
	assert.equal(JSON.stringify(events).includes("private"), false);
	assert.equal(second.next, null);
	assert.equal(
		(await service.timeline(scope, false)).items.some(
			(row) => row.action === "apikey.created",
		),
		false,
	);
	await assert.rejects(
		service.timeline({ userId: "u", orgId: "other" }, true),
		{ code: ApiErrorCode.NOT_FOUND },
	);
	sqlite.run("DELETE FROM member");
	await assert.rejects(
		service.timeline({ ...scope, cursor: first.next }, true),
		{ code: ApiErrorCode.NOT_FOUND },
	);
});

test("platform audit filters sensitive data out of summaries and records exports", async () => {
	const { db } = setup();
	const dao = createAuditDao(db);
	const service = createAuditService(dao);
	const controller = createAuditController(service);
	const filter = adminAuditListQuerySchema.parse({
		targetId: "u",
		requestId: "request",
		result: "denied",
	});
	const input = service.prepare({
		orgId: null,
		actorType: "user",
		actorId: "admin",
		targetType: "user",
		targetId: "u",
		action: "admin.user.banned",
		result: "denied",
		after: { name: "private" },
	});
	await dao.insert({
		...input,
		requestId: "request",
		ipAddress: "127.0.0.1",
		userAgent: "private browser",
	});
	await dao.insert({
		...input,
		id: "other",
		requestId: "request",
		result: "success",
	});
	const app = new Hono<SessionEnv>()
		.use(async (c, next) => {
			c.set("session", {
				user: { id: "admin", role: "admin" },
			} as unknown as SessionData);
			return next();
		})
		.get("/", (c) => controller.listForAdmin(c, filter))
		.get("/csv", (c) => controller.exportForAdmin(c, filter));
	const list = await app.request("/");
	assert.equal(list.headers.get("cache-control"), "private, no-store");
	const payload = await list.text();
	assert.match(payload, /"total":1/);
	assert.doesNotMatch(payload, /private|127\.0\.0\.1/);
	const csv = await (await app.request("/csv")).text();
	assert.match(csv, /request/);
	assert.doesNotMatch(csv, /private|127\.0\.0\.1/);
	assert.equal(
		(await dao.list({ page: 1, pageSize: 10, action: "admin.audit.exported" }))
			.total,
		1,
	);
	assert.deepEqual(
		(await dao.list({ page: 1, pageSize: 20, result: "denied" })).items[0]
			?.after,
		{
			name: "private",
		},
	);
});

test("operations endpoints require admin capabilities and reject invalid windows", async () => {
	const { service } = setup();
	const app = new Hono<SessionEnv>()
		.use(async (c, next) => {
			c.set("session", {
				user: { id: "u", role: c.req.header("x-test-role") },
			} as unknown as SessionData);
			await next();
		})
		.route("/", createOpsConsoleRoutes(service))
		.onError((e, c) => {
			assert.ok(e instanceof ApiError);
			return c.text(e.code, e.code === ApiErrorCode.FORBIDDEN ? 403 : 400);
		});
	for (const path of ["overview", "users/u", "orgs/o", "timeline?userId=u"]) {
		assert.equal(
			(
				await app.request(`/api/admin/ops/${path}`, {
					headers: { "x-test-role": "user" },
				})
			).status,
			403,
		);
	}
	const headers = { "x-test-role": "admin" };
	assert.equal(
		(await app.request("/api/admin/ops/overview?days=365", { headers })).status,
		400,
	);
	assert.equal(
		(await app.request("/api/admin/ops/overview?days=7", { headers })).status,
		200,
	);
});
