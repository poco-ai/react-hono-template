import {
	DEFAULT_API_SAMPLE_RATE,
	DEFAULT_SLOW_REQUEST_MS,
} from "../../core/lib/ports/analytics";
import type { AnalyticsEnvConfigPort } from "../../core/lib/ports/platform";

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
export { DEFAULT_API_SAMPLE_RATE, DEFAULT_SLOW_REQUEST_MS };

export type AnalyticsConfig = {
	enabled: boolean;
	apiKey: string | null;
	host: string;
	personalApiKey: string | null;
	apiSampleRate: number;
	slowRequestMs: number;
};

const parseRate = (raw: string | undefined, fallback: number): number => {
	if (!raw?.trim()) return fallback;
	const parsed = Number.parseFloat(raw);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(1, Math.max(0, parsed));
};

const parsePositiveInt = (
	raw: string | undefined,
	fallback: number,
): number => {
	if (!raw?.trim()) return fallback;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const resolveAnalyticsConfig = (
	env: AnalyticsEnvConfigPort = {},
): AnalyticsConfig => {
	const apiKey = env.POSTHOG_API_KEY?.trim() || null;
	const enabled = env.POSTHOG_ENABLED === "true" && Boolean(apiKey);
	const host = (env.POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST).replace(
		/\/+$/,
		"",
	);
	const personalApiKey = env.POSTHOG_PERSONAL_API_KEY?.trim() || null;

	return {
		enabled,
		apiKey,
		host,
		personalApiKey,
		apiSampleRate: parseRate(
			env.POSTHOG_API_SAMPLE_RATE,
			DEFAULT_API_SAMPLE_RATE,
		),
		slowRequestMs: parsePositiveInt(
			env.POSTHOG_SLOW_REQUEST_MS,
			DEFAULT_SLOW_REQUEST_MS,
		),
	};
};
