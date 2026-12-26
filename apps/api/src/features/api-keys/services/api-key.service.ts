import {
	ApiError,
	ApiErrorCode,
	type ApiKeyListQuery,
	type ApiKeyScope,
	type CreateApiKeyInput,
	normalizeApiKeyScopes,
} from "@workspace/shared";
import { randomBase64Url, sha256Hex } from "../../../core/lib/crypto";
import type { AuditService } from "../../../core/services/audit.service";
import type { ApiKeyDao } from "../dao/api-key.dao";
import type {
	ApiKeyDto,
	ApiKeyWithSecretDto,
	ListApiKeysDto,
} from "../dto/api-key.dto";

const KEY_PREFIX = "sk_";
const KEY_PREFIX_DISPLAY_LENGTH = 8;
export const MAX_ACTIVE_API_KEYS_PER_ORG = 20;
// Existing integrations rely on read+write access; admin must be explicit.
const DEFAULT_CREATED_SCOPES: ApiKeyScope[] = ["read", "write"];

export const createApiKeyService = (
	dao: ApiKeyDao,
	audit?: Pick<AuditService, "record">,
) => ({
	createApiKey: async (
		orgId: string,
		createdById: string,
		input: CreateApiKeyInput,
	): Promise<ApiKeyWithSecretDto> => {
		if (dao.countActiveByOrg) {
			const active = await dao.countActiveByOrg(orgId);
			if (active >= MAX_ACTIVE_API_KEYS_PER_ORG) {
				throw new ApiError(
					ApiErrorCode.PLAN_LIMIT_EXCEEDED,
					`Maximum of ${MAX_ACTIVE_API_KEYS_PER_ORG} active API keys per organization reached.`,
				);
			}
		}
		const key = `${KEY_PREFIX}${randomBase64Url(32)}`;
		const keyHash = await sha256Hex(key);
		const scopes = input.scopes
			? normalizeApiKeyScopes(input.scopes)
			: [...DEFAULT_CREATED_SCOPES];
		const apiKey = await dao.create({
			id: crypto.randomUUID(),
			orgId,
			name: input.name,
			prefix: key.slice(0, KEY_PREFIX_DISPLAY_LENGTH),
			keyHash,
			scopes,
			createdById,
		});
		await audit?.record({
			orgId,
			actorType: "user",
			actorId: createdById,
			action: "apikey.created",
			targetType: "api_key",
			targetId: apiKey.id,
			after: { name: apiKey.name, prefix: apiKey.prefix, scopes },
		});
		return { ...apiKey, key };
	},

	listApiKeys: (
		orgId: string,
		query: ApiKeyListQuery,
	): Promise<ListApiKeysDto> =>
		dao.listByOrg(orgId, query.page, query.pageSize),

	revokeApiKey: async (
		orgId: string,
		keyId: string,
		actorId?: string,
	): Promise<ApiKeyDto> => {
		const existing = await dao.findById(orgId, keyId);
		if (!existing) {
			throw new ApiError(
				ApiErrorCode.API_KEY_NOT_FOUND,
				`API key ${keyId} not found`,
			);
		}
		await dao.revoke(orgId, keyId);
		await audit?.record({
			orgId,
			actorType: "user",
			actorId: actorId ?? existing.createdById,
			action: "apikey.revoked",
			targetType: "api_key",
			targetId: existing.id,
			before: { name: existing.name, prefix: existing.prefix },
		});
		return { ...existing, revokedAt: new Date().toISOString() };
	},
});

export type ApiKeyService = ReturnType<typeof createApiKeyService>;
