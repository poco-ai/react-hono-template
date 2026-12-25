import { z } from "zod";

export const OAUTH_TOKEN_ENDPOINT_AUTH_METHODS = [
	"client_secret_basic",
	"client_secret_post",
	"none",
] as const;

export type OauthTokenEndpointAuthMethod =
	(typeof OAUTH_TOKEN_ENDPOINT_AUTH_METHODS)[number];

export const OAUTH_GRANT_TYPES = [
	"authorization_code",
	"refresh_token",
	"client_credentials",
] as const;

export type OauthGrantType = (typeof OAUTH_GRANT_TYPES)[number];

export const DEFAULT_OAUTH_CLIENT_SCOPES = [
	"openid",
	"profile",
	"email",
	"offline_access",
] as const;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

const isAllowedOauthUrl = (
	value: string,
	{ disallowFragment }: { disallowFragment: boolean },
): { ok: true } | { ok: false; message: string } => {
	const trimmed = value.trim();
	if (!trimmed) return { ok: false, message: "URL is required" };
	if (/\s/.test(trimmed)) {
		return { ok: false, message: "URL must not contain whitespace" };
	}
	if (trimmed.includes("*")) {
		return { ok: false, message: "URL must not contain wildcards" };
	}
	if (disallowFragment && trimmed.includes("#")) {
		return { ok: false, message: "Redirect URI must not contain a fragment" };
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { ok: false, message: "Must be a valid absolute URL" };
	}
	if (parsed.username || parsed.password) {
		return { ok: false, message: "URL must not contain credentials" };
	}
	if (parsed.protocol === "https:") {
		return parsed.hostname
			? { ok: true }
			: { ok: false, message: "URL must include a hostname" };
	}
	if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)) {
		return { ok: true };
	}
	return {
		ok: false,
		message: "URL must use https: (or http: on localhost/127.0.0.1/[::1] only)",
	};
};

export const oauthRedirectUriSchema = z
	.string()
	.trim()
	.min(1, "Redirect URI is required")
	.max(2048, "Redirect URI is too long")
	.superRefine((value, ctx) => {
		const check = isAllowedOauthUrl(value, { disallowFragment: true });
		if (!check.ok) {
			ctx.addIssue({ code: "custom", message: check.message });
		}
	});

export const oauthClientUriSchema = z
	.string()
	.trim()
	.max(2048, "Client URI is too long")
	.superRefine((value, ctx) => {
		const check = isAllowedOauthUrl(value, { disallowFragment: false });
		if (!check.ok) {
			ctx.addIssue({ code: "custom", message: check.message });
		}
	});

const oauthScopeSchema = z
	.string()
	.trim()
	.min(1, "Scope must not be empty")
	.max(128, "Scope is too long")
	.regex(/^\S+$/, "Scope must not contain whitespace");

const uniqueStrings = (values: string[]) =>
	new Set(values).size === values.length;

export const createOauthClientSchema = z
	.object({
		name: z.string().trim().min(1, "Name is required").max(120),
		uri: oauthClientUriSchema.optional(),
		redirectUris: z
			.array(oauthRedirectUriSchema)
			.min(1, "At least one redirect URI is required")
			.max(20)
			.refine(uniqueStrings, "Redirect URIs must be unique"),
		postLogoutRedirectUris: z
			.array(oauthRedirectUriSchema)
			.max(20)
			.refine(uniqueStrings, "Post-logout redirect URIs must be unique")
			.optional()
			.default([]),
		scopes: z
			.array(oauthScopeSchema)
			.min(1, "At least one scope is required")
			.max(32)
			.refine(uniqueStrings, "Scopes must be unique")
			.optional()
			.default([...DEFAULT_OAUTH_CLIENT_SCOPES]),
		skipConsent: z.boolean().optional().default(false),
		tokenEndpointAuthMethod: z
			.enum(OAUTH_TOKEN_ENDPOINT_AUTH_METHODS)
			.optional()
			.default("client_secret_basic"),
		grantTypes: z
			.array(z.enum(OAUTH_GRANT_TYPES))
			.min(1, "At least one grant type is required")
			.refine(uniqueStrings, "Grant types must be unique")
			.optional()
			.default(["authorization_code", "refresh_token"]),
		requirePKCE: z.boolean().optional().default(true),
	})
	.superRefine((data, ctx) => {
		if (data.tokenEndpointAuthMethod === "none") {
			if (data.grantTypes.includes("client_credentials")) {
				ctx.addIssue({
					code: "custom",
					path: ["grantTypes"],
					message:
						"Public clients cannot use the client_credentials grant type",
				});
			}
			if (data.requirePKCE === false) {
				ctx.addIssue({
					code: "custom",
					path: ["requirePKCE"],
					message: "Public clients must require PKCE",
				});
			}
		}
	});

export const updateOauthClientSchema = z.object({
	name: z.string().trim().min(1, "Name is required").max(120).optional(),
	uri: oauthClientUriSchema.nullable().optional(),
	redirectUris: z
		.array(oauthRedirectUriSchema)
		.min(1, "At least one redirect URI is required")
		.max(20)
		.refine(uniqueStrings, "Redirect URIs must be unique")
		.optional(),
	postLogoutRedirectUris: z
		.array(oauthRedirectUriSchema)
		.max(20)
		.refine(uniqueStrings, "Post-logout redirect URIs must be unique")
		.optional(),
	scopes: z
		.array(oauthScopeSchema)
		.min(1, "At least one scope is required")
		.max(32)
		.refine(uniqueStrings, "Scopes must be unique")
		.optional(),
	skipConsent: z.boolean().optional(),
	grantTypes: z
		.array(z.enum(OAUTH_GRANT_TYPES))
		.min(1, "At least one grant type is required")
		.refine(uniqueStrings, "Grant types must be unique")
		.optional(),
	requirePKCE: z.boolean().optional(),
	disabled: z.boolean().optional(),
});

export type CreateOauthClientInput = z.infer<typeof createOauthClientSchema>;
export type UpdateOauthClientInput = z.infer<typeof updateOauthClientSchema>;

export type OauthClientDto = {
	clientId: string;
	name: string | null;
	uri: string | null;
	redirectUris: string[];
	postLogoutRedirectUris: string[];
	scopes: string[];
	skipConsent: boolean;
	disabled: boolean;
	tokenEndpointAuthMethod: string;
	grantTypes: string[];
	requirePKCE: boolean;
	hasClientSecret: boolean;
	userId: string | null;
	createdAt: string | null;
	updatedAt: string | null;
};

export type CreatedOauthClientDto = {
	client: OauthClientDto;
	clientSecret: string | null;
};

export type RotateOauthClientSecretDto = {
	clientId: string;
	clientSecret: string;
};
