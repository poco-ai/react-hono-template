import { ApiErrorCode } from "@workspace/shared";
import { createMiddleware } from "hono/factory";
import type { Auth } from "../../core/lib/auth";
import { patchRequestMeta } from "../../core/lib/request-context";
import { fail } from "../../core/lib/response";
import type { SessionEnv } from "../../core/middleware/auth";
import { SUPPORT_PATH } from "./routes";
import type { SupportViewService } from "./service";

const reads = new Set([
	SUPPORT_PATH,
	"/api/auth/get-session",
	"/api/config",
	"/api/bootstrap",
	"/api/oauth/providers",
	"/api/captcha/config",
]);

// Guard the parent app, including Better Auth and alternate API entrypoints.
// The DB lock is tied to the signed admin session and survives a page reload.
export const supportGuard = (service: SupportViewService, auth: Auth) =>
	createMiddleware<SessionEnv>(async (c, next) => {
		const { method, path } = c.req;
		if (
			!service.enabled ||
			!c.req.header("cookie") ||
			method === "OPTIONS" ||
			(method === "GET" && reads.has(path)) ||
			(method === "DELETE" && path === SUPPORT_PATH)
		)
			return next();
		const identity = await auth.api.getSession({
			headers: c.req.raw.headers,
			query: { disableCookieCache: true },
		});
		if (!identity) return next();
		c.set("session", identity);
		if (method === "POST" && path === "/api/auth/sign-out") {
			await service.exit(identity);
			return next();
		}
		if (await service.blocked(identity)) {
			patchRequestMeta({ supportBlocked: true });
			return fail(
				c,
				ApiErrorCode.FORBIDDEN,
				"Read-only support view. Exit before continuing.",
				403,
			);
		}
		return next();
	});
