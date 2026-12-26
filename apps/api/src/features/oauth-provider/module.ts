import type { FeatureModule } from "../../core/compose";
import type { FullFeatureContext } from "../../feature-context";
import { resolveOauthProviderConfig } from "./config";
import { createOauthClientDao } from "./dao/oauth-client.dao";
import { createAdminOauthClientRoutes } from "./routes/admin-oauth-clients";
import { createOauthClientService } from "./services/oauth-client.service";

export type OauthProviderDaos = {
	oauthClientDao: ReturnType<typeof createOauthClientDao>;
};

/**
 * Standalone OAuth 2.1 / OIDC identity provider (IdP) feature slice.
 * Owns the `jwks` and `oauth_*` tables, resolves `OAUTH_PROVIDER_*` env config
 * for `createAuth`, and exposes platform-admin CRUD for child app clients.
 */
export const oauthProviderModule = {
	id: "oauth-provider",
	platform: (env) => ({
		oauthProviderEnv: {
			OAUTH_PROVIDER_ENABLED: env.OAUTH_PROVIDER_ENABLED,
			OAUTH_LOGIN_PAGE: env.OAUTH_LOGIN_PAGE,
			OAUTH_CONSENT_PAGE: env.OAUTH_CONSENT_PAGE,
			OAUTH_DCR_ENABLED: env.OAUTH_DCR_ENABLED,
			OAUTH_SCOPES: env.OAUTH_SCOPES,
			APP_WEB_URL: env.APP_WEB_URL,
			BETTER_AUTH_URL: env.BETTER_AUTH_URL,
		},
	}),
	createDaos: ({ db }) => ({
		oauthClientDao: createOauthClientDao(db),
	}),
	register: (ctx) => {
		const config = resolveOauthProviderConfig(ctx.oauthProviderEnv);
		const oauthClientService = createOauthClientService({
			dao: ctx.daos.oauthClientDao,
			audit: ctx.core.auditService,
		});
		return {
			services: { oauthClientService },
			routes: [
				{
					phase: "admin",
					create: () =>
						createAdminOauthClientRoutes({
							oauthClients: oauthClientService,
						}),
				},
			],
			cleanupHandlers: [
				async (now: Date) =>
					ctx.daos.oauthClientDao.deleteExpiredOauthRecords(now, 500),
			],
			extras: {
				oauthProvider: { config },
			},
		};
	},
} satisfies FeatureModule<OauthProviderDaos, FullFeatureContext>;

export type OauthProviderContribution = ReturnType<
	typeof oauthProviderModule.register
> & {
	daos: OauthProviderDaos;
};
