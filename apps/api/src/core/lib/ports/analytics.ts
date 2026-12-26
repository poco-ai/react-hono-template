/**
 * Port: backend product analytics, error tracking and feature flags.
 *
 * The contract lives in core so middleware, error handlers, auth hooks,
 * audit logging and feature services can emit analytics without importing
 * `posthog-node` directly. When the `analytics` feature is trimmed from a
 * preset (or disabled via env), `noopAnalytics` handles every call with
 * zero network overhead.
 */

export type AnalyticsEventProperties = Record<string, unknown>;
export type AnalyticsGroups = Record<string, string>;

export type AnalyticsCaptureInput = {
	distinctId: string;
	event: string;
	properties?: AnalyticsEventProperties;
	groups?: AnalyticsGroups;
	sendFeatureFlags?: boolean;
	/** Omit IP, user agent and request ID from behavioral events. */
	includeRequestMeta?: boolean;
};

export type AnalyticsIdentifyInput = {
	distinctId: string;
	properties?: AnalyticsEventProperties;
	setOnce?: AnalyticsEventProperties;
};

export type AnalyticsGroupIdentifyInput = {
	groupType: string;
	groupKey: string;
	properties?: AnalyticsEventProperties;
	distinctId?: string;
};

export type AnalyticsExceptionInput = {
	error: unknown;
	distinctId?: string;
	properties?: AnalyticsEventProperties;
};

export type AnalyticsFlagOptions = {
	groups?: AnalyticsGroups;
	personProperties?: Record<string, string>;
	groupProperties?: Record<string, Record<string, string>>;
	onlyEvaluateLocally?: boolean;
};

export const DEFAULT_API_SAMPLE_RATE = 0.1;
export const DEFAULT_SLOW_REQUEST_MS = 1500;

export type AnalyticsSamplingConfig = {
	readonly apiSampleRate: number;
	readonly slowRequestMs: number;
};

export type AnalyticsPort = {
	readonly enabled: boolean;
	readonly sampling?: AnalyticsSamplingConfig;
	capture: (input: AnalyticsCaptureInput) => void;
	identify: (input: AnalyticsIdentifyInput) => void;
	groupIdentify: (input: AnalyticsGroupIdentifyInput) => void;
	captureException: (input: AnalyticsExceptionInput) => void;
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

export const noopAnalytics: AnalyticsPort = {
	enabled: false,
	capture: () => {},
	identify: () => {},
	groupIdentify: () => {},
	captureException: () => {},
	isFeatureEnabled: async () => undefined,
	getFeatureFlag: async () => undefined,
	getAllFlags: async () => ({}),
	flush: async () => {},
	shutdown: async () => {},
};

/**
 * Mutable holder around an `AnalyticsPort`, matching `createPlanSourceHolder`.
 * Core services (audit, error handler, auth hooks, HTTP middleware) bind to
 * `analytics` during phase A/core construction; the `analytics` feature swaps
 * in the real PostHog implementation during phase B.
 */
export const createAnalyticsHolder = (
	initial: AnalyticsPort = noopAnalytics,
) => {
	let current = initial;
	const analytics: AnalyticsPort = {
		get enabled() {
			return current.enabled;
		},
		get sampling() {
			return current.sampling;
		},
		capture: (input) => current.capture(input),
		identify: (input) => current.identify(input),
		groupIdentify: (input) => current.groupIdentify(input),
		captureException: (input) => current.captureException(input),
		isFeatureEnabled: (key, distinctId, options) =>
			current.isFeatureEnabled(key, distinctId, options),
		getFeatureFlag: (key, distinctId, options) =>
			current.getFeatureFlag(key, distinctId, options),
		getAllFlags: (distinctId, options) =>
			current.getAllFlags(distinctId, options),
		flush: () => current.flush(),
		shutdown: () => current.shutdown(),
	};
	return {
		analytics,
		set: (next: AnalyticsPort) => {
			current = next;
		},
	};
};
