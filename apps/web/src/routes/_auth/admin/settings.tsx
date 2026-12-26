import { createFileRoute } from "@tanstack/react-router";
import { OpsSettingsPage } from "@/features/ops-settings/settings-page";

export const Route = createFileRoute("/_auth/admin/settings")({
	component: OpsSettingsPage,
});
