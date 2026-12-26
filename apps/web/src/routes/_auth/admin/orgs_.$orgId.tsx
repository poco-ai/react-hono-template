import { createFileRoute } from "@tanstack/react-router";
import { OrgDetails } from "@/features/ops-console/details";

export const Route = createFileRoute("/_auth/admin/orgs_/$orgId")({
	component: OrgRoute,
});

function OrgRoute() {
	const { orgId } = Route.useParams();
	return <OrgDetails key={orgId} orgId={orgId} />;
}
