import assert from "node:assert/strict";
import { test } from "node:test";
import type { AiPromptFormProps } from "../src/features/ai/components/prompt-form";
import { createDom, restoreDom } from "./helpers/dom";

test("chat keeps a rejected draft and only clears an accepted submission", async () => {
	const dom = await createDom();
	const { act, createElement } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const { AiPromptForm } = await import(
		"../src/features/ai/components/prompt-form"
	);
	await import("../src/i18n");
	const root = createRoot(document.body);
	const calls: string[] = [];
	let accept = false;
	const send: AiPromptFormProps["onPrompt"] = async (prompt) => {
		calls.push(prompt);
		return accept ? "conversation-id" : null;
	};
	const render = async (disabled: boolean) => {
		await act(async () => {
			root.render(
				createElement(AiPromptForm, {
					disabled,
					streaming: false,
					stop: () => {},
					onPrompt: send,
				}),
			);
		});
	};
	try {
		await render(true);
		assert.equal(document.querySelector("textarea")?.disabled, true);
		await render(false);
		const input = document.querySelector("textarea");
		const form = document.querySelector("form");
		assert.ok(input && form);
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				Object.getPrototypeOf(input),
				"value",
			)?.set;
			assert.ok(setter);
			setter.call(input, "Review this issue");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const submit = () =>
			act(async () => {
				form.dispatchEvent(
					new Event("submit", { bubbles: true, cancelable: true }),
				);
			});
		await submit();
		assert.deepEqual(calls, ["Review this issue"]);
		assert.equal(input.value, "Review this issue");
		accept = true;
		await submit();
		assert.deepEqual(calls, ["Review this issue", "Review this issue"]);
		assert.equal(input.value, "");
	} finally {
		await act(async () => root.unmount());
		await restoreDom(dom);
	}
});
