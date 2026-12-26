import { ApiError, ApiErrorCode } from "@workspace/shared";
import { and, desc, eq, lt } from "drizzle-orm";
import { z } from "zod";
import { isUniqueConstraintViolation } from "../../core/lib/db-errors";
import type { CacheStore } from "../../core/lib/kv/types";
import { isValidChannel, sendOpsMessage } from "../../core/lib/ops-channels";
import {
	OPS_CHANNELS,
	type OpsChannel,
	type OpsCredential,
} from "../../core/lib/ports/ops";
import type { OpsSettingsEnvConfigPort } from "../../core/lib/ports/platform";
import type { AuditService } from "../../core/services/audit.service";
import { runBatch } from "../../db/run-batch";
import { auditEvents, opsChannelVersions as versions } from "../../db/schema";
import type { Database } from "../../db/types";
import { importChannelKey, openCredential, sealCredential } from "./vault";

const channelSchema = z.enum(OPS_CHANNELS);
const credentialSchema = z.strictObject({
	url: z.string().trim().max(512).optional(),
	secret: z.string().trim().max(256).optional(),
	token: z.string().trim().max(160).optional(),
	chatId: z.string().trim().max(32).optional(),
});
const revision = {
	channel: channelSchema,
	version: z.number().int().nonnegative().max(2_147_483_646),
};
export const checkSchema = z.strictObject({
	channel: channelSchema,
	credential: credentialSchema,
	send: z.boolean(),
});
export const updateSchema = z.discriminatedUnion("action", [
	z.strictObject({
		...revision,
		action: z.literal("publish"),
		label: z
			.string()
			.trim()
			.min(1)
			.max(40)
			.regex(/^[\p{L}\d _.-]+$/u),
		credential: credentialSchema,
	}),
	z.strictObject({
		...revision,
		action: z.literal("restore"),
		restoreVersion: z.number().int().positive(),
	}),
	z.strictObject({ ...revision, action: z.literal("revoke") }),
]);

type Revision = typeof versions.$inferSelect;
type Dependencies = {
	db: Database;
	audit: AuditService;
	cache: CacheStore;
	env?: OpsSettingsEnvConfigPort;
	deliveryEnabled: boolean;
	send?: typeof sendOpsMessage;
};
const conflict = () =>
	new ApiError(
		ApiErrorCode.CONFLICT,
		"Channel settings changed. Refresh and try again.",
	);
const invalid = () =>
	new ApiError(ApiErrorCode.VALIDATION, "Check channel settings.");
const normalize = (channel: OpsChannel, c: OpsCredential): OpsCredential => {
	switch (channel) {
		case "telegram":
			return { token: c.token, chatId: c.chatId };
		case "feishu":
			return { url: c.url, secret: c.secret };
		default:
			return { url: c.url };
	}
};

