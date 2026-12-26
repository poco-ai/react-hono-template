import type { FeatureModule } from "../../core/compose";
import { createOpsConsoleRoutes } from "./routes";
import { type ConsoleSources, createOpsConsoleService } from "./service";

export const opsConsoleModule = {
	id: "ops-console",
	register: (ctx) => {
		const billing = ctx.features.find<{
			services: { billingService: { getBilling: ConsoleSources["billing"] } };
		}>("billing");
		const ai = ctx.features.findDaos<{
			daos: { aiUsageDao: { sumBetween: ConsoleSources["usage"] } };
		}>("ai");
		const opsConsoleService = createOpsConsoleService({
			db: ctx.db,
			daos: ctx.daos,
			remote: ctx.billingMode?.mode === "remote",
			billing: billing?.services.billingService.getBilling,
			usage: ai?.aiUsageDao.sumBetween,
		});
		return {
			services: { opsConsoleService },
			routes: [
				{
					phase: "admin",
					create: () => createOpsConsoleRoutes(opsConsoleService),
				},
			],
		};
	},
} satisfies FeatureModule;
