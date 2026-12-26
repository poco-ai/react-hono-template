import type { OauthClientDto } from "@workspace/shared";
import { and, desc, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { runBatch } from "../../../db/run-batch";
import {
	oauthAccessToken,
	oauthClient,
	oauthClientAssertion,
	oauthConsent,
	oauthRefreshToken,
} from "../../../db/schema";
import type { Database } from "../../../db/types";

const safeClientSelection = {
	clientId: oauthClient.clientId,
	name: oauthClient.name,
	uri: oauthClient.uri,
	redirectUris: oauthClient.redirectUris,
	postLogoutRedirectUris: oauthClient.postLogoutRedirectUris,
	scopes: oauthClient.scopes,
	skipConsent: oauthClient.skipConsent,
	disabled: oauthClient.disabled,
	tokenEndpointAuthMethod: oauthClient.tokenEndpointAuthMethod,
	grantTypes: oauthClient.grantTypes,
	requirePKCE: oauthClient.requirePKCE,
	hasClientSecret: isNotNull(oauthClient.clientSecret),
	userId: oauthClient.userId,
	createdAt: oauthClient.createdAt,
	updatedAt: oauthClient.updatedAt,
};

type SafeClientRow = {
	clientId: string;
	name: string | null;
	uri: string | null;
	redirectUris: string[];
	postLogoutRedirectUris: string[] | null;
	scopes: string[] | null;
	skipConsent: boolean | null;
	disabled: boolean;
	tokenEndpointAuthMethod: string | null;
	grantTypes: string[] | null;
	requirePKCE: boolean | null;
	hasClientSecret: unknown;
	userId: string | null;
	createdAt: Date | null;
	updatedAt: Date | null;
};

const toDto = (row: SafeClientRow): OauthClientDto => ({
	clientId: row.clientId,
	name: row.name,
	uri: row.uri,
	redirectUris: row.redirectUris ?? [],
	postLogoutRedirectUris: row.postLogoutRedirectUris ?? [],
	scopes: row.scopes ?? [],
	skipConsent: Boolean(row.skipConsent),
	disabled: Boolean(row.disabled),
	tokenEndpointAuthMethod: row.tokenEndpointAuthMethod ?? "client_secret_basic",
	grantTypes: row.grantTypes ?? ["authorization_code", "refresh_token"],
	requirePKCE: row.requirePKCE ?? true,
	hasClientSecret: Boolean(row.hasClientSecret),
	userId: row.userId,
	createdAt: row.createdAt ? row.createdAt.toISOString() : null,
	updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
});

export type OauthClientUpdatePatch = {
	name?: string;
	uri?: string | null;
	redirectUris?: string[];
	postLogoutRedirectUris?: string[];
	scopes?: string[];
	clientCredentialsScopes?: string[];
	skipConsent?: boolean;
	grantTypes?: string[];
	requirePKCE?: boolean;
	disabled?: boolean;
};

export const createOauthClientDao = (db: Database) => ({
	/** Lists every OAuth client with safe metadata only (never selects `clientSecret`). */
	list: async (): Promise<OauthClientDto[]> => {
		const rows = await db
			.select(safeClientSelection)
			.from(oauthClient)
			.orderBy(
				sql`case when ${oauthClient.createdAt} is null then 1 else 0 end`,
				desc(oauthClient.createdAt),
				desc(oauthClient.id),
			);
		return rows.map(toDto);
	},

	findByClientId: async (clientId: string): Promise<OauthClientDto | null> => {
		const rows = await db
			.select(safeClientSelection)
			.from(oauthClient)
			.where(eq(oauthClient.clientId, clientId))
			.limit(1);
		const row = rows[0];
		return row ? toDto(row) : null;
	},

	update: async (
		clientId: string,
		patch: OauthClientUpdatePatch,
	): Promise<OauthClientDto | null> => {
		const now = new Date(Math.floor(Date.now() / 1000) * 1000);
		await db
			.update(oauthClient)
			.set({
				...patch,
				updatedAt: now,
			})
			.where(eq(oauthClient.clientId, clientId));
		const rows = await db
			.select(safeClientSelection)
			.from(oauthClient)
			.where(eq(oauthClient.clientId, clientId))
			.limit(1);
		const row = rows[0];
		return row ? toDto(row) : null;
	},

	updateSecretHash: async (
		clientId: string,
		secretHash: string,
	): Promise<OauthClientDto | null> => {
		const now = new Date(Math.floor(Date.now() / 1000) * 1000);
		await db
			.update(oauthClient)
			.set({
				clientSecret: secretHash,
				updatedAt: now,
			})
			.where(eq(oauthClient.clientId, clientId));
		const rows = await db
			.select(safeClientSelection)
			.from(oauthClient)
			.where(eq(oauthClient.clientId, clientId))
			.limit(1);
		const row = rows[0];
		return row ? toDto(row) : null;
	},

	/**
	 * Deletes an OAuth client along with dependent tokens and consents in
	 * foreign-key-safe order (access tokens reference refresh tokens, and
	 * neither cascades from `oauth_client`).
	 */
	deleteByClientId: async (
		clientId: string,
	): Promise<OauthClientDto | null> => {
		const rows = await db
			.select(safeClientSelection)
			.from(oauthClient)
			.where(eq(oauthClient.clientId, clientId))
			.limit(1);
		const existing = rows[0];
		if (!existing) return null;

		await runBatch(db, (tx) => [
			tx
				.delete(oauthAccessToken)
				.where(eq(oauthAccessToken.clientId, clientId)),
			tx
				.delete(oauthRefreshToken)
				.where(eq(oauthRefreshToken.clientId, clientId)),
			tx.delete(oauthConsent).where(eq(oauthConsent.clientId, clientId)),
			tx.delete(oauthClient).where(eq(oauthClient.clientId, clientId)),
		]);

		return toDto(existing);
	},

	/** Bounded retention sweep for expired OAuth assertions and tokens. */
	deleteExpiredOauthRecords: async (
		now: Date,
		limit = 500,
	): Promise<{
		expiredOauthAssertions: number;
		expiredOauthAccessTokens: number;
		expiredOauthRefreshTokens: number;
	}> => {
		const assertions = await db
			.delete(oauthClientAssertion)
			.where(
				inArray(
					oauthClientAssertion.id,
					db
						.select({ id: oauthClientAssertion.id })
						.from(oauthClientAssertion)
						.where(lt(oauthClientAssertion.expiresAt, now))
						.limit(limit),
				),
			)
			.returning({ id: oauthClientAssertion.id });
		const accessTokens = await db
			.delete(oauthAccessToken)
			.where(
				inArray(
					oauthAccessToken.id,
					db
						.select({ id: oauthAccessToken.id })
						.from(oauthAccessToken)
						.where(
							and(
								isNotNull(oauthAccessToken.expiresAt),
								lt(oauthAccessToken.expiresAt, now),
							),
						)
						.limit(limit),
				),
			)
			.returning({ id: oauthAccessToken.id });
		const refreshTokens = await db
			.delete(oauthRefreshToken)
			.where(
				inArray(
					oauthRefreshToken.id,
					db
						.select({ id: oauthRefreshToken.id })
						.from(oauthRefreshToken)
						.where(
							and(
								isNotNull(oauthRefreshToken.expiresAt),
								lt(oauthRefreshToken.expiresAt, now),
								sql`not exists (
									select 1 from ${oauthAccessToken}
									where ${oauthAccessToken.refreshId} = ${oauthRefreshToken.id}
										and (${oauthAccessToken.expiresAt} is null or ${oauthAccessToken.expiresAt} >= ${now.getTime()})
								)`,
							),
						)
						.limit(limit),
				),
			)
			.returning({ id: oauthRefreshToken.id });
		return {
			expiredOauthAssertions: assertions.length,
			expiredOauthAccessTokens: accessTokens.length,
			expiredOauthRefreshTokens: refreshTokens.length,
		};
	},
});

export type OauthClientDao = ReturnType<typeof createOauthClientDao>;
