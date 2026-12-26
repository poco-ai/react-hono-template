import type {
	GrowthCounts,
	GrowthPeriod,
	GrowthService,
} from "@api/features/analytics/services/growth.service";
import {
	queryOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { client, unwrap } from "@/lib/api";

export type GrowthReport = Awaited<ReturnType<GrowthService["read"]>>;
export type GrowthSource = GrowthReport["sources"][number]["source"];
const key = ["admin", "growth"] as const;

export const growthQuery = (days: GrowthPeriod) =>
	queryOptions({
		queryKey: [...key, days],
		queryFn: (): Promise<GrowthReport> =>
			unwrap(
				client.api.admin.ops.metrics.$get({
					query: { days: days === 7 ? "7" : "28" },
				}),
			),
		staleTime: 60_000,
		refetchInterval: 15 * 60_000,
		retry: false,
	});

export function useGrowthProbe() {
	const cache = useQueryClient();
	return useMutation({
		mutationFn: () => unwrap(client.api.admin.ops.metrics.test.$post()),
		onSuccess: ({ status }) => {
			if (status === "ready" || status === "denied" || status === "missing")
				return cache.invalidateQueries({ queryKey: key });
		},
	});
}

export const totals = (sources: GrowthReport["sources"]) =>
	sources.reduce<GrowthCounts>(
		(sum, current) => ({
			signups: sum.signups + current.signups,
			joined: sum.joined + current.joined,
			activated: sum.activated + current.activated,
			eligible: sum.eligible + current.eligible,
			retained: sum.retained + current.retained,
		}),
		{ signups: 0, joined: 0, activated: 0, eligible: 0, retained: 0 },
	);

export const rate = (amount: number, base: number) =>
	base ? `${Math.round((amount * 1000) / base) / 10}%` : "—";
