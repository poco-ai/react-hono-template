import assert from "node:assert/strict";
import { test } from "node:test";
import {
	adminAuditListQuerySchema,
	auditListQuerySchema,
	redactAuditValue,
	redactSecretText,
} from "../src/audit";

test("redactSecretText scrubs bearer tokens, keys, JWTs, and credential URLs", () => {
	const text = [
		"Authorization: Bearer abcdefghij123456",
		"key=sk_live_1234567890",
		"sig=whsec_abcdefghij1234",
		"mail=re_1234567890abcdef",
		"jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk12345",
		"db=postgres://alice:supersecret@db.internal:5432/app",
		"cache=rediss://default:p@ss@redis.internal:6379",
		"api=https://user:pass123@example.com/hook",
	].join(" ");
	const scrubbed = redactSecretText(text);
	for (const leak of [
		"abcdefghij123456",
		"sk_live_1234567890",
		"whsec_abcdefghij1234",
		"re_1234567890abcdef",
		"eyJhbGciOiJIUzI1NiJ9",
		"alice:supersecret",
		"pass123",
	]) {
		assert.equal(scrubbed.includes(leak), false, `secret leaked: ${leak}`);
	}
	assert.match(scrubbed, /postgres:\/\/\[REDACTED\]@db\.internal:5432\/app/);
	assert.match(scrubbed, /https:\/\/\[REDACTED\]@example\.com\/hook/);
	assert.equal(redactSecretText("plain harmless text"), "plain harmless text");
});

test("redactAuditValue redacts sensitive keys, secret strings, and caps depth", () => {
	const input = {
		ok: "visible",
		apiKey: "plain",
		api_key: "plain",
		passwordHash: "hash",
		nested: {
			token: "abc",
			note: "Bearer verylongtokenvalue",
			dsn: "postgres://alice:supersecret@db.internal:5432/app",
			list: [{ prompt: "secret prompt", label: "keep" }],
		},
	};
	assert.deepEqual(redactAuditValue(input), {
		ok: "visible",
		apiKey: "[redacted]",
		api_key: "[redacted]",
		passwordHash: "[redacted]",
		nested: {
			token: "[redacted]",
			note: "[redacted]",
			dsn: "postgres://[REDACTED]@db.internal:5432/app",
			list: [{ prompt: "[redacted]", label: "keep" }],
		},
	});

	let deep: unknown = "leaf";
	for (let i = 0; i < 10; i++) deep = { next: deep };
	const result = redactAuditValue(deep) as Record<string, unknown>;
	let cursor: unknown = result;
	let depth = 0;
	while (cursor && typeof cursor === "object" && "next" in cursor) {
		cursor = (cursor as { next: unknown }).next;
		depth++;
	}
	assert.equal(depth, 7);
	assert.equal(cursor, null);
});

test("audit query schemas validate bounds and filters", () => {
	assert.equal(
		auditListQuerySchema.safeParse({
			action: "webhook.created",
			actorId: "user-1",
			from: "2026-01-01T00:00:00Z",
			to: "2026-01-02T00:00:00Z",
			limit: "20",
		}).success,
		true,
	);
	assert.equal(
		auditListQuerySchema.safeParse({ actorId: "a".repeat(201) }).success,
		false,
	);
	assert.equal(
		auditListQuerySchema.safeParse({ action: "unknown.event" }).success,
		false,
	);
	assert.equal(
		auditListQuerySchema.safeParse({ from: "not-a-date" }).success,
		false,
	);
	assert.equal(
		adminAuditListQuerySchema.safeParse({ orgId: "org-1" }).success,
		true,
	);
	assert.equal(
		adminAuditListQuerySchema.safeParse({ orgId: "   " }).success,
		false,
	);
});
