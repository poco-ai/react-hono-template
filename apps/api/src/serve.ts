import { createApp } from "./app";
import { detachBackground } from "./core/lib/background";
import type { WebhookDeliveryQueueTarget } from "./core/lib/ports/webhooks";
import { platformFromProcess } from "./core/platform/server";
import { FEATURE_MODULES } from "./manifest";

export const listen = async () => {
	const runtime = platformFromProcess(process.env, FEATURE_MODULES);
	const { app, dependencies, runScheduled } = createApp(runtime.platform);
	const webhookDelivery = (
		dependencies.services as {
			webhookDeliveryService?: WebhookDeliveryQueueTarget;
		}
	).webhookDeliveryService;
	const stopBackground = runtime.startBackground({
		webhookDelivery,
		runScheduled: () => runScheduled(detachBackground),
	});
	const rawPort = process.env.PORT?.trim();
	const port = rawPort ? Number(rawPort) : 8787;
	if (!Number.isInteger(port) || port <= 0) {
		throw new Error(`Invalid PORT "${process.env.PORT}"`);
	}
	const hostname = process.env.HOST?.trim() || "0.0.0.0";
	const server = (
		globalThis as unknown as {
			Bun: {
				serve: (options: {
					port: number;
					hostname: string;
					fetch: typeof app.fetch;
				}) => { port: number; stop: () => void };
			};
		}
	).Bun.serve({
		port,
		hostname,
		fetch: app.fetch,
	});
	console.log(`[api] listening on http://${hostname}:${server.port}`);

	let stopping = false;
	const shutdown = async () => {
		if (stopping) return;
		stopping = true;
		try {
			const bgDrained = stopBackground();
			server.stop();
			await bgDrained;
			await runtime.close();
		} catch (error) {
			console.error("[api] shutdown failed:", error);
			process.exitCode = 1;
		} finally {
			process.exit();
		}
	};
	process.on("SIGINT", () => {
		void shutdown();
	});
	process.on("SIGTERM", () => {
		void shutdown();
	});
};
