import type {
	AlertAction,
	Channel,
	Rule,
} from "@api/features/ops-alerts/model";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { client, unwrap } from "@/lib/api";
import { useInvalidatingMutation } from "@/lib/feature-mutation";

export type Filter = "active" | "all" | "mine" | "resolved";
const root = ["admin", "ops-alerts"] as const;
const getAlerts = (filter: Filter, page: number) =>
	unwrap(
		client.api.admin.alerts.$get({ query: { filter, page: String(page) } }),
	);
export type AlertOverview = Awaited<ReturnType<typeof getAlerts>>;
export type AlertItem = AlertOverview["items"][number];

export const pendingCount = ({ counts }: AlertOverview) =>
	counts.reduce(
		(total, row) => (row.state === "resolved" ? total : total + row.n),
		0,
	);

export const alertsQuery = (filter: Filter = "active", page = 1) =>
	queryOptions({
		queryKey: [...root, filter, page],
		queryFn: () => getAlerts(filter, page),
		refetchInterval: 60_000,
		gcTime: 0,
	});

const invalidate = (cache: QueryClient) =>
	cache.invalidateQueries({ queryKey: root });
export const useChangeAlert = () =>
	useInvalidatingMutation({
		mutationFn: (json: { id: string; action: AlertAction }) =>
			unwrap(client.api.admin.alerts.action.$post({ json })),
		invalidate,
	});
export const useChangeRule = () =>
	useInvalidatingMutation({
		mutationFn: (json: { rule: Rule; enabled: boolean; targets: Channel[] }) =>
			unwrap(client.api.admin.alerts.rule.$put({ json })),
		invalidate,
	});
export const useTestChannel = () =>
	useInvalidatingMutation({
		mutationFn: (channel: Channel) =>
			unwrap(client.api.admin.alerts.test.$post({ json: { channel } })),
		invalidate,
	});
export const useRetryDelivery = () =>
	useInvalidatingMutation({
		mutationFn: (id: string) =>
			unwrap(client.api.admin.alerts.retry.$post({ json: { id } })),
		invalidate,
	});
