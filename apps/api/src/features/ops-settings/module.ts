import type { FeatureModule } from "../../core/compose";
import type { FullFeatureContext } from "../../feature-context";
import { createOpsSettingsRoutes } from "./routes";
import { createOpsSettingsService } from "./service";

export const opsSettingsModule = {
	id: "ops-settings",
	platform: (env) => ({
		opsSettingsEnv: {
			OPS_SETTINGS_KEY: env.OPS_SETTINGS_KEY,
			OPS_SETTINGS_PREVIOUS_KEY: env.OPS_SETTINGS_PREVIOUS_KEY,
			OPS_SETTINGS_DISABLED: env.OPS_SETTINGS_DISABLED,
		},
	}),
	register: (ctx) => {
		const opsSettingsService = createOpsSettingsService({
			db: ctx.db,
			audit: ctx.core.auditService,
			cache: ctx.cache,
			env: ctx.opsSettingsEnv,
			deliveryEnabled: ctx.opsAlertsEnv?.OPS_ALERTS_ENABLED === "true",
		});
		return {
			services: { opsSettingsService },
			routes: [
				{
					phase: "admin",
					create: () => createOpsSettingsRoutes(opsSettingsService),
				},
			],
		};
	},
} satisfies FeatureModule<object, FullFeatureContext>;
