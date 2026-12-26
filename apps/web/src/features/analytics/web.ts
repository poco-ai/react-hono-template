import { ChartNoAxesCombined } from "lucide-react";
import type { WebFeatureDecl } from "@/features/web-types";
import { GrowthSignal } from "./signal";

export const analyticsWeb: WebFeatureDecl = {
	id: "analytics",
	i18nNamespaces: ["growth"],
	adminNav: () => [
		{
			id: "growth",
			to: "/admin/growth",
			icon: ChartNoAxesCombined,
			labelKey: "nav.growth",
		},
	],
	adminSignal: GrowthSignal,
};
