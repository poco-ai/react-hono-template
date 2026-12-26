import { SlidersHorizontal } from "lucide-react";
import type { WebFeatureDecl } from "@/features/web-types";
import { WorkspaceNotice } from "./workspace-notice";

export const opsSettingsWeb: WebFeatureDecl = {
	id: "ops-settings",
	i18nNamespaces: ["opsSettings"],
	adminNav: () => [
		{
			id: "ops-settings",
			to: "/admin/settings",
			labelKey: "nav.opsSettings",
			icon: SlidersHorizontal,
		},
	],
	workspaceBanner: WorkspaceNotice,
};
