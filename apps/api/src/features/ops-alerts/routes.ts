import { ApiError, ApiErrorCode } from "@workspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { backgroundFromContext } from "../../core/lib/background";
import { fail, ok } from "../../core/lib/response";
import { validate } from "../../core/lib/validation";
import { requirePermission, type SessionEnv } from "../../core/middleware/auth";
import { alertActions, channels, rules } from "./model";
import type { OpsAlertsService } from "./service";

const channel = z.enum(channels);
const id = z.string().uuid();
const manage = requirePermission({ ops: ["manage-alerts"] });

export const createOpsAlertsRoutes = (service: OpsAlertsService) =>
	new Hono<SessionEnv>()
		.get(
			"/api/admin/alerts",
			requirePermission({ ops: ["alerts"] }),
			validate(
				z.object({
					filter: z.enum(["all", "active", "mine", "resolved"]),
					page: z.string().regex(/^[1-9]\d{0,4}$/),
				}),
				"query",
			),
			async (c) => {
				const { filter, page } = c.req.valid("query");
				c.header("Cache-Control", "private, no-store");
				return ok(
					c,
					await service.overview(
						c.get("session").user.id,
						filter,
						Number(page),
					),
				);
			},
		)
		.post(
			"/api/admin/alerts/action",
			manage,
			validate(z.object({ id, action: z.enum(alertActions) }), "json"),
			async (c) => {
				const { id, action } = c.req.valid("json");
				await service.change(
					c.get("session").user.id,
					id,
					action,
					backgroundFromContext(c),
				);
				return ok(c, null);
			},
		)
		.put(
			"/api/admin/alerts/rule",
			manage,
			validate(
				z.object({
					rule: z.enum(rules),
					enabled: z.boolean(),
					targets: z
						.array(channel)
						.max(channels.length)
						.refine((list) => new Set(list).size === list.length),
				}),
				"json",
			),
			async (c) => {
				await service.changeRule(c.get("session").user.id, c.req.valid("json"));
				return ok(c, null);
			},
		)
		.post(
			"/api/admin/alerts/test",
			manage,
			validate(z.object({ channel }), "json"),
			async (c) =>
				ok(
					c,
					await service.test(
						c.get("session").user.id,
						c.req.valid("json").channel,
					),
				),
		)
		.post(
			"/api/admin/alerts/retry",
			manage,
			validate(z.object({ id }), "json"),
			async (c) => {
				await service.retry(
					c.get("session").user.id,
					c.req.valid("json").id,
					backgroundFromContext(c),
				);
				return ok(c, null);
			},
		);

// Private relay endpoint. Do not put a token in the target URL, which can
// appear in proxy access logs. Require an authenticated relay if needed.
export const createOpsAlertIngress = (service: OpsAlertsService) =>
	new Hono().post(
		"/api/ops/alerts/posthog",
		async (c, next) => {
			if (!(await service.authorize(c.req.header("authorization") ?? "")))
				throw new ApiError(ApiErrorCode.UNAUTHORIZED, "Unauthorized");
			await next();
		},
		bodyLimit({
			maxSize: 64 * 1024,
			onError: (c) =>
				fail(c, ApiErrorCode.FILE_TOO_LARGE, "Request body too large", 413),
		}),
		async (c) => {
			const body: unknown = await c.req.json().catch(() => null);
			await service.ingest(body, backgroundFromContext(c));
			return ok(c, null, 202);
		},
	);
