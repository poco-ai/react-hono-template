import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { AdminAuditListQuery } from "@workspace/shared";
import { adminStatsKey } from "@/features/keys";
import { client, unwrap } from "@/lib/api";

export const overviewQuery = (days: 7 | 28) =>
	queryOptions({
		queryKey: [...adminStatsKey(), "overview", days],
		queryFn: () =>
			unwrap(
				client.api.admin.ops.overview.$get({
					query: { days: days === 7 ? "7" : "28" },
				}),
			),
		staleTime: 60_000,
	});

export const profileQuery = (id: string) =>
	queryOptions({
		queryKey: ["admin", "profile", id],
		queryFn: () =>
			unwrap(client.api.admin.ops.users[":id"].$get({ param: { id } })),
		gcTime: 0,
	});
export const orgQuery = (orgId: string, page: number) =>
	queryOptions({
		queryKey: ["admin", "org", orgId, page],
		queryFn: () =>
			unwrap(
				client.api.admin.ops.orgs[":orgId"].$get({
					param: { orgId },
					query: { page: String(page) },
				}),
			),
		gcTime: 0,
	});
export const timelineQuery = (scope: { orgId?: string; userId?: string }) =>
	infiniteQueryOptions({
		queryKey: ["admin", "timeline", scope],
		initialPageParam: null as string | null,
		queryFn: ({ pageParam, signal }) =>
			unwrap(
				client.api.admin.ops.timeline.$get(
					{ query: { ...scope, ...(pageParam ? { cursor: pageParam } : {}) } },
					{ init: { signal } },
				),
			),
		getNextPageParam: (page) => page.next,
		gcTime: 0,
	});
export type AuditFilters = Omit<AdminAuditListQuery, "page" | "pageSize">;
export const adminAuditQuery = (
	filters: AuditFilters,
	page: number,
	pageSize = 20,
) =>
	queryOptions({
		queryKey: ["admin", "audit", filters, page, pageSize],
		queryFn: () =>
			unwrap(
				client.api.admin.audit.$get({
					query: { ...filters, page: String(page), pageSize: String(pageSize) },
				}),
			),
		gcTime: 0,
	});
export async function exportAudit(filters: AuditFilters) {
	const response = await client.api.admin.audit.export.$get({
		query: { ...filters, page: "1", pageSize: "20" },
	});
	if (!response.ok) throw new Error("Export failed");
	const link = document.createElement("a");
	link.href = URL.createObjectURL(await response.blob());
	link.download = "audit.csv";
	link.click();
	URL.revokeObjectURL(link.href);
}
