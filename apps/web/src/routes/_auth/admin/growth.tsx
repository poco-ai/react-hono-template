import { createFileRoute } from "@tanstack/react-router";
import { GrowthPage } from "@/features/analytics/growth-page";

export const Route = createFileRoute("/_auth/admin/growth")({
	component: GrowthPage,
});
