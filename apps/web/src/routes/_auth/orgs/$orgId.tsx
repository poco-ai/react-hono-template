import { createFileRoute, redirect } from "@tanstack/react-router";
import { OrgLayout } from "@/components/org-layout";
import { RouteError, RoutePending } from "@/components/route-error";
import { orgsQuery } from "@/features/organizations/data";

export const Route = createFileRoute("/_auth/orgs/$orgId")({
	beforeLoad: async ({ context, params }) => {
		const options = orgsQuery();
		const hadCachedOrgs =
			context.queryClient.getQueryState(options.queryKey)?.data !== undefined;
		let orgs = await context.queryClient.fetchQuery(options);
		// Only bypass staleTime when the first read could have served cached data
		// (e.g. a just-created org before the org list refreshed).
		if (hadCachedOrgs && !orgs.some((org) => org.id === params.orgId)) {
			orgs = await context.queryClient.fetchQuery({
				...options,
				staleTime: 0,
			});
		}
		if (!orgs.some((org) => org.id === params.orgId)) {
			throw redirect({ to: "/" });
		}
	},
	component: OrgLayout,
	errorComponent: (props) => <RouteError {...props} fullscreen />,
	pendingComponent: () => <RoutePending fullscreen />,
});
