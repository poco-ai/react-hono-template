import {
	ApiError,
	ApiErrorCode,
	type CreatedOauthClientDto,
	type CreateOauthClientInput,
	type OauthClientDto,
	type RotateOauthClientSecretDto,
	type UpdateOauthClientInput,
} from "@workspace/shared";
import { APIError } from "better-auth/api";
import type { Auth } from "../../../core/lib/auth";
import type { AuditService } from "../../../core/services/audit.service";
import type { OauthClientDao } from "../dao/oauth-client.dao";

type NativeOauthClientResponse = {
	client_id: string;
	client_secret?: string;
};

type OauthProviderAuthApi = {
	adminCreateOAuthClient?: (input: {
		headers: Headers;
		body: Record<string, unknown>;
	}) => Promise<NativeOauthClientResponse>;
	rotateClientSecret?: (input: {
		headers: Headers;
		body: { client_id: string };
	}) => Promise<NativeOauthClientResponse>;
};

const toBase64Url = (bytes: Uint8Array): string => {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};

const generateClientSecret = (): string => {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return toBase64Url(bytes);
};

/**
 * Matches `@better-auth/oauth-provider`'s default `storeClientSecret: "hashed"`
 * implementation (`defaultHasher`: SHA-256 encoded as unpadded base64url).
 * Used when a platform admin rotates a client created by a different admin or
 * without a `userId`, where the plugin's per-owner endpoint denies access.
 */
export const hashOauthClientSecret = async (
	secret: string,
): Promise<string> => {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(secret),
	);
	return toBase64Url(new Uint8Array(digest));
};

const auditSnapshot = (client: OauthClientDto): Record<string, unknown> => ({
	clientId: client.clientId,
	name: client.name,
	uri: client.uri,
	redirectUris: client.redirectUris,
	postLogoutRedirectUris: client.postLogoutRedirectUris,
	scopes: client.scopes,
	skipConsent: client.skipConsent,
	disabled: client.disabled,
	tokenEndpointAuthMethod: client.tokenEndpointAuthMethod,
	grantTypes: client.grantTypes,
	requirePKCE: client.requirePKCE,
});

const rethrowAuthError = (error: unknown): never => {
	if (error instanceof ApiError) throw error;
	if (error instanceof APIError) {
		const body = error.body as
			| { error_description?: string; message?: string; error?: string }
			| undefined;
		const message =
			body?.error_description ||
			body?.message ||
			error.message ||
			"OAuth error";
		if (error.statusCode === 401) {
			throw new ApiError(ApiErrorCode.UNAUTHORIZED, message);
		}
		if (error.statusCode === 403) {
			throw new ApiError(ApiErrorCode.FORBIDDEN, message);
		}
		if (error.statusCode === 404) {
			throw new ApiError(ApiErrorCode.NOT_FOUND, message);
		}
		throw new ApiError(ApiErrorCode.INVALID_PARAM, message);
	}
	throw error;
};

