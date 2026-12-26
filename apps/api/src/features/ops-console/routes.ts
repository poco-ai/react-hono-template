import { Hono } from "hono";
import { z } from "zod";
import { hasPermission } from "../../core/lib/access";
import { adminOrgParams, adminUserParams } from "../../core/lib/params";
import { ok } from "../../core/lib/response";
import { validate } from "../../core/lib/validation";
import { requirePermission, type SessionEnv } from "../../core/middleware/auth";
import type { OpsConsoleService } from "./service";

const windowQuery = z.object({ days: z.enum(["7", "28"]).default("7") });
const membersQuery = z.object({
	page: z.coerce.number().int().min(1).max(10000).default(1),
});
const timelineQuery = z.object({
	userId: z.string().min(1).max(200).optional(),
	orgId: z.string().min(1).max(200).optional(),
	cursor: z
		.string()
		.max(300)
		.regex(/^\d{1,15}:[0-3]:.+$/)
		.optional(),
});
const support = requirePermission({ ops: ["support"] });
export const createOpsConsoleRoutes = (service: OpsConsoleService) =>
	new Hono<SessionEnv>()
		.get(
			"/api/admin/ops/overview",
			requirePermission({ ops: ["overview"] }),
			validate(windowQuery, "query"),
			async (c) => {
				c.header("Cache-Control", "private, no-store");
				return ok(
					c,
					await service.overview(c.req.valid("query").days === "28" ? 28 : 7),
				);
			},
		)
		.get(
			"/api/admin/ops/users/:id",
			support,
			validate(adminUserParams, "param"),
			async (c) => {
				c.header("Cache-Control", "private, no-store");
				return ok(c, await service.user(c.req.valid("param").id));
			},
		)
		.get(
			"/api/admin/ops/orgs/:orgId",
			support,
			validate(adminOrgParams, "param"),
			validate(membersQuery, "query"),
			async (c) => {
				c.header("Cache-Control", "private, no-store");
				return ok(
					c,
					await service.org(
						c.req.valid("param").orgId,
						c.req.valid("query").page,
					),
				);
			},
		)
		.get(
			"/api/admin/ops/timeline",
			support,
			validate(timelineQuery, "query"),
			async (c) => {
				c.header("Cache-Control", "private, no-store");
				const { role } = c.get("session").user as { role?: string };
				return ok(
					c,
					await service.timeline(
						c.req.valid("query"),
						hasPermission(role, { ops: ["audit"] }),
					),
				);
			},
		);
