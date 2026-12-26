import assert from "node:assert/strict";
import { test } from "node:test";
import {
	isAllowedWebhookUrl,
	isIpLiteral,
	isPrivateOrBlockedHost,
} from "../src/schemas/webhook";

test("isIpLiteral recognizes IPv4, IPv6, bracketed, and trailing-dot forms", () => {
	for (const ip of [
		"1.1.1.1",
		"127.0.0.1.",
		"::1",
		"[::1]",
		"2001:db8::1",
		"::ffff:127.0.0.1",
		"::ffff:7f00:1",
	]) {
		assert.equal(isIpLiteral(ip), true, `expected IP literal: ${ip}`);
	}
	for (const host of ["example.com", "example.com.", "localhost", ""]) {
		assert.equal(isIpLiteral(host), false, `expected non-IP host: ${host}`);
	}
});

test("isPrivateOrBlockedHost blocks private, loopback, metadata, special-use IPv4/IPv6, and malformed IPv6", () => {
	const blocked = [
		"",
		"localhost",
		"localhost.",
		"foo.localhost",
		"printer.local",
		"db.internal",
		"metadata.google.internal",
		"0.0.0.0",
		"10.0.0.1",
		"127.0.0.1",
		"127.255.255.254",
		"169.254.169.254",
		"172.16.0.1",
		"172.31.255.255",
		"192.0.0.1",
		"192.0.2.1",
		"192.168.1.10",
		"198.18.0.1",
		"198.19.255.255",
		"198.51.100.1",
		"203.0.113.1",
		"100.64.0.1",
		"100.127.255.255",
		"224.0.0.1",
		"240.0.0.1",
		"::",
		"::1",
		"[::1]",
		"::ffff:127.0.0.1",
		"::ffff:7f00:1",
		"::ffff:169.254.169.254",
		"::ffff:0:127.0.0.1",
		"::ffff:0:169.254.169.254",
		"::ffff:0:c000:0201",
		"64:ff9b::1",
		"64:ff9b:1::1",
		"100::1",
		"2001::1",
		"2002:c0a8:0101::1",
		"fc00::1",
		"fd12:3456::1",
		"fe80::1",
		"fec0::1",
		"ff02::1",
		"not::valid::ipv6",
	];
	for (const host of blocked) {
		assert.equal(
			isPrivateOrBlockedHost(host),
			true,
			`expected blocked host: ${host}`,
		);
	}

	const allowed = [
		"example.com",
		"hooks.example.com.",
		"1.1.1.1",
		"8.8.8.8",
		"172.15.255.255",
		"172.32.0.1",
		"100.63.255.255",
		"100.128.0.1",
		"2606:4700:4700::1111",
	];
	for (const host of allowed) {
		assert.equal(
			isPrivateOrBlockedHost(host),
			false,
			`expected allowed host: ${host}`,
		);
	}
});

test("isAllowedWebhookUrl enforces https, rejects userinfo and alternate IP notations, and gates loopback", () => {
	assert.equal(isAllowedWebhookUrl("https://hooks.example.com/events"), true);
	assert.equal(isAllowedWebhookUrl("https://hooks.example.com./events"), true);
	assert.equal(isAllowedWebhookUrl("http://hooks.example.com/events"), false);
	assert.equal(
		isAllowedWebhookUrl("https://user:pass@hooks.example.com/events"),
		false,
	);
	assert.equal(
		isAllowedWebhookUrl("https://user@hooks.example.com/events"),
		false,
	);
	// Decimal/hex/octal IPv4 forms are canonicalized by WHATWG URL parser.
	assert.equal(isAllowedWebhookUrl("https://2130706433/hook"), false);
	assert.equal(isAllowedWebhookUrl("https://0x7f000001/hook"), false);
	assert.equal(isAllowedWebhookUrl("https://0177.0.0.1/hook"), false);
	assert.equal(isAllowedWebhookUrl("https://127.0.0.1./hook"), false);
	assert.equal(isAllowedWebhookUrl("https://[::ffff:127.0.0.1]/hook"), false);
	assert.equal(isAllowedWebhookUrl("https://localhost./hook"), false);
	assert.equal(isAllowedWebhookUrl("not-a-url"), false);

	assert.equal(isAllowedWebhookUrl("http://127.0.0.1:8080/hook"), false);
	assert.equal(
		isAllowedWebhookUrl("http://127.0.0.1:8080/hook", { allowLoopback: true }),
		true,
	);
	assert.equal(
		isAllowedWebhookUrl("http://localhost:8080/hook", { allowLoopback: true }),
		true,
	);
	assert.equal(
		isAllowedWebhookUrl("http://[::1]:8080/hook", { allowLoopback: true }),
		true,
	);
	assert.equal(
		isAllowedWebhookUrl("http://10.0.0.1:8080/hook", { allowLoopback: true }),
		false,
	);
	assert.equal(
		isAllowedWebhookUrl("http://example.com/hook", { allowLoopback: true }),
		false,
	);
});