export const createOauthClientService = ({
	dao,
	audit,
}: {
	dao: OauthClientDao;
	audit: Pick<AuditService, "record">;
}) => ({
	list: (): Promise<OauthClientDto[]> => dao.list(),

	create: async ({
		auth,
		headers,
		actorId,
		input,
	}: {
		auth: Auth;
		headers: Headers;
		actorId: string;
		input: CreateOauthClientInput;
	}): Promise<CreatedOauthClientDto> => {
		const api = auth.api as unknown as OauthProviderAuthApi;
		if (typeof api.adminCreateOAuthClient !== "function") {
			throw new ApiError(
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"OAuth provider is disabled. Set OAUTH_PROVIDER_ENABLED=true or MCP_ENABLED=true.",
			);
		}

		const body: Record<string, unknown> = {
			client_name: input.name,
			redirect_uris: input.redirectUris,
			scope: input.scopes.join(" "),
			skip_consent: input.skipConsent,
			token_endpoint_auth_method: input.tokenEndpointAuthMethod,
			grant_types: input.grantTypes,
			require_pkce: input.requirePKCE,
		};
		if (input.uri) body.client_uri = input.uri;
		if (input.postLogoutRedirectUris.length > 0) {
			body.post_logout_redirect_uris = input.postLogoutRedirectUris;
		}
		if (
			input.tokenEndpointAuthMethod !== "none" &&
			input.grantTypes.includes("client_credentials")
		) {
			body.client_credentials_scopes = input.scopes;
		}

		let created: NativeOauthClientResponse;
		try {
			created = await api.adminCreateOAuthClient({ headers, body });
		} catch (error) {
			throw rethrowAuthError(error);
		}

		const client = await dao.findByClientId(created.client_id);
		if (!client) {
			throw new ApiError(
				ApiErrorCode.INTERNAL_ERROR,
				"Created OAuth client could not be loaded.",
			);
		}

		await audit.record({
			orgId: null,
			actorType: "user",
			actorId,
			action: "oauth_client.created",
			targetType: "oauth_client",
			targetId: client.clientId,
			after: auditSnapshot(client),
		});

		return {
			client,
			clientSecret: created.client_secret ?? null,
		};
	},

	update: async ({
		actorId,
		clientId,
		input,
	}: {
		actorId: string;
		clientId: string;
		input: UpdateOauthClientInput;
	}): Promise<OauthClientDto> => {
		const existing = await dao.findByClientId(clientId);
		if (!existing) {
			throw new ApiError(ApiErrorCode.NOT_FOUND, "OAuth client not found");
		}

		const effectiveGrantTypes = input.grantTypes ?? existing.grantTypes;
		const effectiveRequirePKCE = input.requirePKCE ?? existing.requirePKCE;
		if (existing.tokenEndpointAuthMethod === "none") {
			if (effectiveGrantTypes.includes("client_credentials")) {
				throw new ApiError(
					ApiErrorCode.INVALID_PARAM,
					"Public clients cannot use the client_credentials grant type",
				);
			}
			if (effectiveRequirePKCE === false) {
				throw new ApiError(
					ApiErrorCode.INVALID_PARAM,
					"Public clients must require PKCE",
				);
			}
		}

		const patch: Parameters<OauthClientDao["update"]>[1] = {};
		if (input.name !== undefined) patch.name = input.name;
		if (input.uri !== undefined) patch.uri = input.uri;
		if (input.redirectUris !== undefined)
			patch.redirectUris = input.redirectUris;
		if (input.postLogoutRedirectUris !== undefined) {
			patch.postLogoutRedirectUris = input.postLogoutRedirectUris;
		}
		if (input.scopes !== undefined) patch.scopes = input.scopes;
		if (input.skipConsent !== undefined) patch.skipConsent = input.skipConsent;
		if (input.grantTypes !== undefined) patch.grantTypes = input.grantTypes;
		if (input.requirePKCE !== undefined) patch.requirePKCE = input.requirePKCE;
		if (input.disabled !== undefined) patch.disabled = input.disabled;
		if (input.scopes !== undefined || input.grantTypes !== undefined) {
			const effectiveScopes = input.scopes ?? existing.scopes;
			patch.clientCredentialsScopes =
				existing.tokenEndpointAuthMethod !== "none" &&
				effectiveGrantTypes.includes("client_credentials")
					? effectiveScopes
					: [];
		}

		const updated = await dao.update(clientId, patch);
		if (!updated) {
			throw new ApiError(ApiErrorCode.NOT_FOUND, "OAuth client not found");
		}

		await audit.record({
			orgId: null,
			actorType: "user",
			actorId,
			action: "oauth_client.updated",
			targetType: "oauth_client",
			targetId: clientId,
			before: auditSnapshot(existing),
			after: auditSnapshot(updated),
		});

		return updated;
	},

	rotateSecret: async ({
		auth,
		headers,
		actorId,
		clientId,
	}: {
		auth: Auth;
		headers: Headers;
		actorId: string;
		clientId: string;
	}): Promise<RotateOauthClientSecretDto> => {
		const existing = await dao.findByClientId(clientId);
		if (!existing) {
			throw new ApiError(ApiErrorCode.NOT_FOUND, "OAuth client not found");
		}
		if (
			existing.tokenEndpointAuthMethod === "none" ||
			!existing.hasClientSecret
		) {
			throw new ApiError(
				ApiErrorCode.INVALID_PARAM,
				"Secret rotation is only available for confidential clients",
			);
		}

		let nextSecret: string | undefined;
		const api = auth.api as unknown as OauthProviderAuthApi;
		if (
			existing.userId === actorId &&
			typeof api.rotateClientSecret === "function"
		) {
			try {
				const rotated = await api.rotateClientSecret({
					headers,
					body: { client_id: clientId },
				});
				nextSecret = rotated.client_secret;
			} catch (error) {
				rethrowAuthError(error);
			}
		} else {
			// Cross-admin rotation (or clients with no userId owner).
			nextSecret = generateClientSecret();
			const secretHash = await hashOauthClientSecret(nextSecret);
			const updated = await dao.updateSecretHash(clientId, secretHash);
			if (!updated) {
				throw new ApiError(ApiErrorCode.NOT_FOUND, "OAuth client not found");
			}
		}

		if (!nextSecret) {
			throw new ApiError(
				ApiErrorCode.INTERNAL_ERROR,
				"Could not generate a new client secret.",
			);
		}

		await audit.record({
			orgId: null,
			actorType: "user",
			actorId,
			action: "oauth_client.secret_rotated",
			targetType: "oauth_client",
			targetId: clientId,
			before: null,
			after: { clientId },
		});

		return {
			clientId,
			clientSecret: nextSecret,
		};
	},

	remove: async ({
		actorId,
		clientId,
	}: {
		actorId: string;
		clientId: string;
	}): Promise<{ deleted: true; clientId: string }> => {
		const deleted = await dao.deleteByClientId(clientId);
		if (!deleted) {
			throw new ApiError(ApiErrorCode.NOT_FOUND, "OAuth client not found");
		}

		await audit.record({
			orgId: null,
			actorType: "user",
			actorId,
			action: "oauth_client.deleted",
			targetType: "oauth_client",
			targetId: clientId,
			before: auditSnapshot(deleted),
			after: null,
		});

		return { deleted: true, clientId };
	},
});

export type OauthClientService = ReturnType<typeof createOauthClientService>;
