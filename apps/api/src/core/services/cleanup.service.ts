import type { MemberDao } from "../dao/member.dao";
import { logger } from "../lib/logger";
import type { CleanupHandler } from "../lib/ports/cleanup";

/**
 * Core cleanup: expired invitations plus whatever handlers the assembled
 * features register (webhook delivery sweeping, AI conversation retention,
 * notification retention, storage object reclamation). Handlers own their
 * feature's dao/storage access — core only sequences them in isolation and
 * merges their counts so one failing handler never blocks the rest.
 */
export const createCleanupService = ({
	memberDao,
	handlers = [],
}: {
	memberDao: Pick<MemberDao, "deleteExpiredPending"> & {
		deleteExpiredAuthRecords?: MemberDao["deleteExpiredAuthRecords"];
	};
	/** Feature cleanup contributions; counts merge into the cron log. */
	handlers?: CleanupHandler[];
}) => {
	return {
		cleanup: async (now = new Date()) => {
			const counts: Record<string, number> = { expiredInvitations: 0 };
			try {
				counts.expiredInvitations = await memberDao.deleteExpiredPending(now);
			} catch (error) {
				logger.error("expiredInvitations cleanup failed", {
					component: "cleanup",
					err: error,
				});
			}
			if (memberDao.deleteExpiredAuthRecords) {
				counts.expiredSessions = 0;
				counts.expiredVerifications = 0;
				try {
					Object.assign(counts, await memberDao.deleteExpiredAuthRecords(now));
				} catch (error) {
					logger.error("expiredAuthRecords cleanup failed", {
						component: "cleanup",
						err: error,
					});
				}
			}
			for (const handler of handlers) {
				try {
					Object.assign(counts, await handler(now));
				} catch (error) {
					logger.error("cleanup handler failed", {
						component: "cleanup",
						err: error,
					});
				}
			}
			return counts;
		},
	};
};

export type CleanupService = ReturnType<typeof createCleanupService>;
