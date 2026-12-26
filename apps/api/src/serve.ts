import { createApp } from "./app";
import {
	detachBackground,
	drainBackground,
	hasInflightBackground,
} from "./core/lib/background";
import { logger } from "./core/lib/logger";
import type { WebhookDeliveryQueueTarget } from "./core/lib/ports/webhooks";
import { platformFromProcess } from "./core/platform/server";
import { FEATURE_MODULES } from "./manifest";

const SHUTDOWN_TIMEOUT_MS = 10_000;

type BunServer = {
	port: number;
	stop: () => void | Promise<void>;
};

export const listen = async () => {
	const rawPort = process.env.PORT?.trim();
	const port = rawPort ? Number(rawPort) : 8787;
	if (!Number.isInteger(port) || port <= 0 || port > 65535) {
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
	logger.info("api server listening", {
		component: "server",
		url: `http://${hostname}:${server.port}`,
	});

	let stopping = false;
	const shutdown = async () => {
		if (stopping) return;
		stopping = true;
		const forceExit = setTimeout(() => {
			logger.error("shutdown timed out; forcing exit", {
				component: "server",
				timeoutMs: SHUTDOWN_TIMEOUT_MS,
			});
			process.exit(1);
		}, SHUTDOWN_TIMEOUT_MS);
		forceExit.unref?.();
		const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;
		const remainingMs = () => Math.max(0, deadline - Date.now());
		try {
			await Promise.all([stopBackground(), Promise.resolve(server.stop())]);
			while (hasInflightBackground() && remainingMs() > 0) {
				await drainBackground(remainingMs());
			}
			await analytics?.shutdown();
			await runtime.close();
		} catch (error) {
			logger.error("shutdown failed", { component: "server", err: error });
			process.exitCode = 1;
		} finally {
			clearTimeout(forceExit);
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
