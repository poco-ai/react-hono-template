import {
	banAdminUserOptions,
	createAdminUserOptions,
	impersonateAdminUserOptions,
	removeAdminUserOptions,
	revokeAdminUserSessionOptions,
	revokeAdminUserSessionsOptions,
	setAdminUserPasswordOptions,
	setAdminUserRoleOptions,
	unbanAdminUserOptions,
	updateAdminUserOptions,
} from "@better-auth-ui/core/plugins/admin";
import {
	type QueryClient,
	queryOptions,
	type UseMutationOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import {
	adminOrgsKey,
	adminOrgsRootKey,
	adminStatsKey,
	organizationsKey,
} from "@/features/keys";
import { client, unwrap } from "@/lib/api";
import { useInvalidatingMutation } from "@/lib/feature-mutation";

import type { MutationCallbacks } from "@/lib/mutation-callbacks";

export const freezeOrganization = (orgId: string) =>
	unwrap(client.api.admin.orgs[":orgId"].freeze.$post({ param: { orgId } }));

export function useFreezeOrganization(
	callbacks?: MutationCallbacks<
		Awaited<ReturnType<typeof freezeOrganization>>,
		string
	>,
) {
	return useInvalidatingMutation({
		mutationFn: freezeOrganization,
		invalidate: invalidateAdminOrgQueries,
		callbacks,
	});
}

export const unfreezeOrganization = (orgId: string) =>
	unwrap(client.api.admin.orgs[":orgId"].freeze.$delete({ param: { orgId } }));

export function useUnfreezeOrganization(
	callbacks?: MutationCallbacks<
		Awaited<ReturnType<typeof unfreezeOrganization>>,
		string
	>,
) {
	return useInvalidatingMutation({
		mutationFn: unfreezeOrganization,
		invalidate: invalidateAdminOrgQueries,
		callbacks,
	});
}

export const ADMIN_PAGE_SIZE = 10;
export const invalidateAdminUserQueries = (client: QueryClient) =>
	Promise.all([client.invalidateQueries({ queryKey: adminStatsKey() })]);
export const invalidateAdminOrgQueries = (client: QueryClient) =>
	Promise.all([
		client.invalidateQueries({ queryKey: adminOrgsRootKey() }),
		client.invalidateQueries({ queryKey: adminStatsKey() }),
		client.invalidateQueries({ queryKey: organizationsKey(), exact: true }),
	]);

export function adminStatsQuery() {
	return queryOptions({
		queryKey: adminStatsKey(),
		queryFn: () => unwrap(client.api.admin.stats.$get()),
	});
}

export function adminOrganizationsQuery(page: number, search: string) {
	return queryOptions({
		queryKey: adminOrgsKey(page, search),
		queryFn: () =>
			unwrap(
				client.api.admin.orgs.$get({
					query: {
						page: String(page),
						pageSize: String(ADMIN_PAGE_SIZE),
						search,
					},
				}),
			),
	});
}

// Better Auth supplies the mutation key, request and metadata. Keep the
// mutation pending until the dashboard stats have also refreshed.
function useAdminUserMutation<TData, TVariables>(
	options: UseMutationOptions<TData, Error, TVariables>,
) {
	const queryClient = useQueryClient();
	return useMutation({
		...options,
		onSuccess: async () => {
			await invalidateAdminUserQueries(queryClient);
		},
	});
}

export function useAuthBanAdminUser(
	...args: Parameters<typeof banAdminUserOptions>
) {
	return useAdminUserMutation(banAdminUserOptions(...args));
}

export function useCreateAdminUser(
	...args: Parameters<typeof createAdminUserOptions>
) {
	return useAdminUserMutation(createAdminUserOptions(...args));
}

export function useImpersonateAdminUser(
	...args: Parameters<typeof impersonateAdminUserOptions>
) {
	return useAdminUserMutation(impersonateAdminUserOptions(...args));
}

export function useRemoveAdminUser(
	...args: Parameters<typeof removeAdminUserOptions>
) {
	return useAdminUserMutation(removeAdminUserOptions(...args));
}

export function useRevokeAdminUserSession(
	...args: Parameters<typeof revokeAdminUserSessionOptions>
) {
	return useAdminUserMutation(revokeAdminUserSessionOptions(...args));
}

export function useRevokeAdminUserSessions(
	...args: Parameters<typeof revokeAdminUserSessionsOptions>
) {
	return useAdminUserMutation(revokeAdminUserSessionsOptions(...args));
}

export function useSetAdminUserPassword(
	...args: Parameters<typeof setAdminUserPasswordOptions>
) {
	return useAdminUserMutation(setAdminUserPasswordOptions(...args));
}

export function useSetAdminUserRole(
	...args: Parameters<typeof setAdminUserRoleOptions>
) {
	return useAdminUserMutation(setAdminUserRoleOptions(...args));
}

export function useAuthUnbanAdminUser(
	...args: Parameters<typeof unbanAdminUserOptions>
) {
	return useAdminUserMutation(unbanAdminUserOptions(...args));
}

export function useUpdateAdminUser(
	...args: Parameters<typeof updateAdminUserOptions>
) {
	return useAdminUserMutation(updateAdminUserOptions(...args));
}
