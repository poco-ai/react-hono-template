import { BellRing } from "lucide-react";
import type { WebFeatureDecl } from "@/features/web-types";
import { AlertSignal } from "./signal";
export const opsAlertsWeb: WebFeatureDecl = {
	id: "ops-alerts",
	i18nNamespaces: ["opsAlerts"],
	adminNav: () => [
		{
			id: "alerts",
			to: "/admin/alerts",
			icon: BellRing,
			labelKey: "nav.alerts",
		},
	],
	adminSignal: AlertSignal,
};
