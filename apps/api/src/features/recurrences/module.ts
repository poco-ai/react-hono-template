import type { FeatureModule, ScheduledJob } from "../../core/compose";
import { logger } from "../../core/lib/logger";
import type { WebhooksFeaturePort } from "../../core/lib/ports/feature-services";
import type { IssuesContribution } from "../issues/module";
import type { LabelsContribution } from "../labels/module";
import type { NotificationsContribution } from "../notifications/module";
import type { ProjectsContribution } from "../projects/module";
import type { StatusesContribution } from "../statuses/module";
import { createRecurrenceDao } from "./dao/recurrence.dao";
import { createRecurrencesRoutes } from "./routes/recurrences";
import { createRecurrenceService } from "./services/recurrence.service";

export type RecurrencesDaos = {
	recurrenceDao: ReturnType<typeof createRecurrenceDao>;
};

/**
 * Issue recurrences: scheduled re-creation of issues. Owns the second cron
 * job (processDue) with its historical log format.
 */
export const createRecurrenceScheduledJob = (
	recurrences: Pick<ReturnType<typeof createRecurrenceService>, "processDue">,
): ScheduledJob => ({
	name: "recurrences",
	run: async (now, background) => {
		const counts = await recurrences.processDue(now, background);
		logger.info(
			`recurrences created=${counts.created} skipped=${counts.skipped} failed=${counts.failed}`,
			{ component: "cron", job: "recurrences", counts },
		);
	},
	failureMessage: "[cron] recurrence processing failed:",
});

export const recurrencesModule = {
	id: "recurrences",
	createDaos: ({ db }) => ({ recurrenceDao: createRecurrenceDao(db) }),
	register: (ctx) => {
		const recurrenceService = createRecurrenceService({
			recurrenceDao: ctx.daos.recurrenceDao,
			issueDao: ctx.features.daos<IssuesContribution>("issues").issueDao,
			projectDao:
				ctx.features.daos<ProjectsContribution>("projects").projectDao,
			labelDao: ctx.features.daos<LabelsContribution>("labels").labelDao,
			memberDao: ctx.daos.memberDao,
			statusService:
				ctx.features.get<StatusesContribution>("statuses").services
					.statusService,
			notifications:
				ctx.features.get<NotificationsContribution>("notifications").services
					.notificationService,
			webhooks:
				ctx.features.find<WebhooksFeaturePort>("webhooks")?.services
					.webhookDeliveryService,
		});
		return {
			services: { recurrenceService },
			routes: [
				{
					phase: "org",
					create: () => createRecurrencesRoutes(recurrenceService),
				},
			],
			scheduledJobs: [createRecurrenceScheduledJob(recurrenceService)],
		};
	},
} satisfies FeatureModule<RecurrencesDaos>;

export type RecurrencesContribution = ReturnType<
	typeof recurrencesModule.register
> & { daos: RecurrencesDaos };
