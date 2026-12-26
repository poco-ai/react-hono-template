import assert from "node:assert/strict";
import { test } from "node:test";
import { isPlanName, PLANS } from "../src/plans";

test("isPlanName accepts declared plans and rejects prototype keys", () => {
	assert.equal(isPlanName("free"), true);
	assert.equal(isPlanName("pro"), true);
	for (const key of [
		"enterprise",
		"toString",
		"constructor",
		"__proto__",
		"hasOwnProperty",
		"",
	]) {
		assert.equal(isPlanName(key), false, `expected ${key} rejected`);
	}
});

test("PLANS pro limits are strictly >= free limits (or -1 unlimited)", () => {
	assert.ok(PLANS.pro.price > PLANS.free.price);
	for (const key of Object.keys(PLANS.free) as Array<keyof typeof PLANS.free>) {
		const free = PLANS.free[key];
		const pro = PLANS.pro[key];
		if (pro === -1) continue;
		assert.ok(
			pro >= free,
			`expected PLANS.pro.${key} (${pro}) >= PLANS.free.${key} (${free})`,
		);
	}
});
