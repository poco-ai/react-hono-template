import { createFileRoute } from "@tanstack/react-router";
import { AdminAlertsPage } from "@/features/ops-alerts/page";

export const Route = createFileRoute("/_auth/admin/alerts")({
	component: AdminAlertsPage,
});
