import type { StatusDto } from "@api/features/statuses/dto/status.dto";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { CreateStatusInput, UpdateStatusInput } from "@workspace/shared";
import { invalidateIssueQueries } from "@/features/issues/data";
import { statusesKey } from "@/features/keys";
import { client, unwrap } from "@/lib/api";
import { useInvalidatingMutation } from "@/lib/feature-mutation";
import type { MutationCallbacks } from "@/lib/mutation-callbacks";

export type { StatusDto };

export function statusesQuery(orgId: string) {
	return queryOptions({
		queryKey: statusesKey(orgId),
		queryFn: async (): Promise<StatusDto[]> =>
			unwrap(client.api.orgs[":orgId"].statuses.$get({ param: { orgId } })),
		staleTime: 2 * 60_000,
	});
}

/** Default status for new issues: explicit default, then first position. */
export function defaultStatusOf(
	statuses: StatusDto[] | undefined,
): StatusDto | undefined {
	return statuses?.find((status) => status.isDefault) ?? statuses?.[0];
}

export const saveStatus = (
	orgId: string,
	statusId: string | undefined,
	input: CreateStatusInput | UpdateStatusInput,
) =>
	statusId
		? unwrap(
				client.api.orgs[":orgId"].statuses[":statusId"].$patch({
					param: { orgId, statusId },
					json: input as UpdateStatusInput,
				}),
			)
		: unwrap(
				client.api.orgs[":orgId"].statuses.$post({
					param: { orgId },
					json: input as CreateStatusInput,
				}),
			);

export function useSaveStatus(
	orgId: string,
	statusId: string | undefined,
	callbacks?: MutationCallbacks<
		StatusDto,
		CreateStatusInput | UpdateStatusInput
	>,
) {
	return useInvalidatingMutation({
		mutationFn: (input: CreateStatusInput | UpdateStatusInput) =>
			saveStatus(orgId, statusId, input),
		invalidate: (queryClient) => invalidateStatusQueries(queryClient, orgId),
		callbacks,
	});
}

export function useSetDefaultStatus(
	orgId: string,
	callbacks?: MutationCallbacks<StatusDto, string>,
) {
	return useInvalidatingMutation({
		mutationFn: (statusId: string) =>
			saveStatus(orgId, statusId, { isDefault: true }),
		invalidate: (queryClient) => invalidateStatusQueries(queryClient, orgId),
		callbacks,
	});
}

export function useReorderStatuses(
	orgId: string,
	callbacks?: MutationCallbacks<StatusDto[], string[]>,
) {
	return useInvalidatingMutation({
		mutationFn: (ids: string[]) =>
			unwrap(
				client.api.orgs[":orgId"].statuses.reorder.$put({
					param: { orgId },
					json: { ids },
				}),
			),
		invalidate: (queryClient) => invalidateStatusQueries(queryClient, orgId),
		callbacks,
	});
}

export function useDeleteStatus(
	orgId: string,
	callbacks?: MutationCallbacks<
		{ deleted: boolean; migratedIssueCount: number },
		{ statusId: string; migrateToStatusId: string }
	>,
) {
	return useInvalidatingMutation({
		mutationFn: ({
			statusId,
			migrateToStatusId,
		}: {
			statusId: string;
			migrateToStatusId: string;
		}) =>
			unwrap(
				client.api.orgs[":orgId"].statuses[":statusId"].$delete({
					param: { orgId, statusId },
					query: { migrateToStatusId },
				}),
			),
		invalidate: (queryClient) => invalidateStatusQueries(queryClient, orgId),
		callbacks,
	});
}

/**
 * Status writes change board columns and every issue rendering, so refresh
 * the status list plus all issue/detail/project-stat caches.
 */
export const invalidateStatusQueries = (
	queryClient: QueryClient,
	orgId: string,
) =>
	Promise.all([
		queryClient.invalidateQueries({ queryKey: statusesKey(orgId) }),
		invalidateIssueQueries(queryClient, orgId),
	]);
