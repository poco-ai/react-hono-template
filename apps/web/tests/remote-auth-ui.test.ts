import assert from "node:assert/strict";
import { test } from "node:test";
import {
	resolveRemoteAuthState,
	sanitizeExternalAccountUrl,
} from "../src/lib/auth/remote-auth";

test("resolveRemoteAuthState preserves local defaults when payload is absent", () => {
	assert.deepEqual(resolveRemoteAuthState(undefined), {
		authMode: "local",
		allowLocalLogin: true,
		sso: null,
		isSsoOnly: false,
		isLoading: false,
	});
	assert.deepEqual(resolveRemoteAuthState(null, true), {
		authMode: "local",
		allowLocalLogin: true,
		sso: null,
		isSsoOnly: false,
		isLoading: true,
	});
});

test("resolveRemoteAuthState enables SSO-only and hybrid remote modes properly", () => {
	assert.deepEqual(
		resolveRemoteAuthState({
			providers: ["github"],
			authMode: "remote",
			allowLocalLogin: false,
			sso: {
				providerId: "account-hub",
				name: "Account Hub",
				accountUrl: "https://auth.example.com",
			},
		}),
		{
			authMode: "remote",
			allowLocalLogin: false,
			sso: {
				providerId: "account-hub",
				name: "Account Hub",
				accountUrl: "https://auth.example.com/",
			},
			isSsoOnly: true,
			isLoading: false,
		},
	);

	assert.equal(
		resolveRemoteAuthState({
			authMode: "remote",
			allowLocalLogin: true,
			sso: {
				providerId: "account-hub",
				name: "Account Hub",
				accountUrl: "http://localhost:5173/account",
			},
		}).isSsoOnly,
		false,
	);
});

test("sanitizeExternalAccountUrl rejects unsafe URLs", () => {
	assert.equal(
		sanitizeExternalAccountUrl("https://auth.example.com/account"),
		"https://auth.example.com/account",
	);
	assert.equal(
		sanitizeExternalAccountUrl("http://127.0.0.1:5173/account"),
		"http://127.0.0.1:5173/account",
	);
	for (const bad of [
		"javascript:alert(1)",
		"http://auth.example.com/account",
		"https://user:pass@auth.example.com/account",
		"https://*.example.com/account",
		"https://auth.example.com/account#hash",
		"",
		null,
	]) {
		assert.equal(
			sanitizeExternalAccountUrl(bad),
			null,
			`expected null for ${String(bad)}`,
		);
	}
});
