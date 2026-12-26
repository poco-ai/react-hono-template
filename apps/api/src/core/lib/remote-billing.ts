import {
	ApiError,
	ApiErrorCode,
	ERROR_STATUS,
	type InternalEntitlementsDto,
	type InternalQuotaAuthorizeInput,
	type InternalQuotaAuthorizeResultDto,
	type InternalQuotaAuthorizeStorageInput,
	type InternalQuotaAuthorizeStorageResultDto,
	type InternalQuotaOverviewDto,
	type InternalQuotaReconcileGaugeInput,
	type InternalQuotaReconcileGaugeResultDto,
	type InternalQuotaReleaseInput,
	type InternalQuotaReleaseResultDto,
	type InternalQuotaSettleInput,
	type InternalQuotaSettleResultDto,
	METER_IDS,
	PLANS,
	QUOTA_MODES,
} from "@workspace/shared";
import { z } from "zod";
import type { PlanSource } from "./ports/plan";

const planNameSchema = z.enum(
	Object.keys(PLANS) as [keyof typeof PLANS, ...(keyof typeof PLANS)[]],
);

const internalQuotaMeterSchema = z.object({
	meter: z.enum(METER_IDS),
	mode: z.enum(QUOTA_MODES),
	unit: z.enum(["tokens", "bytes"]),
	included: z.number().finite(),
	used: z.number().finite(),
	reserved: z.number().finite(),
	creditRate: z.number().finite(),
});

const internalQuotaOverviewSchema = z.object({
	meters: z.array(internalQuotaMeterSchema),
	credits: z.object({
		balance: z.number().finite(),
		reserved: z.number().finite(),
		available: z.number().finite(),
	}),
});

const internalEntitlementsSchema = z.object({
	orgId: z.string().min(1),
	plan: planNameSchema,
	limits: z.record(z.string(), z.number().finite()),
	quota: internalQuotaOverviewSchema,
});

const internalQuotaAuthorizeResultSchema = z.object({
	reserved: z.literal(true),
	id: z.string().min(1),
	status: z.string().min(1),
});

const internalQuotaAuthorizeStorageResultSchema = z.object({
	reserved: z.boolean(),
});

const internalQuotaSettleResultSchema = z.object({
	settled: z.literal(true),
	won: z.boolean(),
});

const internalQuotaReleaseResultSchema = z.object({
	released: z.literal(true),
});

const internalQuotaReconcileGaugeResultSchema = z.object({
	reconciled: z.literal(true),
});

export type BillingMode = "local" | "remote";

export type BillingModeEnv = {
	INTERNAL_SERVICE_TOKEN?: string;
	BILLING_MODE?: string;
	BILLING_REMOTE_URL?: string;
	BILLING_REMOTE_TOKEN?: string;
	BILLING_REMOTE_TIMEOUT_MS?: string;
};

export type RemoteBillingConfig = {
	url: string;
	token: string;
	timeoutMs: number;
};

export type ResolvedBillingModeConfig = {
	mode: BillingMode;
	internalServiceToken: string | null;
	remote: RemoteBillingConfig | null;
};

export const MIN_INTERNAL_SERVICE_TOKEN_LENGTH = 24;
export const DEFAULT_REMOTE_BILLING_TIMEOUT_MS = 5000;
export const MAX_REMOTE_BILLING_TIMEOUT_MS = 30000;
export const REMOTE_BILLING_FORBIDDEN_MESSAGE =
	"Billing and quotas are managed by the central billing hub.";

export const DEFAULT_LOCAL_BILLING_CONFIG: ResolvedBillingModeConfig = {
	mode: "local",
	internalServiceToken: null,
	remote: null,
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

const validateRemoteBillingUrl = (raw: string): string => {
	const trimmed = raw.trim();
	if (!trimmed) {
		throw new Error(
			"BILLING_REMOTE_URL must not be empty when BILLING_MODE=remote.",
		);
	}
	if (trimmed.includes("*")) {
		throw new Error("BILLING_REMOTE_URL must not contain wildcard characters.");
	}
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error("BILLING_REMOTE_URL must be a valid URL.");
	}
	const isHttps = url.protocol === "https:";
	const isLoopbackHttp =
		url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
	if (!isHttps && !isLoopbackHttp) {
		throw new Error(
			"BILLING_REMOTE_URL must use https:// (or http:// only for loopback hosts).",
		);
	}
	if (url.username || url.password) {
		throw new Error(
			"BILLING_REMOTE_URL must not include embedded credentials.",
		);
	}
	if (url.search) {
		throw new Error("BILLING_REMOTE_URL must not include query parameters.");
	}
	if (url.hash) {
		throw new Error("BILLING_REMOTE_URL must not include a URL fragment.");
	}
	return url.toString().replace(/\/+$/, "");
};

