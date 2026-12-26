import type { Context } from "hono";
import { ok } from "../../../core/lib/response";
import type { SessionEnv } from "../../../core/middleware/auth";
import type { OrgEnv } from "../../../core/middleware/org";
import type { BillingService } from "../services/billing.service";

type Env = SessionEnv & OrgEnv;

export const createBillingController = (service: BillingService) => ({
	get: async (c: Context<Env>) =>
		ok(c, await service.getBilling(c.get("orgMember").orgId)),

	checkout: async (c: Context<Env>) => {
		const orgId = c.get("orgMember").orgId;
		return ok(
			c,
			await service.createCheckout(
				orgId,
				c.req.header("origin") ?? "",
				c.get("session").user.id,
			),
		);
	},

	portal: async (c: Context<Env>) => {
		const orgId = c.get("orgMember").orgId;
		return ok(
			c,
			await service.createPortal(
				orgId,
				c.req.header("origin") ?? "",
				c.get("session").user.id,
			),
		);
	},
});
