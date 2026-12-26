import { ApiError, ApiErrorCode } from "@workspace/shared";
import { createMiddleware } from "hono/factory";
import { hasPermission, type Permission } from "../lib/access";
import type { Auth, SessionData } from "../lib/auth";
import { patchRequestMeta } from "../lib/request-context";

export type SessionEnv = {
	Variables: {
		session: SessionData;
	};
};

export const requireAuth = (auth: Auth) =>
	createMiddleware<SessionEnv>(async (c, next) => {
		// A parent session guard may have already verified these request headers.
		const session =
			c.get("session") ??
			(await auth.api.getSession({
				headers: c.req.raw.headers,
			}));
		if (!session) {
			throw new ApiError(ApiErrorCode.UNAUTHORIZED, "Authentication required");
		}
		c.set("session", session);
		patchRequestMeta({ userId: session.user.id, authMethod: "session" });
		await next();
	});

export const requirePermission = (permission: Permission) =>
	createMiddleware<SessionEnv>(async (c, next) => {
		const session = c.get("session");
		// The admin plugin adds `role` to the user, but better-auth's plugin
		// inference loses it once a plugin with a generic option type (the MCP
		// OAuth provider) is registered. Keep the runtime contract explicit.
		const role = (session?.user as { role?: string } | undefined)?.role;
		if (!role || !hasPermission(role, permission)) {
			throw new ApiError(
				ApiErrorCode.FORBIDDEN,
				"You do not have permission to perform this action",
			);
		}
		await next();
	});
