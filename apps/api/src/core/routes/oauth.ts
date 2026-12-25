import { Hono } from "hono";
import { createOAuthController } from "../controllers/oauth.controller";
import type { ResolvedAuthModeConfig } from "../lib/remote-auth";
import type { SocialProvidersConfig } from "../lib/social-providers";

export const createOAuthRoutes = (
	social?: SocialProvidersConfig,
	authMode?: ResolvedAuthModeConfig,
) => {
	const oauthController = createOAuthController(social, authMode);
	return new Hono().get("/api/oauth/providers", (c) =>
		oauthController.providers(c),
	);
};
