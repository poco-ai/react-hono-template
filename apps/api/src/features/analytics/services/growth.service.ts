import { z } from "zod";
import { sha256Hex } from "../../../core/lib/crypto";
import type { CacheStore } from "../../../core/lib/kv/types";
import type { AnalyticsEnvConfigPort } from "../../../core/lib/ports/platform";
import { resolveAnalyticsConfig } from "../config";

const DAY = 86_400_000;
const FRESH = 15 * 60_000;
const ENDPOINT = "ops_growth_v1";
const HOSTS = new Set(["https://us.posthog.com", "https://eu.posthog.com"]);
const source = z.enum([
	"blog",
	"referral",
	"organic",
	"paid",
	"email",
	"oauth",
	"unknown",
]);
const count = z.int().nonnegative().max(1_000_000_000);

// Only these six aggregate columns can cross the API boundary.
const rows = z
	.array(
		z
			.tuple([z.iso.date(), source, count, count, count, count])
			.refine(
				([, , signups, joined, activated, retained]) =>
					retained <= activated && activated <= joined && joined <= signups,
			),
	)
	.max(512)
	.refine(
		(values) =>
			new Set(values.map(([day, group]) => day + group)).size === values.length,
	);
const resultSchema = z.object({
	results: rows,
	hasMore: z.literal(false).optional(),
	has_more: z.literal(false).optional(),
});
const snapshotSchema = z.object({ updatedAt: z.iso.datetime(), rows });

type Source = z.infer<typeof source>;
type Snapshot = z.infer<typeof snapshotSchema>;
export type GrowthCounts = {
	signups: number;
	joined: number;
	activated: number;
	eligible: number;
	retained: number;
};
export type GrowthPeriod = 7 | 28;
type Failure =
	| "unconfigured"
	| "invalid"
	| "denied"
	| "missing"
	| "limited"
	| "offline"
	| "malformed";
type ReadStatus = Failure | "ready" | "stale";

export function summarizeGrowth(
	values: Snapshot["rows"],
	days: GrowthPeriod,
	now: number,
) {
	const date = (offset: number) =>
		new Date(now - offset * DAY).toISOString().slice(0, 10);
	// Only full UTC signup days. A return needs another seven days of observation.
	const from = date(days + 7);
	const to = date(8);
	const retentionFrom = date(days + 14);
	const retentionTo = date(15);
	const groups = new Map<Source, GrowthCounts>();
	for (const [day, channel, signups, joined, activated, retained] of values) {
		if (day < retentionFrom || day > to) continue;
		const counts = groups.get(channel) ?? {
			signups: 0,
			joined: 0,
			activated: 0,
			eligible: 0,
			retained: 0,
		};
		if (day >= from) {
			counts.signups += signups;
			counts.joined += joined;
			counts.activated += activated;
		}
		if (day <= retentionTo) {
			counts.eligible += activated;
			counts.retained += retained;
		}
		groups.set(channel, counts);
	}
	const sources = Array.from(groups, ([source, values]) => ({
		source,
		...values,
	})).sort((a, b) => b.signups - a.signups);
	return { from, to, retentionFrom, retentionTo, sources };
}

type GrowthRead = ReturnType<typeof summarizeGrowth> & {
	capture: boolean;
	status: ReadStatus;
	dashboardUrl: string | null;
	updatedAt: string | null;
};

async function requestSnapshot(
	url: string,
	key: string,
	fetcher: typeof fetch,
): Promise<Snapshot | Failure> {
	try {
		const updatedAt = new Date().toISOString();
		const response = await fetcher(url, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${key}`,
				"Content-Type": "application/json",
			},
			body: "{}",
			redirect: "error",
			signal: AbortSignal.timeout(5000),
		});
		if (response.status === 401 || response.status === 403) return "denied";
		if (response.status === 404) return "missing";
		if (response.status === 429) return "limited";
		if (!response.ok) return "offline";
		const parsed = resultSchema.safeParse(
			await response.json().catch(() => null),
		);
		return parsed.success
			? { rows: parsed.data.results, updatedAt }
			: "malformed";
	} catch {
		// Never forward request headers, error text or upstream responses.
		return "offline";
	}
}

export function createGrowthService(
	env: AnalyticsEnvConfigPort = {},
	cache: CacheStore,
	fetcher: typeof fetch = fetch,
) {
	const host = (
		env.POSTHOG_API_HOST?.trim() || "https://us.posthog.com"
	).replace(/\/+$/, "");
	const project = env.POSTHOG_PROJECT_ID?.trim();
	const dashboard = env.POSTHOG_DASHBOARD_ID?.trim();
	const key = env.POSTHOG_ENDPOINT_KEY?.trim();
	const validProject = HOSTS.has(host) && !!project && /^\d+$/.test(project);
	const dashboardUrl =
		validProject && dashboard && /^\d+$/.test(dashboard)
			? `${host}/project/${project}/dashboard/${dashboard}`
			: null;
	const {
		enabled: capture,
		apiKey,
		personalApiKey,
	} = resolveAnalyticsConfig(env);
	let lastProbe = 0;
	async function read(days: GrowthPeriod, probe = false): Promise<GrowthRead> {
		const now = Date.now();
		const report = (status: ReadStatus, data?: Snapshot): GrowthRead => ({
			status,
			capture,
			dashboardUrl,
			updatedAt: data?.updatedAt ?? null,
			// A cache hit across midnight cannot promote a partially observed day.
			...summarizeGrowth(
				data?.rows ?? [],
				days,
				data ? Date.parse(data.updatedAt) : now,
			),
		});
		if (!key || !project) return report("unconfigured");
		if (!validProject || key === apiKey || key === personalApiKey)
			return report("invalid");
		if (probe) {
			if (now - lastProbe < 30_000) return report("limited");
			lastProbe = now;
		}
		const url = `${host}/api/projects/${project}/endpoints/${ENDPOINT}/run`;
		const cacheKey = `ops:growth:${await sha256Hex(`${url}|${key}`)}`;
		const cached = snapshotSchema.safeParse(await cache.get<unknown>(cacheKey));
		const existing = cached.data;
		const age = existing ? now - Date.parse(existing.updatedAt) : Infinity;
		if (!probe && age >= 0 && age < FRESH) return report("ready", existing);
		const latest = await requestSnapshot(url, key, fetcher);
		if (typeof latest === "string") {
			if (
				!probe &&
				(latest === "offline" || latest === "limited") &&
				age >= 0 &&
				age < FRESH * 2
			) {
				return report("stale", existing);
			}
			if (latest === "denied" || latest === "missing")
				await cache.delete(cacheKey);
			return report(latest);
		}
		await cache.set(cacheKey, latest, { ttlSeconds: (FRESH * 2) / 1000 });
		return report("ready", latest);
	}
	return { read };
}

export type GrowthService = ReturnType<typeof createGrowthService>;
