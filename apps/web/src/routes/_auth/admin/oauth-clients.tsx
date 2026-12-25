import { createFileRoute } from "@tanstack/react-router";
import { AdminOauthClientsPage } from "@/pages/admin-oauth-clients";

export const Route = createFileRoute("/_auth/admin/oauth-clients")({
	component: AdminOauthClientsPage,
});
