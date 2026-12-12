import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { toast } from "sonner";
import { z } from "zod";
import { i18n } from "../src/i18n";
import { passwordValidators } from "../src/lib/auth/password";
import { useZodForm } from "../src/lib/use-zod-form";

test("password confirmation keeps configured bounds, whitespace and error precedence", () => {
	const copy = {
		fieldRequired: "required",
		tooShort: "min {{min}}",
		tooLong: "max {{max}}",
		passwordsDoNotMatch: "different",
	};
	const { password, confirm } = passwordValidators(
		{ minPasswordLength: 3, maxPasswordLength: 5 },
		copy,
	);
	assert.equal(password("")?.message, "required");
	assert.equal(confirm("xy", "abc")?.message, "min 3");
	assert.equal(confirm("abcdef", "abc")?.message, "max 5");
	assert.equal(confirm("abc", "abcde")?.message, "different");
	assert.equal(confirm("abc", "abc"), undefined);
	assert.equal(password(" abc "), undefined);
	assert.equal(passwordValidators(undefined, copy).password("a"), undefined);
});

const schema = z.preprocess((value) => {
	if (value === "throw") throw new Error("private");
	return value;
}, z.string().min(1));

type FormDriver = {
	submit: () => Promise<void>;
	change: (value: string) => void;
};
function ValidationForm({
	submitted,
	connect,
}: {
	submitted: string[];
	connect: (driver: FormDriver) => void;
}) {
	const { form, handleSubmit } = useZodForm({
		defaultValues: { name: "throw" },
		schema: z.object({ name: schema }).refine((v) => v.name !== "root"),
		t: i18n.t,
		onSubmit: ({ name }) => {
			submitted.push(name);
		},
	});

	connect({
		submit: handleSubmit,
		change: (value) => form.setFieldValue("name", value),
	});
	return null;
}

test("root validation failures are visible once without exposing thrown values or duplicating field errors", async () => {
	const submitted: string[] = [];
	let driver!: FormDriver;
	renderToString(
		createElement(ValidationForm, {
			submitted,
			connect: (value) => {
				driver = value;
			},
		}),
	);
	const { submit, change } = driver;
	const start = toast.getHistory().length;
	await submit();
	change("root");
	await submit();
	change("");
	await submit();
	change("ok");
	await submit();
	assert.deepEqual(submitted, ["ok"]);
	const alerts = toast.getHistory().slice(start);
	assert.deepEqual(
		alerts.map((alert) => "title" in alert && alert.title),
		Array(2).fill(i18n.t("errors.codes.VALIDATION")),
	);
});
