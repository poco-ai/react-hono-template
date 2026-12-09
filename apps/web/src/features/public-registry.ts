import { type ComponentType, lazy } from "react";
import type { WebMediaActions } from "./web-types";

/** Public routes can load these contributions without importing the workspace shell. */
const publicFeatures: {
	pricing?: () => Promise<{ default: ComponentType }>;
	media?: () => Promise<WebMediaActions>;
} = {
	// @feature:billing:start
	pricing: async () => ({
		default: (await import("./billing/components/landing-pricing"))
			.LandingPricing,
	}),
	// @feature:billing:end
	// @feature:attachments:start
	media: () => import("./attachments/data"),
	// @feature:attachments:end
};

export const LandingPricing = publicFeatures.pricing
	? lazy(publicFeatures.pricing)
	: null;

const loadMedia = () => {
	if (!publicFeatures.media)
		throw new Error("Attachments are not enabled in this project");
	return publicFeatures.media();
};

export const mediaActions: WebMediaActions = {
	uploadAvatar: async (file) => (await loadMedia()).uploadAvatar(file),
	deleteAvatar: async (url) =>
		(await publicFeatures.media?.())?.deleteAvatar(url),
	uploadOrganizationLogo: async (orgId, file) =>
		(await loadMedia()).uploadOrganizationLogo(orgId, file),
	deleteOrganizationLogo: async (orgId, url) =>
		(await publicFeatures.media?.())?.deleteOrganizationLogo(orgId, url),
};
