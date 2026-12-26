import { createFileRoute } from "@tanstack/react-router";
import { PlatformAudit } from "@/features/ops-console/audit";

export const Route = createFileRoute("/_auth/admin/audit")({
	component: PlatformAudit,
});
