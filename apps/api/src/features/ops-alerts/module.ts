import type { FeatureModule } from "../../core/compose";
import type { OpsChannelResolver } from "../../core/lib/ports/ops";
import type { FullFeatureContext } from "../../feature-context";
import { createAlertConfig } from "./config";
import { createOpsAlertIngress, createOpsAlertsRoutes } from "./routes";
import { createOpsAlertsService } from "./service";

export const opsAlertsModule = {
	id: "ops-alerts",
	platform: (env) => ({
		opsAlertsEnv: {
			OPS_ALERTS_ENABLED: env.OPS_ALERTS_ENABLED,
			OPS_ALERTS_ENV: env.OPS_ALERTS_ENV,
			OPS_ALERTS_TIMEZONE: env.OPS_ALERTS_TIMEZONE,
			OPS_ALERTS_POSTHOG_TOKEN: env.OPS_ALERTS_POSTHOG_TOKEN,
			OPS_ALERTS_POSTHOG_IDS: env.OPS_ALERTS_POSTHOG_IDS,
			OPS_ALERTS_FEISHU_URL: env.OPS_ALERTS_FEISHU_URL,
			OPS_ALERTS_FEISHU_SECRET: env.OPS_ALERTS_FEISHU_SECRET,
			OPS_ALERTS_WECOM_URL: env.OPS_ALERTS_WECOM_URL,
			OPS_ALERTS_DISCORD_URL: env.OPS_ALERTS_DISCORD_URL,
			OPS_ALERTS_TELEGRAM_TOKEN: env.OPS_ALERTS_TELEGRAM_TOKEN,
			OPS_ALERTS_TELEGRAM_CHAT_ID: env.OPS_ALERTS_TELEGRAM_CHAT_ID,
		},
	}),
	register: (ctx) => {
		const settings = ctx.features.find<{
			services: { opsSettingsService: OpsChannelResolver };
		}>("ops-settings")?.services.opsSettingsService;
		const webhooks = ctx.features.findDaos<{
			daos: {
				webhookDeliveryDao: {
					countStalled: (since: Date, before: Date) => Promise<number>;
				};
			};
		}>("webhooks");
		const opsAlertsService = createOpsAlertsService({
			db: ctx.db,
			audit: ctx.core.auditService,
			config: createAlertConfig(ctx.opsAlertsEnv ?? {}, settings),
			appWebUrl: ctx.appWebUrl,
			countStalled: webhooks?.webhookDeliveryDao.countStalled,
		});
		return {
			services: { opsAlertsService },
			routes: [
				{
					phase: "public",
					create: () => createOpsAlertIngress(opsAlertsService),
				},
				{
					phase: "admin",
					create: () => createOpsAlertsRoutes(opsAlertsService),
				},
			],
			scheduledJobs: [
				{
					name: "ops-alerts",
					run: opsAlertsService.run,
					failureMessage: "[cron] operations alerts failed:",
				},
			],
			cleanupHandlers: [opsAlertsService.cleanup],
		};
	},
} satisfies FeatureModule<object, FullFeatureContext>;