export function createOpsSettingsService({
	db,
	audit,
	cache,
	env = {},
	deliveryEnabled,
	send = sendOpsMessage,
}: Dependencies) {
	const disabled = env.OPS_SETTINGS_DISABLED === "true";
	// Lazy initialization keeps the Worker module scope free from async I/O.
	let current: ReturnType<typeof importChannelKey> | undefined;
	let previous: ReturnType<typeof importChannelKey> | undefined;
	const primary = () => (current ??= importChannelKey(env.OPS_SETTINGS_KEY));
	const previousKey = () =>
		(previous ??= importChannelKey(env.OPS_SETTINGS_PREVIOUS_KEY));
	const rows = (channel: OpsChannel, limit = 10) =>
		db
			.select()
			.from(versions)
			.where(eq(versions.channel, channel))
			.orderBy(desc(versions.version))
			.limit(limit);
	const read = async (channel: OpsChannel, row: Revision) => {
		const key = await primary();
		if (disabled || !key || !row.ciphertext || row.channel !== channel)
			return null;
		const candidate = key.id === row.keyId ? key : await previousKey();
		if (!candidate || candidate.id !== row.keyId) return null;
		const credential = await openCredential(candidate, row, row.ciphertext);
		return credential && isValidChannel(channel, credential)
			? credential
			: null;
	};
	const resolveChannel = async (channel: OpsChannel) => {
		const [latest] = await rows(channel, 1);
		if (!latest) return undefined;
		return read(channel, latest);
	};
	const list = async () => {
		const active = await primary();
		const fallback = await previousKey();
		return {
			configured: Boolean(active),
			disabled,
			deliveryEnabled: deliveryEnabled && !disabled,
			channels: await Promise.all(
				OPS_CHANNELS.map(async (channel) => {
					const history = await rows(channel);
					const latest = history[0];
					const status = !latest
						? ("unmanaged" as const)
						: latest.ciphertext === null
							? ("revoked" as const)
							: (await read(channel, latest))
								? ("ready" as const)
								: ("unavailable" as const);
					let revoked = false;
					return {
						channel,
						version: latest?.version ?? 0,
						status,
						label: latest?.label ?? "",
						keyId: latest?.keyId ?? null,
						updatedAt: latest?.createdAt.toISOString() ?? null,
						history: history.map((row) => {
							revoked ||= row.ciphertext === null;
							return {
								version: row.version,
								label: row.label,
								createdAt: row.createdAt.toISOString(),
								canRestore:
									!revoked &&
									row.version !== latest.version &&
									!!active &&
									!disabled &&
									(row.keyId === active.id || row.keyId === fallback?.id),
							};
						}),
					};
				}),
			),
		};
	};
	const check = async (actorId: string, input: z.infer<typeof checkSchema>) => {
		const { channel, credential } = input;
		if (!isValidChannel(channel, credential))
			return { status: "invalid" as const, latencyMs: 0 };
		if (!input.send) return { status: "valid" as const, latencyMs: 0 };
		if (!deliveryEnabled || disabled || !(await primary()))
			return { status: "disabled" as const, latencyMs: 0 };
		const key = `ops:test:${actorId}:${channel}`;
		if (await cache.get(key))
			throw new ApiError(
				ApiErrorCode.RATE_LIMITED,
				"Wait before testing again.",
			);
		if (!(await cache.set(key, true, { ttlSeconds: 60 })))
			throw new ApiError(
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"Channel test unavailable.",
			);
		await audit.record({
			orgId: null,
			actorId,
			actorType: "user",
			action: "ops.settings.test",
			targetType: "channel",
			targetId: channel,
		});
		const start = Date.now();
		const { status } = await send(
			channel,
			credential,
			"[Test] Operations channel connectivity check.",
		);
		const latencyMs = Date.now() - start;
		await audit.record({
			orgId: null,
			actorId,
			actorType: "user",
			action: "ops.settings.test",
			targetType: "channel",
			targetId: channel,
			after: { status, latencyMs },
		});
		return { status, latencyMs };
	};
	const update = async (
		actorId: string,
		input: z.infer<typeof updateSchema>,
	) => {
		const { channel, action } = input;
		const history = await rows(channel);
		const latest = history[0];
		if ((latest?.version ?? 0) !== input.version) throw conflict();
		const version = input.version + 1;
		let label = latest?.label ?? "";
		let ciphertext: string | null = null;
		let keyId: string | null = null;
		if (action !== "revoke") {
			const key = await primary();
			if (disabled || !key)
				throw new ApiError(
					ApiErrorCode.SERVICE_UNAVAILABLE,
					"Channel vault is unavailable.",
				);
			let credential: OpsCredential;
			if (action === "publish") {
				label = input.label;
				credential = normalize(channel, input.credential);
			} else {
				const index = history.findIndex(
					(row) => row.version === input.restoreVersion,
				);
				if (
					index < 1 ||
					history.slice(0, index + 1).some((row) => !row.ciphertext)
				)
					throw invalid();
				const row = history[index];
				const restored = await read(channel, row);
				if (!restored) throw invalid();
				label = row.label;
				credential = restored;
			}
			if (!isValidChannel(channel, credential)) throw invalid();
			keyId = key.id;
			ciphertext = await sealCredential(
				key,
				{ channel, version, label },
				credential,
			);
		}
		const event = audit.prepare({
			orgId: null,
			actorId,
			actorType: "user",
			action:
				action === "revoke" ? "ops.settings.revoke" : "ops.settings.publish",
			targetType: "channel",
			targetId: channel,
			after: { version, action, keyId },
		});
		try {
			await runBatch(db, (tx) => [
				tx
					.insert(versions)
					.values({ channel, version, label, ciphertext, keyId, actorId }),
				tx.insert(auditEvents).values(event),
				// Keep only recoverable revisions. Revocation also destroys earlier ciphertext.
				tx
					.delete(versions)
					.where(
						and(
							eq(versions.channel, channel),
							lt(versions.version, action === "revoke" ? version : version - 9),
						),
					),
			]);
		} catch (err) {
			if (isUniqueConstraintViolation(err)) throw conflict();
			throw new ApiError(
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"Unable to save private settings.",
			);
		}
		return { version };
	};
	return { resolveChannel, list, check, update };
}
export type OpsSettingsService = ReturnType<typeof createOpsSettingsService>;
