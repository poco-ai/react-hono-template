import type { AdminOrgListQuery } from "@workspace/shared";
import type { Context } from "hono";
import type { AdminOrgParams, ParamContext } from "../lib/params";
import { ok } from "../lib/response";
import type { SessionEnv } from "../middleware/auth";
import type { AdminOrgService } from "../services/admin-org.service";
import type { AuditService } from "../services/audit.service";

type Env = SessionEnv;

export const createAdminOrgController = (
	service: AdminOrgService,
	audit?: Pick<AuditService, "record">,
) => ({
	list: async (c: Context<Env>, query: AdminOrgListQuery) =>
		ok(c, await service.listOrgs(query)),

	freeze: async (c: ParamContext<AdminOrgParams, Env>) => {
		const orgId = c.req.valid("param").orgId;
		const result = await service.freeze(orgId);
		await audit?.record({
			orgId,
			actorType: "user",
			actorId: c.get("session").user.id,
			action: "admin.org.frozen",
			targetType: "organization",
			targetId: orgId,
			after: { frozen: true },
		});
		return ok(c, result);
	},

	unfreeze: async (c: ParamContext<AdminOrgParams, Env>) => {
		const orgId = c.req.valid("param").orgId;
		const result = await service.unfreeze(orgId);
		await audit?.record({
			orgId,
			actorType: "user",
			actorId: c.get("session").user.id,
			action: "admin.org.unfrozen",
			targetType: "organization",
			targetId: orgId,
			after: { frozen: false },
		});
		return ok(c, result);
	},

	stats: async (c: Context<Env>) => ok(c, await service.stats()),
});
