import { createApp } from "./app";
import { detachBackground } from "./core/lib/background";
import type { WebhookDeliveryQueueTarget } from "./core/lib/ports/webhooks";
import { platformFromProcess } from "./core/platform/server";
import { FEATURE_MODULES } from "./manifest";

type BunServer = {
	port: number;
	stop: () => void | Promise<void>;
};

export const listen = async () => {
	const rawPort = process.env.PORT?.trim();
	const port = rawPort ? Number(rawPort) : 8787;
	if (!Number.isInteger(port) || port <= 0) {
		throw new Error(`Invalid PORT "${process.env.PORT}"`);
	}
	const hostname = process.env.HOST?.trim() || "0.0.0.0";

	const runtime = platformFromProcess(process.env, FEATURE_MODULES);
	let server: BunServer;
	let stopBackground: () => Promise<void>;
	let analytics: ReturnType<typeof createApp>["analytics"] | undefined;
	try {
		const created = createApp(runtime.platform);
		const { app, dependencies, runScheduled } = created;
		analytics = created.analytics;
		const webhookDelivery = (
			dependencies.services as {
				webhookDeliveryService?: WebhookDeliveryQueueTarget;
			}
		).webhookDeliveryService;
		server = (
			globalThis as unknown as {
				Bun: {
					serve: (options: {
						port: number;
						hostname: string;
						fetch: typeof app.fetch;
					}) => BunServer;
				};
			}
		).Bun.serve({
			port,
			hostname,
			fetch: app.fetch,
		});
		stopBackground = runtime.startBackground({
			webhookDelivery,
			runScheduled: () => runScheduled(detachBackground),
		});
	} catch (error) {
		await analytics?.shutdown().catch(() => {});
		await runtime.close().catch(() => {});
		throw error;
	}
	console.log(`[api] listening on http://${hostname}:${server.port}`);

	let stopping = false;
	const shutdown = async () => {
		if (stopping) return;
		stopping = true;
		try {
			await Promise.all([stopBackground(), Promise.resolve(server.stop())]);
			await analytics?.shutdown();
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
