import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiErrorCode } from "@workspace/shared";
import { i18n } from "../src/i18n";
import { unwrap } from "../src/lib/api";
import {
	apiErrorMessage,
	codedError,
	isAbortError,
	isClientError,
	toastApiError,
} from "../src/lib/errors";

// Identity translator: the resolved key proves which copy a code selects.
const t = ((key: string) => key) as never;

const message = (code: string) =>
	apiErrorMessage(t, codedError("failed", code));

test("issue hierarchy and relation codes map to dedicated copy", () => {
	for (const code of [
		ApiErrorCode.ISSUE_PARENT_INVALID,
		ApiErrorCode.ISSUE_PARENT_DEPTH,
		ApiErrorCode.ISSUE_RELATION_INVALID,
		ApiErrorCode.ISSUE_RELATION_EXISTS,
		ApiErrorCode.ISSUE_RELATION_CYCLE,
		ApiErrorCode.PROJECT_ARCHIVED,
		ApiErrorCode.STATUS_NAME_TAKEN,
		ApiErrorCode.STATUS_LAST_STATUS,
		ApiErrorCode.STATUS_MIGRATION_REQUIRED,
		ApiErrorCode.STATUS_MIGRATION_INVALID,
		ApiErrorCode.CYCLE_OVERLAP,
		ApiErrorCode.CYCLE_RANGE_INVALID,
		ApiErrorCode.CYCLE_TARGET_INVALID,
		ApiErrorCode.VIEW_LIMIT_REACHED,
		ApiErrorCode.VIEW_NOT_FOUND,
	]) {
		assert.equal(message(code), `errors.codes.${code}`);
	}
});

test("not-found suffixes and unknown codes fall back predictably", () => {
	assert.equal(message("CYCLE_NOT_FOUND"), "errors.codes.NOT_FOUND");
	assert.equal(message("UNMAPPED_CODE"), "errors.generic");
	assert.equal(
		apiErrorMessage(t, new Error("network"), "errors.codes.VALIDATION"),
		"errors.codes.VALIDATION",
	);
});

const read = (response: Response) => unwrap(response as never);

test("unwrap preserves data, business codes, HTTP status and retry policy", async () => {
	for (const data of [null, false, 0, ""]) {
		assert.equal(await read(Response.json({ ok: true, data })), data);
	}
	for (const [status, code, retry] of [
		[400, "VALIDATION", false],
		[401, "UNAUTHORIZED", false],
		[403, "FORBIDDEN", false],
		[429, "RATE_LIMITED", true],
		[500, "INTERNAL_ERROR", true],
	] as const) {
		const response = Response.json(
			{ ok: false, error: { code, message: "private" } },
			{ status },
		);
		await assert.rejects(read(response), (error) => {
			assert.equal(isClientError(error), !retry);
			assert.ok(error instanceof Error);
			assert.equal(error.message, apiErrorMessage(i18n.t, { code }));
			assert.deepEqual({ ...error }, { code, status });
			return true;
		});
	}
});

test("invalid responses and network failures have retryable localized errors", async () => {
	for (const raw of [
		"<html>gateway error</html>",
		"",
		"null",
		"{}",
		'{"ok":true}',
		'{"ok":false,"error":{"code":42}}',
	]) {
		await assert.rejects(read(new Response(raw, { status: 502 })), {
			code: "INVALID_RESPONSE",
			status: 502,
			message: i18n.t("errors.invalidResponse"),
		});
	}
	const cause = new TypeError("offline");
	await assert.rejects(unwrap(Promise.reject(cause)), {
		code: "NETWORK_ERROR",
		cause,
		message: i18n.t("errors.network"),
	});
	for (const code of ["NETWORK_ERROR", "INVALID_RESPONSE"])
		assert.equal(isClientError({ code }), false);
	assert.equal(message("constructor"), "errors.generic");
});

test("aborting before headers or during body parsing stays silent", async () => {
	const abort = new DOMException("cancelled", "AbortError");
	assert.ok(isAbortError(abort));
	await assert.rejects(
		unwrap(Promise.reject(abort)),
		(error) => error === abort,
	);
	const response = new Response();
	response.json = async () => {
		throw abort;
	};
	await assert.rejects(read(response), (error) => error === abort);
	toastApiError(
		(() => assert.fail("abort should not generate a toast")) as never,
		abort,
	);
});