const parseTimeoutMs = (raw: string | undefined): number => {
	const trimmed = raw?.trim();
	if (!trimmed) return DEFAULT_REMOTE_BILLING_TIMEOUT_MS;
	if (!/^\d+$/.test(trimmed)) {
		throw new Error("BILLING_REMOTE_TIMEOUT_MS must be a positive integer.");
	}
	const parsed = Number.parseInt(trimmed, 10);
	if (!Number.isSafeInteger(parsed) || parsed <= 0) {
		throw new Error("BILLING_REMOTE_TIMEOUT_MS must be a positive integer.");
	}
	return Math.min(parsed, MAX_REMOTE_BILLING_TIMEOUT_MS);
};

/**
 * Resolves `BILLING_MODE` (`"local"` | `"remote"`) and validates hub service
 * token and remote billing client env settings fail-closed at startup.
 */
export const resolveBillingModeConfig = (
	env: BillingModeEnv = {},
): ResolvedBillingModeConfig => {
	const rawInternalToken = env.INTERNAL_SERVICE_TOKEN?.trim() || "";
	if (
		rawInternalToken &&
		rawInternalToken.length < MIN_INTERNAL_SERVICE_TOKEN_LENGTH
	) {
		throw new Error(
			`INTERNAL_SERVICE_TOKEN must be at least ${MIN_INTERNAL_SERVICE_TOKEN_LENGTH} characters long.`,
		);
	}
	const internalServiceToken = rawInternalToken || null;

	const rawMode = env.BILLING_MODE?.trim().toLowerCase() ?? "";
	if (!rawMode || rawMode === "local") {
		return {
			mode: "local",
			internalServiceToken,
			remote: null,
		};
	}
	if (rawMode !== "remote") {
		throw new Error(
			`Invalid BILLING_MODE "${env.BILLING_MODE}". Expected "local" or "remote".`,
		);
	}

	const rawUrl = env.BILLING_REMOTE_URL?.trim();
	if (!rawUrl) {
		throw new Error("BILLING_REMOTE_URL is required when BILLING_MODE=remote.");
	}
	const url = validateRemoteBillingUrl(rawUrl);

	const token = env.BILLING_REMOTE_TOKEN?.trim();
	if (!token) {
		throw new Error(
			"BILLING_REMOTE_TOKEN is required when BILLING_MODE=remote.",
		);
	}
	if (token.length < MIN_INTERNAL_SERVICE_TOKEN_LENGTH) {
		throw new Error(
			`BILLING_REMOTE_TOKEN must be at least ${MIN_INTERNAL_SERVICE_TOKEN_LENGTH} characters long.`,
		);
	}

	return {
		mode: "remote",
		internalServiceToken,
		remote: {
			url,
			token,
			timeoutMs: parseTimeoutMs(env.BILLING_REMOTE_TIMEOUT_MS),
		},
	};
};

const nonNegativeInt = (value: number): number =>
	Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;

const parseErrorEnvelope = (payload: unknown): ApiError | null => {
	if (
		!payload ||
		typeof payload !== "object" ||
		!("ok" in payload) ||
		(payload as { ok: unknown }).ok !== false
	) {
		return null;
	}
	const err = (payload as { error?: unknown }).error;
	const rawCode =
		err && typeof err === "object" && "code" in err
			? (err as { code?: unknown }).code
			: undefined;
	const rawMessage =
		err && typeof err === "object" && "message" in err
			? (err as { message?: unknown }).message
			: undefined;
	const message =
		typeof rawMessage === "string" && rawMessage.trim()
			? rawMessage
			: "Remote billing request failed.";
	if (typeof rawCode === "string" && Object.hasOwn(ERROR_STATUS, rawCode)) {
		return new ApiError(rawCode as ApiErrorCode, message);
	}
	return new ApiError(ApiErrorCode.SERVICE_UNAVAILABLE, message);
};

const unavailableError = () =>
	new ApiError(
		ApiErrorCode.SERVICE_UNAVAILABLE,
		"Remote billing service unavailable.",
	);

export const withStorageUsageOverride = (
	overview: InternalQuotaOverviewDto,
	storageBytes?: number,
): InternalQuotaOverviewDto => {
	if (storageBytes === undefined) return overview;
	const used = nonNegativeInt(storageBytes);
	return {
		...overview,
		meters: overview.meters.map((meter) =>
			meter.meter === "storage.bytes" ? { ...meter, used } : meter,
		),
	};
};

/**
 * HTTP client targeting a hub's `/internal/billing/*` endpoints using a
 * Bearer service token. Always fails closed — network errors, timeouts, or
 * invalid responses throw `SERVICE_UNAVAILABLE` and never grant free quota.
 */
