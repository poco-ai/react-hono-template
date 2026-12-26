import type { Context } from "hono";
import { logger } from "./logger";

export type BackgroundFn = (fn: () => Promise<void>) => void;

const inflight = new Set<Promise<void>>();

const track = (promise: Promise<void>): Promise<void> => {
	const guarded = promise
		.catch((err) => {
			logger.error("background task failed", { component: "background", err });
		})
		.finally(() => {
			inflight.delete(guarded);
		});
	inflight.add(guarded);
	return guarded;
};

/** Fire-and-forget for the long-running server, tracked for graceful shutdown. */
export const detachBackground: BackgroundFn = (fn) => {
	try {
		void track(fn());
	} catch (err) {
		logger.error("background task failed", { component: "background", err });
	}
};

/** Whether any tracked background tasks are currently in flight. */
export const hasInflightBackground = (): boolean => inflight.size > 0;

/** Waits for tracked background tasks up to `timeoutMs`. */
export const drainBackground = async (timeoutMs = 10_000): Promise<void> => {
	if (inflight.size === 0) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			Promise.allSettled([...inflight]),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
};

export const backgroundFromContext =
	(c: Context): BackgroundFn =>
	(fn) => {
		let executionCtx: {
			waitUntil: (promise: Promise<unknown>) => void;
		} | null = null;
		try {
			executionCtx = c.executionCtx;
		} catch {
			executionCtx = null;
		}
		let promise: Promise<void>;
		try {
			promise = fn();
		} catch (err) {
			logger.error("background task failed", { component: "background", err });
			return;
		}
		const guarded = track(promise);
		if (executionCtx) {
			executionCtx.waitUntil(guarded);
		}
	};
