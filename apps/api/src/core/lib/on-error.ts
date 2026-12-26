import { ApiError, ApiErrorCode } from "@workspace/shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { matchedRoutes } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { logger } from "./logger";
import type { AnalyticsPort } from "./ports/analytics";
import { fail } from "./response";
import { formatZodError } from "./validation";

const httpExceptionCode = (status: number): ApiErrorCode => {
	switch (status) {
		case 400:
			return ApiErrorCode.INVALID_PARAM;
		case 401:
			return ApiErrorCode.UNAUTHORIZED;
		case 403:
			return ApiErrorCode.FORBIDDEN;
		case 404:
			return ApiErrorCode.NOT_FOUND;
		case 409:
			return ApiErrorCode.CONFLICT;
		case 413:
			return ApiErrorCode.FILE_TOO_LARGE;
		case 415:
			return ApiErrorCode.UNSUPPORTED_MEDIA_TYPE;
		case 429:
			return ApiErrorCode.RATE_LIMITED;
		case 503:
		case 504:
			return ApiErrorCode.SERVICE_UNAVAILABLE;
		default:
			return status >= 500
				? ApiErrorCode.INTERNAL_ERROR
				: ApiErrorCode.INVALID_PARAM;
	}
};

/**
 * Returns the deepest matched route template (avoiding Hono 5's `routePath(c)`
 * restoration to `"/*"` inside outer middleware `.finally()` blocks). Never
 * falls back to raw `c.req.path` so high-cardinality IDs and PII cannot leak.
 */
export const matchedRoutePath = (c: Context): string => {
	try {
		return matchedRoutes(c).at(-1)?.path ?? "/";
	} catch {
		return "/";
	}
};

/**
 * Shared error mapping for every Hono surface — the main API (`routes.ts`),
 * the public v1 API, internal billing, and the top-level app (`app.ts`).
 * `ApiError`s keep their code and registry status; stray `ZodError`s become
 * 400 VALIDATION; `HTTPException`s preserve their HTTP status (and 4xx errors
 * skip unhandled exception reporting); anything else is logged and answered
 * with a generic 500 that never leaks internals.
 */
export const createErrorHandler =
	(label: string, analytics?: AnalyticsPort) => (err: unknown, c: Context) => {
		if (err instanceof ApiError) {
			return fail(c, err.code, err.message, err.status as ContentfulStatusCode);
		}
		if (err instanceof z.ZodError) {
			return fail(c, ApiErrorCode.VALIDATION, formatZodError(err), 400);
		}
		if (err instanceof HTTPException) {
			const status = err.status as ContentfulStatusCode;
			const code = httpExceptionCode(err.status);
			if (err.status >= 500) {
				logger.error("http exception", {
					surface: label,
					method: c.req.method,
					route: matchedRoutePath(c),
					status: err.status,
					err,
				});
				analytics?.captureException({
					error: err,
					properties: {
						error_surface: label,
						method: c.req.method,
						path: matchedRoutePath(c),
						status: err.status,
					},
				});
				const message =
					err.status === 504 ? "Request timed out" : "Internal Server Error";
				return fail(c, code, message, status);
			}
			return fail(c, code, err.message || "Request rejected", status);
		}
		const route = matchedRoutePath(c);
		logger.error("unhandled error", {
			surface: label,
			method: c.req.method,
			route,
			err,
		});
		analytics?.captureException({
			error: err,
			properties: {
				error_surface: label,
				method: c.req.method,
				path: route,
			},
		});
		return fail(c, ApiErrorCode.INTERNAL_ERROR, "Internal Server Error", 500);
	};
