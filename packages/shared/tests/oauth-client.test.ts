import assert from "node:assert/strict";
import { test } from "node:test";
import {
	createOauthClientSchema,
	oauthClientUriSchema,
	oauthRedirectUriSchema,
} from "../src/schemas/oauth-client";

test("oauthRedirectUriSchema allows https and loopback http, rejects fragments/wildcards/credentials/whitespace", () => {
	for (const valid of [
		"https://app.example.com/callback",
		"http://localhost:3000/callback",
		"http://127.0.0.1:8080/cb",
		"http://[::1]:9000/cb",
	]) {
		assert.equal(
			oauthRedirectUriSchema.safeParse(valid).success,
			true,
			`expected valid redirect URI: ${valid}`,
		);
	}
	for (const invalid of [
		"",
		"not-a-url",
		"http://app.example.com/callback",
		"https://app.example.com/callback#frag",
		"https://*.example.com/callback",
		"https://user:pass@app.example.com/callback",
		"https://app.example.com/call back",
		"javascript:alert(1)",
	]) {
		assert.equal(
			oauthRedirectUriSchema.safeParse(invalid).success,
			false,
			`expected invalid redirect URI: ${invalid}`,
		);
	}
});

test("oauthClientUriSchema permits fragments while still enforcing scheme/credential rules", () => {
	assert.equal(
		oauthClientUriSchema.safeParse("https://app.example.com/#home").success,
		true,
	);
	assert.equal(
		oauthClientUriSchema.safeParse("http://app.example.com/").success,
		false,
	);
});

test("createOauthClientSchema enforces public client PKCE and grant constraints", () => {
	assert.equal(
		createOauthClientSchema.safeParse({
			name: "CLI",
			redirectUris: ["http://127.0.0.1:8787/cb"],
			tokenEndpointAuthMethod: "none",
			grantTypes: ["client_credentials"],
		}).success,
		false,
	);
	assert.equal(
		createOauthClientSchema.safeParse({
			name: "CLI",
			redirectUris: ["http://127.0.0.1:8787/cb"],
			tokenEndpointAuthMethod: "none",
			requirePKCE: false,
		}).success,
		false,
	);
	assert.equal(
		createOauthClientSchema.safeParse({
			name: "CLI",
			redirectUris: ["https://a.example/cb", "https://a.example/cb"],
		}).success,
		false,
	);
	assert.equal(
		createOauthClientSchema.safeParse({
			name: "CLI",
			redirectUris: ["https://a.example/cb"],
			tokenEndpointAuthMethod: "none",
		}).success,
		true,
	);
});
