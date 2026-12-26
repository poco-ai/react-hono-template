import type { WebFeatureDecl } from "@/features/web-types";
import { SupportBanner, ViewAs } from "./support-view";

export const supportViewWeb: WebFeatureDecl = {
	id: "support-view",
	i18nNamespaces: ["supportView"],
	adminViewAs: ViewAs,
	adminSupportBanner: SupportBanner,
};
