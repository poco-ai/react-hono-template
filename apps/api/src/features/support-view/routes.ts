import { Hono } from "hono";
import { ok } from "../../core/lib/response";
import { validate } from "../../core/lib/validation";
import { requirePermission, type SessionEnv } from "../../core/middleware/auth";
import { type SupportViewService, startSchema } from "./service";

export const SUPPORT_PATH = "/api/admin/ops/view-as";
export const createSupportViewRoutes = (service: SupportViewService) => {
	const access = requirePermission({ ops: ["view-as"] });
	return new Hono<SessionEnv>()
		.get(SUPPORT_PATH, access, async (c) =>
			ok(c, await service.get(c.get("session"))),
		)
		.post(SUPPORT_PATH, access, validate(startSchema, "json"), async (c) =>
			ok(c, await service.start(c.get("session"), c.req.valid("json"))),
		)
		.delete(SUPPORT_PATH, async (c) =>
			ok(c, await service.exit(c.get("session"))),
		);
};
