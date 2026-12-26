import type { FeatureModule } from "../../core/compose";
import type { FullFeatureContext } from "../../feature-context";
import { createSupportViewRoutes } from "./routes";
import { createSupportViewService } from "./service";

export const supportViewModule = {
	id: "support-view",
	platform: (env) => ({
		supportViewEnv: { SUPPORT_VIEW_ENABLED: env.SUPPORT_VIEW_ENABLED },
	}),
	register: (ctx) => {
		const supportViewService = createSupportViewService({
			db: ctx.db,
			audit: ctx.core.auditService,
			plans: ctx.core.planService,
			countMembers: ctx.daos.memberDao.countByOrg,
			enabled: ctx.supportViewEnv?.SUPPORT_VIEW_ENABLED === "true",
		});
		return {
			services: { supportViewService },
			routes: [
				{
					phase: "admin",
					create: () => createSupportViewRoutes(supportViewService),
				},
			],
			cleanupHandlers: [supportViewService.cleanup],
		};
	},
} satisfies FeatureModule<object, FullFeatureContext>;
