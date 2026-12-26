import { Hono } from "hono";
import { ok } from "../../core/lib/response";
import { validate } from "../../core/lib/validation";
import { requirePermission, type SessionEnv } from "../../core/middleware/auth";
import { checkSchema, type OpsSettingsService, updateSchema } from "./service";

const path = "/api/admin/ops/settings";
export const createOpsSettingsRoutes = (service: OpsSettingsService) => {
	const permission = requirePermission({ ops: ["settings"] });
	return new Hono<SessionEnv>()
		.get(path, permission, async (c) => ok(c, await service.list()))
		.post(
			"/api/admin/ops/settings/check",
			permission,
			validate(checkSchema, "json"),
			async (c) =>
				ok(
					c,
					await service.check(c.get("session").user.id, c.req.valid("json")),
				),
		)
		.put(path, permission, validate(updateSchema, "json"), async (c) =>
			ok(
				c,
				await service.update(c.get("session").user.id, c.req.valid("json")),
			),
		);
};
