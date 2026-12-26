import {
	ApiErrorCode,
	avatarPresignSchema,
	deleteMediaSchema,
	mediaRegisterSchema,
} from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { sha256Hex } from "../../../core/lib/crypto";
import { mediaParams } from "../../../core/lib/params";
import type { PlanNameSource } from "../../../core/lib/ports/plan";
import type { PlanRateLimiters } from "../../../core/lib/rate-limit";
import { fail } from "../../../core/lib/response";
import { validate } from "../../../core/lib/validation";
import type { SessionEnv } from "../../../core/middleware/auth";
import { type OrgEnv, requireOrgRole } from "../../../core/middleware/org";
import { createMediaController } from "../controllers/media.controller";
import type { MediaService } from "../services/media.service";

const presignAvatarRateLimit = (
	rateLimiters?: PlanRateLimiters,
): MiddlewareHandler<SessionEnv> => {
	return async (c, next) => {
		const limiter = rateLimiters?.free;
		if (!limiter) {
			await next();
			return;
		}
		const userId = c.get("session").user.id;
		const key = await sha256Hex(`media:avatar:${userId}`);
		const { success } = await limiter.limit({ key });
		if (!success) {
			c.header("Retry-After", "60");
			return fail(
				c,
				ApiErrorCode.RATE_LIMITED,
				"Too many upload requests. Please try again shortly.",
				429,
			);
		}
		await next();
	};
};

const presignOrgLogoRateLimit = (
	rateLimiters?: PlanRateLimiters,
	plans?: PlanNameSource,
): MiddlewareHandler<SessionEnv & OrgEnv> => {
	return async (c, next) => {
		if (!rateLimiters) {
			await next();
			return;
		}
		const userId = c.get("session").user.id;
		const orgId = c.get("orgMember").orgId;
		const plan = plans ? await plans.getPlanForOrg(orgId) : "free";
		const limiter = plan === "pro" ? rateLimiters.pro : rateLimiters.free;
		if (!limiter) {
			await next();
			return;
		}
		const key = await sha256Hex(`media:logo:${orgId}:${userId}`);
		const { success } = await limiter.limit({ key });
		if (!success) {
			c.header("Retry-After", "60");
			return fail(
				c,
				ApiErrorCode.RATE_LIMITED,
				"Too many upload requests. Please try again shortly.",
				429,
			);
		}
		await next();
	};
};

export const createMediaRoutes = (service: MediaService) => {
	const media = createMediaController(service);
	return new Hono().get(
		"/api/media/:assetId",
		validate(mediaParams, "param"),
		(c) => media.get(c),
	);
};

export const createMeMediaRoutes = (
	service: MediaService,
	rateLimiters?: PlanRateLimiters,
) => {
	const media = createMediaController(service);
	return new Hono<SessionEnv>()
		.post(
			"/api/me/avatar/presign",
			presignAvatarRateLimit(rateLimiters),
			validate(avatarPresignSchema, "json"),
			(c) => media.presignAvatar(c, c.req.valid("json")),
		)
		.post("/api/me/avatar", validate(mediaRegisterSchema, "json"), (c) =>
			media.registerAvatar(c, c.req.valid("json")),
		)
		.delete("/api/me/avatar", validate(deleteMediaSchema, "json"), (c) =>
			media.deleteAvatar(c, c.req.valid("json")),
		);
};

export const createOrgLogoRoutes = (
	service: MediaService,
	rateLimiters?: PlanRateLimiters,
	plans?: PlanNameSource,
) => {
	const media = createMediaController(service);
	return new Hono<SessionEnv & OrgEnv>()
		.post(
			"/api/orgs/:orgId/logo/presign",
			requireOrgRole("owner", "admin"),
			presignOrgLogoRateLimit(rateLimiters, plans),
			validate(avatarPresignSchema, "json"),
			(c) => media.presignOrgLogo(c, c.req.valid("json")),
		)
		.post(
			"/api/orgs/:orgId/logo",
			requireOrgRole("owner", "admin"),
			validate(mediaRegisterSchema, "json"),
			(c) => media.registerOrgLogo(c, c.req.valid("json")),
		)
		.delete(
			"/api/orgs/:orgId/logo",
			requireOrgRole("owner", "admin"),
			validate(deleteMediaSchema, "json"),
			(c) => media.deleteOrgLogo(c, c.req.valid("json")),
		);
};
