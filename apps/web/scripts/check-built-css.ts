import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Glob } from "bun";

const css = Array.from(new Glob("dist/assets/*.css").scanSync())
	.map((file) => readFileSync(file, "utf8"))
	.join("\n");
for (const selector of [".data-checked\\:", ".no-scrollbar"]) {
	assert.ok(
		css.includes(selector),
		`Missing Tailwind utility ${selector} in production CSS`,
	);
}
