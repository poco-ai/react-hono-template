import type { Context } from "hono";
import {
	DEFAULT_LOCAL_AUTH_CONFIG,
	publicRemoteAuthMetadata,
	type ResolvedAuthModeConfig,
} from "../lib/remote-auth";
import { ok } from "../lib/response";
import {
	enabledSocialProviders,
	type SocialProvidersConfig,
} from "../lib/social-providers";

export const createOAuthController = (
	social?: SocialProvidersConfig,
	authMode: ResolvedAuthModeConfig = DEFAULT_LOCAL_AUTH_CONFIG,
) => ({
	providers: (c: Context) =>
		ok(c, {
			providers: enabledSocialProviders(social),
			...publicRemoteAuthMetadata(authMode),
		}),
});
