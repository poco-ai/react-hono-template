import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";

const css = globSync("dist/assets/*.css")
	.map((file) => readFileSync(file, "utf8"))
	.join("\n");
for (const selector of [".data-checked\\:", ".no-scrollbar"]) {
	assert.ok(
		css.includes(selector),
		`Missing Tailwind utility ${selector} in production CSS`,
	);
}
