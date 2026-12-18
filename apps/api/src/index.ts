import { env } from "cloudflare:workers";
import { createApp } from "./app";
import { platformFromBindings } from "./core/platform/cloudflare";
import { FEATURE_MODULES } from "./manifest";
import { dispatchQueueConsumers } from "./queue";

const { app, analytics, queueConsumers, runScheduled } = createApp(
	platformFromBindings(env, FEATURE_MODULES),
);

export default {
	fetch: app.fetch,
	queue: async (
		batch: MessageBatch<{ deliveryId: string }>,
		_env: Env,
		ctx: ExecutionContext,
	) => {
		try {
			await dispatchQueueConsumers(queueConsumers, batch);
		} finally {
			if (analytics.enabled) {
				ctx.waitUntil(analytics.flush());
			}
		}
	},
	scheduled: (
		_controller: ScheduledController,
		_env: Env,
		ctx: ExecutionContext,
	) => runScheduled((task) => ctx.waitUntil(task())),
};
