import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ApiErrorCode } from "@workspace/shared";
import { Hono } from "hono";
import { createAuditDao } from "../src/core/dao/audit.dao";
import { createMemberDao } from "../src/core/dao/member.dao";
import type { Auth, SessionData } from "../src/core/lib/auth";
import { createAuditService } from "../src/core/services/audit.service";
import { supportGuard } from "../src/features/support-view/guard";
import { SUPPORT_PATH } from "../src/features/support-view/routes";
import { createSupportViewService } from "../src/features/support-view/service";
import { seedMember, seedUser } from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

const auth = {
	session: { id: "login" },
	user: { id: "operator", role: "admin" },
} as unknown as SessionData;
const target = {
	orgId: "studio",
	userId: "customer",
	reason: "access",
} as const;
const forbidden = (e: unknown) =>
	e instanceof ApiError && e.code === ApiErrorCode.FORBIDDEN;
function setup(enabled = true) {
	const { sqlite, db } = createTestDb();
	seedUser(sqlite, { id: "operator", role: "admin" });
	seedMember(sqlite, target);
	sqlite.run(
		"INSERT INTO session(id,token,user_id,expires_at,updated_at) VALUES('login','local','operator',?,?)",
		Date.now() + 3_600_000,
		Date.now(),
	);
	const service = createSupportViewService({
		db,
		enabled,
		audit: createAuditService(createAuditDao(db)),
		countMembers: createMemberDao(db).countByOrg,
		plans: { getPlanForOrg: async () => "free" },
	});
	return { sqlite, service };
}

test("support projects only the selected membership and is bound to a single admin login", async () => {
	const { service, sqlite } = setup();
	const { view } = await service.start(auth, target);
	assert.ok(view);
	assert.equal(view.memberCount, 1);
	assert.equal(view.memberLimit, 3);
	assert.ok(!("email" in view || "token" in view));
	assert.ok(Date.parse(view.expiresAt) <= Date.now() + 900_000);
	assert.equal((await service.get(auth)).view?.expiresAt, view.expiresAt);
	await assert.rejects(
		service.start(auth, target),
		(e: unknown) => e instanceof ApiError && e.code === ApiErrorCode.CONFLICT,
	);
	assert.equal(
		await service.blocked({
			...auth,
			session: { ...auth.session, id: "other" },
		}),
		false,
	);
	await service.exit(auth);
	assert.equal(await service.blocked(auth), false);
	assert.equal(sqlite.query("SELECT 1 FROM session").all().length, 1);
	assert.equal(
		sqlite
			.query(
				"SELECT 1 FROM audit_events WHERE actor_id='operator' AND action='ops.view.end'",
			)
			.all().length,
		1,
	);
});

test("view-as rejects disabled, stale, impersonated and untrusted actors, self, admin and cross-org targets", async () => {
	await assert.rejects(setup(false).service.start(auth, target), forbidden);
	const { service, sqlite } = setup();
	seedMember(sqlite, { ...target, userId: "operator" });
	seedUser(sqlite, { id: "other", role: "admin" });
	seedMember(sqlite, { ...target, userId: "other" });
	await assert.rejects(
		service.start(auth, { ...target, userId: "operator" }),
		forbidden,
	);
	await assert.rejects(
		service.start(auth, { ...target, userId: "other" }),
		forbidden,
	);
	await assert.rejects(
		service.start(auth, { ...target, orgId: "other" }),
		forbidden,
	);
	sqlite.run("UPDATE session SET impersonated_by='other'");
	await assert.rejects(service.start(auth, target), forbidden);
	sqlite.run(
		"UPDATE session SET impersonated_by=NULL,created_at=?",
		Date.now() - 901000,
	);
	assert.equal((await service.get(auth)).fresh, false);
	await assert.rejects(service.start(auth, target), forbidden);
	sqlite.run("UPDATE session SET created_at=?", Date.now());
	sqlite.run("UPDATE user SET role='user' WHERE id='operator'");
	await assert.rejects(service.start(auth, target), forbidden);
});

test("membership loss, privilege changes and expiry revoke the projection", async () => {
	for (const statement of [
		"DELETE FROM member",
		"UPDATE user SET role='admin' WHERE id='customer'",
		"UPDATE support_views SET expires_at=0",
	]) {
		const { service, sqlite } = setup();
		await service.start(auth, target);
		sqlite.run(statement);
		assert.equal((await service.get(auth)).view, null);
		assert.equal(sqlite.query("SELECT 1 FROM support_views").all().length, 0);
	}
	const { service, sqlite } = setup();
	await service.start(auth, target);
	sqlite.run("UPDATE user SET role='user' WHERE id='operator'");
	await assert.rejects(service.get(auth), forbidden);
	assert.equal(await service.blocked(auth), false);
});

test("no support view starts if the audit write cannot commit", async () => {
	const { service, sqlite } = setup();
	sqlite.run(
		"CREATE TRIGGER reject_start BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT,'testing audit failure'); END",
	);
	await assert.rejects(service.start(auth, target));
	assert.equal(await service.blocked(auth), false);
});

test("support guard rejects writes and side-effectful reads across API entrypoints until sign-out", async () => {
	const { service, sqlite } = setup();
	const fakeAuth = { api: { getSession: async () => auth } } as unknown as Auth;
	const app = new Hono()
		.use("/api/*", supportGuard(service, fakeAuth))
		.all("*", (c) => c.text("ok"));
	const request = async (method: string, path: string) =>
		(
			await app.request(path, {
				method,
				headers: { Cookie: "signed-session=local" },
			})
		).status;
	await service.start(auth, target);
	for (const [method, path] of [
		["PATCH", "/api/admin/users/id/role"],
		["POST", "/api/auth/admin/ban-user"],
		["DELETE", "/api/orgs/id"],
		["GET", "/api/admin/audit/export"],
		["GET", "/api/orgs/id/attachments/signed-url"],
		["POST", "/api/orgs/id/ai/chat"],
		["POST", SUPPORT_PATH],
	]) {
		assert.equal(await request(method, path), 403);
	}
	assert.equal(
		sqlite
			.query("SELECT 1 FROM audit_events WHERE action='ops.view.denied'")
			.all().length,
		1,
	);
	assert.equal(await request("GET", SUPPORT_PATH), 200);
	assert.equal(await request("DELETE", SUPPORT_PATH), 200);
	assert.equal(await request("POST", "/api/auth/sign-out"), 200);
	assert.equal(await request("PATCH", "/api/admin/users/id/role"), 200);
});

test("expired records are removed even when no further session requests arrive", async () => {
	const { service } = setup();
	await service.start(auth, target);
	assert.deepEqual(await service.cleanup(new Date()), { supportViews: 0 });
	assert.deepEqual(await service.cleanup(new Date(Date.now() + 901000)), {
		supportViews: 1,
	});
	assert.equal((await service.get(auth)).view, null);
});
