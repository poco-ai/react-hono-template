import assert from "node:assert/strict";
import { test } from "node:test";
import {
	API_KEY_SCOPES,
	isApiKeyScope,
	normalizeApiKeyScopes,
	scopeSatisfies,
	scopesSatisfy,
} from "../src/api-key-scopes";

test("isApiKeyScope accepts known scopes and rejects prototype keys", () => {
	for (const scope of API_KEY_SCOPES) {
		assert.equal(isApiKeyScope(scope), true);
	}
	for (const bad of [
		"owner",
		"toString",
		"constructor",
		"__proto__",
		"hasOwnProperty",
		"",
		null,
		undefined,
		42,
	]) {
		assert.equal(isApiKeyScope(bad), false, `expected ${String(bad)} rejected`);
	}
});

test("normalizeApiKeyScopes deduplicates, sorts by rank, and falls back to read", () => {
	assert.deepEqual(normalizeApiKeyScopes(["admin", "read", "write", "read"]), [
		"read",
		"write",
		"admin",
	]);
	assert.deepEqual(normalizeApiKeyScopes(["bogus", "toString"]), ["read"]);
	assert.deepEqual(normalizeApiKeyScopes([]), ["read"]);
	assert.deepEqual(normalizeApiKeyScopes(null), ["read"]);
	assert.deepEqual(normalizeApiKeyScopes("admin"), ["read"]);
});

test("scopes are cumulative: admin >= write >= read", () => {
	assert.equal(scopeSatisfies(["read"], "read"), true);
	assert.equal(scopeSatisfies(["read"], "write"), false);
	assert.equal(scopeSatisfies(["read"], "admin"), false);

	assert.equal(scopeSatisfies(["write"], "read"), true);
	assert.equal(scopeSatisfies(["write"], "write"), true);
	assert.equal(scopeSatisfies(["write"], "admin"), false);

	assert.equal(scopeSatisfies(["admin"], "read"), true);
	assert.equal(scopeSatisfies(["admin"], "write"), true);
	assert.equal(scopeSatisfies(["admin"], "admin"), true);

	assert.equal(scopesSatisfy(["write"], ["read", "write"]), true);
	assert.equal(scopesSatisfy(["write"], ["read", "admin"]), false);
	assert.equal(scopesSatisfy([], []), true);
});
