import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { RouteError, RoutePending } from "@/components/route-error";
import { loadAppSession } from "@/features/auth/data";
import { getAdminSupportBanner } from "@/features/registry";

export const Route = createFileRoute("/_auth")({
	beforeLoad: async ({ context, location }) => {
		const session = await loadAppSession(context.queryClient);
		if (!session) {
			throw redirect({
				to: "/login",
				search: { redirect: location.href },
			});
		}
		return { session };
	},
	component: () => {
		const { session } = Route.useRouteContext();
		const Support = getAdminSupportBanner();
		return Support && session.user.role === "admin" ? (
			<Support>
				<Outlet />
			</Support>
		) : (
			<Outlet />
		);
	},
	errorComponent: (props) => <RouteError {...props} fullscreen />,
	pendingComponent: () => <RoutePending fullscreen />,
});
