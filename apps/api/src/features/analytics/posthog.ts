import { PostHog } from "posthog-node";
import { logger } from "../../core/lib/logger";
import {
	type AnalyticsCaptureInput,
	type AnalyticsExceptionInput,
	type AnalyticsFlagOptions,
	type AnalyticsGroupIdentifyInput,
	type AnalyticsIdentifyInput,
	type AnalyticsPort,
	noopAnalytics,
} from "../../core/lib/ports/analytics";
import { currentRequestMeta } from "../../core/lib/request-context";
import type { AnalyticsConfig } from "./config";

/**
 * Structural subset of `posthog-node`'s `PostHog` client so unit tests can
 * inject a fake without touching the network.
 */
export type PostHogClientLike = {
	capture: (payload: {
		distinctId: string;
		event: string;
		properties?: Record<string, unknown>;
		groups?: Record<string, string>;
		sendFeatureFlags?: boolean;
	}) => void;
	identify: (payload: {
		distinctId: string;
		properties?: Record<string, unknown>;
	}) => void;
	groupIdentify: (payload: {
		groupType: string;
		groupKey: string;
		properties?: Record<string, unknown>;
		distinctId?: string;
	}) => void;
	captureException: (
		error: unknown,
		distinctId?: string,
		additionalProperties?: Record<string, unknown>,
	) => void;
	isFeatureEnabled: (
		key: string,
		distinctId: string,
		options?: AnalyticsFlagOptions,
	) => Promise<boolean | undefined>;
	getFeatureFlag: (
		key: string,
		distinctId: string,
		options?: AnalyticsFlagOptions,
	) => Promise<boolean | string | undefined>;
	getAllFlags: (
		distinctId: string,
		options?: AnalyticsFlagOptions,
	) => Promise<Record<string, boolean | string>>;
	flush: () => Promise<void>;
	shutdown: () => Promise<void>;
};

const enrichWithRequestMeta = (
	properties?: Record<string, unknown>,
): Record<string, unknown> => {
	const meta = currentRequestMeta();
	if (!meta) return properties ?? {};
	return {
		request_id: meta.requestId,
		...(meta.ipAddress ? { $ip: meta.ipAddress } : {}),
		...(meta.userAgent ? { user_agent: meta.userAgent } : {}),
		...properties,
	};
};

const warnAnalyticsError = (action: string, error: unknown) => {
	logger.warn("analytics call failed", {
		component: "analytics",
		action,
		err: error,
	});
};

export type CreatePostHogAnalyticsOptions = {
	runtime?: "cloudflare" | "server";
	/** Test seam: inject a stub client instead of constructing `PostHog`. */
	clientFactory?: (config: AnalyticsConfig) => PostHogClientLike;
};

/**
 * Creates a PostHog-backed `AnalyticsPort`.
 *
 * - Disabled configs return `noopAnalytics` directly (zero overhead in local
 *   dev and tests).
 * - Client construction is lazy so Cloudflare Workers never perform I/O or
 *   schedule timers during module evaluation.
 * - Cloudflare Workers use `flushAt: 1, flushInterval: 0` paired with
 *   `waitUntil(analytics.flush())`; the long-running Bun server batches events
 *   and drains via `analytics.shutdown()` on SIGINT/SIGTERM.
 */
export const createPostHogAnalytics = (
	config: AnalyticsConfig,
	options: CreatePostHogAnalyticsOptions = {},
): AnalyticsPort => {
	if (!config.enabled || !config.apiKey) {
		return noopAnalytics;
	}

	const isServer = options.runtime === "server";
	let client: PostHogClientLike | null = null;

	const getClient = (): PostHogClientLike => {
		if (client) return client;
		if (options.clientFactory) {
			client = options.clientFactory(config);
			return client;
		}
		client = new PostHog(config.apiKey as string, {
			host: config.host,
			...(config.personalApiKey
				? { personalApiKey: config.personalApiKey }
				: {}),
			flushAt: isServer ? 20 : 1,
			flushInterval: isServer ? 10_000 : 0,
		}) as unknown as PostHogClientLike;
		return client;
	};

	const safeSync = (action: string, fn: () => void) => {
		try {
			fn();
		} catch (error) {
			warnAnalyticsError(action, error);
		}
	};

	return {
		enabled: true,
		sampling: {
			apiSampleRate: config.apiSampleRate,
			slowRequestMs: config.slowRequestMs,
		},

		capture: (input: AnalyticsCaptureInput) => {
			safeSync("capture", () => {
				getClient().capture({
					distinctId: input.distinctId,
					event: input.event,
					properties:
						input.includeRequestMeta === false
							? input.properties
							: enrichWithRequestMeta(input.properties),
					...(input.groups ? { groups: input.groups } : {}),
					...(input.sendFeatureFlags !== undefined
						? { sendFeatureFlags: input.sendFeatureFlags }
						: {}),
				});
			});
		},

		identify: (input: AnalyticsIdentifyInput) => {
			safeSync("identify", () => {
				const properties: Record<string, unknown> = {};
				if (input.properties && Object.keys(input.properties).length > 0) {
					properties.$set = input.properties;
				}
				if (input.setOnce && Object.keys(input.setOnce).length > 0) {
					properties.$set_once = input.setOnce;
				}
				getClient().identify({
					distinctId: input.distinctId,
					...(Object.keys(properties).length > 0 ? { properties } : {}),
				});
			});
		},

		groupIdentify: (input: AnalyticsGroupIdentifyInput) => {
			safeSync("groupIdentify", () => {
				getClient().groupIdentify({
					groupType: input.groupType,
					groupKey: input.groupKey,
					...(input.properties ? { properties: input.properties } : {}),
					...(input.distinctId ? { distinctId: input.distinctId } : {}),
				});
			});
		},

		captureException: (input: AnalyticsExceptionInput) => {
			safeSync("captureException", () => {
				const meta = currentRequestMeta();
				const distinctId = input.distinctId ?? meta?.userId ?? "system";
				getClient().captureException(
					input.error,
					distinctId,
					enrichWithRequestMeta({
						...(meta?.orgId ? { org_id: meta.orgId } : {}),
						...input.properties,
					}),
				);
			});
		},

		isFeatureEnabled: async (key, distinctId, flagOptions) => {
			try {
				return await getClient().isFeatureEnabled(key, distinctId, flagOptions);
			} catch (error) {
				warnAnalyticsError("isFeatureEnabled", error);
				return undefined;
			}
		},

		getFeatureFlag: async (key, distinctId, flagOptions) => {
			try {
				return await getClient().getFeatureFlag(key, distinctId, flagOptions);
			} catch (error) {
				warnAnalyticsError("getFeatureFlag", error);
				return undefined;
			}
		},

		getAllFlags: async (distinctId, flagOptions) => {
			try {
				return await getClient().getAllFlags(distinctId, flagOptions);
			} catch (error) {
				warnAnalyticsError("getAllFlags", error);
				return {};
			}
		},

		flush: async () => {
			if (!client) return;
			try {
				await client.flush();
			} catch (error) {
				warnAnalyticsError("flush", error);
			}
		},

		shutdown: async () => {
			if (!client) return;
			try {
				await client.shutdown();
			} catch (error) {
				warnAnalyticsError("shutdown", error);
			}
		},
	};
};
