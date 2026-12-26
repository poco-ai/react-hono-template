import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ApiErrorCode, ERROR_STATUS } from "../src/api-error";

test("every ApiErrorCode maps to a valid HTTP status in ERROR_STATUS", () => {
	const codes = Object.keys(ApiErrorCode) as ApiErrorCode[];
	assert.ok(codes.length > 0);
	for (const code of codes) {
		assert.equal(ApiErrorCode[code], code);
		const status = ERROR_STATUS[code];
		assert.equal(typeof status, "number", `missing status for ${code}`);
		assert.ok(
			status >= 400 && status <= 599,
			`unexpected HTTP status ${status} for ${code}`,
		);
		const error = new ApiError(code, `boom:${code}`);
		assert.equal(error.name, "ApiError");
		assert.equal(error.code, code);
		assert.equal(error.status, status);
		assert.equal(error.message, `boom:${code}`);
		assert.ok(error instanceof Error);
	}
});

test("ApiError allows an explicit status override", () => {
	const error = new ApiError(ApiErrorCode.CONFLICT, "custom status", 422);
	assert.equal(error.status, 422);
	assert.equal(error.code, ApiErrorCode.CONFLICT);
});
