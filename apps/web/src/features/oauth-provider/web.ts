import { KeyRound } from "lucide-react";
import type { WebFeatureDecl } from "@/features/web-types";

/** OAuth Provider: consent screen + platform admin OAuth clients management. */
export const oauthProviderWeb: WebFeatureDecl = {
	id: "oauth-provider",
	i18nNamespaces: ["oauthProvider"],
	adminNav: () => [
		{
			id: "oauth-clients",
			to: "/admin/oauth-clients",
			icon: KeyRound,
			labelKey: "nav.oauthClients",
		},
	],
};
