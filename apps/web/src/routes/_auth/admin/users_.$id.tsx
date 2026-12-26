import { createFileRoute } from "@tanstack/react-router";
import { UserDetails } from "@/features/ops-console/details";

export const Route = createFileRoute("/_auth/admin/users_/$id")({
	component: UserRoute,
});

function UserRoute() {
	const { id } = Route.useParams();
	return <UserDetails key={id} id={id} />;
}
