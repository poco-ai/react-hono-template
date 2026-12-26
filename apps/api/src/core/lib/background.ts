import type { Context } from "hono";

export type BackgroundFn = (fn: () => Promise<void>) => void;

/** Fire-and-forget for the long-running server, where there is no `waitUntil`. */
export const detachBackground: BackgroundFn = (fn) => {
	fn().catch((err) => console.error("[background] task failed:", err));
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
			console.error("[background] task failed:", err);
			return;
		}
		if (executionCtx) {
			executionCtx.waitUntil(
				promise.catch((err) => console.error("[background] task failed:", err)),
			);
			return;
		}
		promise.catch((err) => console.error("[background] task failed:", err));
	};
