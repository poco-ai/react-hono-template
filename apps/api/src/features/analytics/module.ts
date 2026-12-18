import type { FeatureModule } from "../../core/compose";
import type { FullFeatureContext } from "../../feature-context";
import { resolveAnalyticsConfig } from "./config";
import { createPostHogAnalytics } from "./posthog";

/**
 * Analytics: PostHog backend telemetry, B2B organization groups, error
 * tracking and feature flags.
 *
 * Registers first in the manifest so core services (audit, error handler,
 * auth hooks) and every feature service receive the active `AnalyticsPort`
 * through the core holder. When trimmed from a preset or disabled via env,
 * the holder stays on `noopAnalytics`.
 */
export const analyticsModule = {
	id: "analytics",
	platform: (env) => ({
		analyticsConfig: {
			POSTHOG_ENABLED: env.POSTHOG_ENABLED,
			POSTHOG_API_KEY: env.POSTHOG_API_KEY,
			POSTHOG_HOST: env.POSTHOG_HOST,
			POSTHOG_PERSONAL_API_KEY: env.POSTHOG_PERSONAL_API_KEY,
			POSTHOG_API_SAMPLE_RATE: env.POSTHOG_API_SAMPLE_RATE,
			POSTHOG_SLOW_REQUEST_MS: env.POSTHOG_SLOW_REQUEST_MS,
		},
	}),
	register: (ctx) => {
		const config = resolveAnalyticsConfig(ctx.analyticsConfig);
		const analyticsService = createPostHogAnalytics(config, {
			runtime: ctx.runtime,
		});
		ctx.setAnalytics(analyticsService);
		return {
			services: { analyticsService },
		};
	},
} satisfies FeatureModule<object, FullFeatureContext>;

export type AnalyticsContribution = ReturnType<
	typeof analyticsModule.register
> & {
	daos: object;
};
