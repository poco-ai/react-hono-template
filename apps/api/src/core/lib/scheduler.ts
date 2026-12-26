import { logger } from "./logger";

/** Matches the Worker cron that runs every 15 minutes. */
export const SCHEDULED_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Runs a periodic task on `intervalMs`, skipping overlapping ticks and awaiting
 * any in-flight pass when the returned stop function is called.
 */
export const startIntervalLoop = (
	run: () => Promise<void>,
	intervalMs = SCHEDULED_INTERVAL_MS,
): (() => Promise<void>) => {
	let stopping = false;
	let activeRun: Promise<void> | undefined;

	const tick = () => {
		if (stopping || activeRun) return;
		activeRun = Promise.resolve()
			.then(run)
			.catch((error) => {
				logger.error("scheduled pass failed", {
					component: "cron",
					err: error,
				});
			})
			.finally(() => {
				activeRun = undefined;
			});
	};

	const timer = setInterval(tick, intervalMs);
	return async () => {
		stopping = true;
		clearInterval(timer);
		await activeRun;
	};
};
