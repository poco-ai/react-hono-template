import type { UpdateRuntimeConfigInput } from "@workspace/shared";
import type { Context } from "hono";
import { ok } from "../lib/response";
import type { SessionEnv } from "../middleware/auth";
import type { AuditService } from "../services/audit.service";
import type { ConfigService } from "../services/config.service";

export const createConfigController = (
	service: ConfigService,
	audit?: Pick<AuditService, "record">,
) => ({
	get: async (c: Context) => {
		c.header("Cache-Control", "public, max-age=60");
		return ok(c, await service.getConfig());
	},

	update: async (c: Context<SessionEnv>, input: UpdateRuntimeConfigInput) => {
		const before = await service.getConfig();
		const updated = await service.updateConfig(input);
		await audit?.record({
			orgId: null,
			actorType: "user",
			actorId: c.get("session")?.user.id ?? null,
			action: "config.updated",
			targetType: "runtime_config",
			targetId: "global",
			before,
			after: updated,
		});
		return ok(c, updated);
	},
});
