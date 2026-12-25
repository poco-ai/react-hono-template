import {
	adminClient,
	emailOTPClient,
	organizationClient,
} from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// Better Auth 1.7.30 exposes no genericOAuthClient() plugin; providers
// registered via server-side genericOAuth() use authClient.signIn.social().
export const authClient = createAuthClient({
	baseURL: import.meta.env?.VITE_API_URL || undefined,
	fetchOptions: { credentials: "include" },
	plugins: [adminClient(), organizationClient(), emailOTPClient()],
});
