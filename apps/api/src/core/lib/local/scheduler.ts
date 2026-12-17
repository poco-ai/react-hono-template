import { SCHEDULED_INTERVAL_MS, startIntervalLoop } from "../scheduler";

/**
 * Runs a periodic scheduled pass in-process with a non-reentrant guard so slow
 * ticks never overlap, and awaits the active pass on stop.
 */
export const startLocalScheduledLoop = (
	run: () => Promise<void>,
	intervalMs = SCHEDULED_INTERVAL_MS,
): (() => Promise<void>) => startIntervalLoop(run, intervalMs);
