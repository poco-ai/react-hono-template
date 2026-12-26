import type { ScheduledJob } from "../compose";
import { logger } from "../lib/logger";
import type { CleanupService } from "../services/cleanup.service";

/**
 * Core cleanup cron: expired invitations plus every handler the features
 * contributed. Formats counts dynamically so trimmed presets never emit
 * `undefined` keys.
 */
export const createCleanupScheduledJob = (
	cleanup: Pick<CleanupService, "cleanup">,
): ScheduledJob => ({
	name: "cleanup",
	run: async () => {
		const counts = await cleanup.cleanup();
		const summary = Object.entries(counts)
			.map(([key, value]) => `${key}=${value}`)
			.join(" ");
		logger.info(summary ? `cleanup ${summary}` : "cleanup complete", {
			component: "cron",
			job: "cleanup",
			counts,
		});
	},
	failureMessage: "[cron] cleanup failed:",
});