export const createRemoteBillingClient = (config: RemoteBillingConfig) => {
	const baseUrl = config.url.replace(/\/+$/, "");

	const request = async <T>(
		method: "GET" | "POST",
		path: string,
		body?: unknown,
	): Promise<T> => {
		let response: Response;
		try {
			response = await fetch(`${baseUrl}/internal/billing${path}`, {
				method,
				redirect: "error",
				headers: {
					authorization: `Bearer ${config.token}`,
					accept: "application/json",
					...(body !== undefined ? { "content-type": "application/json" } : {}),
				},
				body: body !== undefined ? JSON.stringify(body) : undefined,
				signal: AbortSignal.timeout(config.timeoutMs),
			});
		} catch {
			throw unavailableError();
		}

		let payload: unknown;
		try {
			payload = await response.json();
		} catch {
			throw unavailableError();
		}

		const envelopeError = parseErrorEnvelope(payload);
		if (envelopeError) {
			throw envelopeError;
		}
		if (
			!response.ok ||
			!payload ||
			typeof payload !== "object" ||
			!("ok" in payload) ||
			(payload as { ok: unknown }).ok !== true ||
			!("data" in payload)
		) {
			throw unavailableError();
		}
		return (payload as { data: T }).data;
	};

	const getEntitlements = async (
		orgId: string,
	): Promise<InternalEntitlementsDto> => {
		const normalizedOrgId = orgId.trim();
		if (!normalizedOrgId) {
			throw new ApiError(ApiErrorCode.INVALID_PARAM, "orgId is required");
		}
		const data = await request<unknown>(
			"GET",
			`/orgs/${encodeURIComponent(normalizedOrgId)}/entitlements`,
		);
		const parsed = internalEntitlementsSchema.safeParse(data);
		if (!parsed.success) {
			throw new ApiError(
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"Remote billing service returned invalid entitlements.",
			);
		}
		return parsed.data as InternalEntitlementsDto;
	};

	const planSource: PlanSource = {
		load: async (orgId) => (await getEntitlements(orgId)).plan,
	};

	return {
		planSource,
		getEntitlements,

		overview: async (
			orgId: string,
			storageBytes?: number,
		): Promise<InternalQuotaOverviewDto> => {
			const entitlements = await getEntitlements(orgId);
			return withStorageUsageOverride(entitlements.quota, storageBytes);
		},

		authorize: async (
			input: InternalQuotaAuthorizeInput,
		): Promise<InternalQuotaAuthorizeResultDto> => {
			const data = await request<unknown>("POST", "/quota/authorize", {
				...input,
				quantity: nonNegativeInt(input.quantity),
			});
			const parsed = internalQuotaAuthorizeResultSchema.safeParse(data);
			if (!parsed.success) {
				throw unavailableError();
			}
			return parsed.data;
		},

		authorizeStorage: async (
			input: InternalQuotaAuthorizeStorageInput,
		): Promise<InternalQuotaAuthorizeStorageResultDto> => {
			const data = await request<unknown>("POST", "/quota/authorize-storage", {
				...input,
				currentBytes: nonNegativeInt(input.currentBytes),
				incomingBytes: nonNegativeInt(input.incomingBytes),
			});
			const parsed = internalQuotaAuthorizeStorageResultSchema.safeParse(data);
			if (!parsed.success) {
				throw unavailableError();
			}
			return parsed.data as InternalQuotaAuthorizeStorageResultDto;
		},

		settle: async (
			input: InternalQuotaSettleInput,
		): Promise<InternalQuotaSettleResultDto> => {
			const data = await request<unknown>("POST", "/quota/settle", {
				...input,
				actualQuantity: nonNegativeInt(input.actualQuantity),
				...(input.aiUsage
					? {
							aiUsage: {
								userId: input.aiUsage.userId,
								inputTokens: nonNegativeInt(input.aiUsage.inputTokens),
								outputTokens: nonNegativeInt(input.aiUsage.outputTokens),
								toolCalls: nonNegativeInt(input.aiUsage.toolCalls),
							},
						}
					: {}),
			});
			const parsed = internalQuotaSettleResultSchema.safeParse(data);
			if (!parsed.success) {
				throw unavailableError();
			}
			return parsed.data;
		},

		release: async (
			input: InternalQuotaReleaseInput,
		): Promise<InternalQuotaReleaseResultDto> => {
			const data = await request<unknown>("POST", "/quota/release", input);
			const parsed = internalQuotaReleaseResultSchema.safeParse(data);
			if (!parsed.success) {
				throw unavailableError();
			}
			return parsed.data;
		},

		reconcileGauge: async (
			input: InternalQuotaReconcileGaugeInput,
		): Promise<InternalQuotaReconcileGaugeResultDto> => {
			const data = await request<unknown>("POST", "/quota/reconcile-gauge", {
				...input,
				previousBytes: nonNegativeInt(input.previousBytes),
				nextBytes: nonNegativeInt(input.nextBytes),
			});
			const parsed = internalQuotaReconcileGaugeResultSchema.safeParse(data);
			if (!parsed.success) {
				throw unavailableError();
			}
			return parsed.data;
		},
	};
};

export type RemoteBillingClient = ReturnType<typeof createRemoteBillingClient>;
