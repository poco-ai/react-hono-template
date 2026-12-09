import { createAuthPlugin } from "@better-auth-ui/core";
import {
	organizationPlugin as coreOrganizationPlugin,
	type OrganizationLocalization,
	type OrganizationPluginOptions,
} from "@better-auth-ui/core/plugins/organization";
import { Briefcase } from "lucide-react";

import { AcceptInvitation } from "@/components/auth/organization/accept-invitation";
import { OrganizationsSettings } from "@/components/auth/organization/organizations-settings";

import type { WebMediaActions } from "@/features/web-types";

type ScopedLogoActions = Pick<
	WebMediaActions,
	"uploadOrganizationLogo" | "deleteOrganizationLogo"
>;

export const organizationPlugin = createAuthPlugin(
	coreOrganizationPlugin.id,
	({
		organizationMedia,
		...options
	}: OrganizationPluginOptions & {
		organizationMedia?: ScopedLogoActions;
	} = {}) => {
		const core = coreOrganizationPlugin(options);

		return {
			...core,
			organizationMedia,
			localization: core.localization as OrganizationLocalization,
			views: {
				auth: { acceptInvitation: AcceptInvitation },
			},
			settingsTabs: [
				{
					view: "organizations",
					label: (
						<>
							<Briefcase className="text-muted-foreground" />
							{core.localization.organizations}
						</>
					),
					component: OrganizationsSettings,
				},
			],
		};
	},
);
