import type { FeatureModule } from "../../core/compose";
import type { AnalyticsPort } from "../../core/lib/ports/analytics";
import { createV1App } from "./index";

/**
 * Public API (v1): the OpenAPI-documented, API-key-authenticated sub-app
 * mounted at `/api/v1`. The app factory parameter is typed `never` (the
 * slot type) — the combiner passes the fully composed Dependencies after
 * phase B.
 */
export const publicApiModule = {
	id: "public-api",
	register: () => ({
		extras: {
			publicApi: {
				createApp: (deps: never, analytics?: AnalyticsPort) =>
					createV1App(deps, analytics),
			},
		},
	}),
} satisfies FeatureModule;

export type PublicApiContribution = ReturnType<typeof publicApiModule.register>;
