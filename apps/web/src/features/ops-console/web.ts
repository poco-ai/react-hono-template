import { ScrollText } from "lucide-react";
import type { WebFeatureDecl } from "@/features/web-types";
import { DetailLink } from "./details";
import { Overview } from "./overview";

export const opsConsoleWeb: WebFeatureDecl = {
	id: "ops-console",
	i18nNamespaces: ["opsConsole"],
	adminOverview: Overview,
	adminDetailLink: DetailLink,
	adminNav: () => [
		{
			id: "audit",
			to: "/admin/audit",
			labelKey: "nav.adminAudit",
			icon: ScrollText,
		},
	],
};
