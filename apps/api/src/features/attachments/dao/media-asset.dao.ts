import {
	and,
	asc,
	eq,
	isNotNull,
	isNull,
	lt,
	ne,
	notInArray,
	sql,
} from "drizzle-orm";
import { sqlCast, sqlNow } from "../../../core/lib/sql-dialect";
import { uploadNotPendingError } from "../../../core/lib/storage/upload-flow";
import { mediaAssets } from "../../../db/schema";
import type { Database } from "../../../db/types";
import { type MediaKind, NON_QUOTA_MEDIA_KINDS } from "../lib/uploads";
import { registerPendingUpload } from "./pending-upload.dao";

export type MediaAssetRow = {
	id: string;
	orgId: string | null;
	ownerUserId: string | null;
	kind: string;
	key: string;
	filename: string | null;
	contentType: string;
	size: number;
	supersededAt: Date | null;
	createdAt: Date;
};

const numeric = (value: unknown) => Number(value ?? 0);

export const createMediaAssetDao = (db: Database) => ({
	findById: async (id: string): Promise<MediaAssetRow | null> => {
		const [row] = await db
			.select()
			.from(mediaAssets)
			.where(eq(mediaAssets.id, id))
			.limit(1);
		return row ?? null;
	},

	findByKey: async (key: string): Promise<MediaAssetRow | null> => {
		const [row] = await db
			.select()
			.from(mediaAssets)
			.where(eq(mediaAssets.key, key))
			.limit(1);
		return row ?? null;
	},

	existsByKey: async (key: string): Promise<boolean> => {
		const [row] = await db
			.select({ id: mediaAssets.id })
			.from(mediaAssets)
			.where(eq(mediaAssets.key, key))
			.limit(1);
		return !!row;
	},

	register: async ({
		asset,
		supersede,
		pendingKey,
		now,
	}: {
		asset: {
			id: string;
			orgId: string | null;
			ownerUserId: string | null;
			kind: MediaKind;
			key: string;
			filename: string | null;
			contentType: string;
			size: number;
		};
		supersede: { userId: string } | { orgId: string };
		pendingKey: string;
		now: Date;
	}): Promise<MediaAssetRow> => {
		const scope =
			"userId" in supersede
				? eq(mediaAssets.ownerUserId, supersede.userId)
				: eq(mediaAssets.orgId, supersede.orgId);
		// Insert, supersede the previous asset and drop the reservation in one
		// atomic batch so cleanup can never race a half-applied register.
		await registerPendingUpload(db, pendingKey, (tx, claimed) => [
			tx.insert(mediaAssets).select(
				tx
					.select({
						id: sqlCast(asset.id, "text").as("id"),
						orgId: sqlCast(asset.orgId, "text").as("org_id"),
						ownerUserId: sqlCast(asset.ownerUserId, "text").as("owner_user_id"),
						kind: sqlCast(asset.kind, "text").as("kind"),
						key: sqlCast(asset.key, "text").as("key"),
						filename: sqlCast(asset.filename, "text").as("filename"),
						contentType: sqlCast(asset.contentType, "text").as("content_type"),
						size: sqlCast(asset.size, "integer").as("size"),
						supersededAt: sqlCast(null, "bigint").as("superseded_at"),
						createdAt: sqlNow().as("created_at"),
					})
					.from(sql`(select 1) as _`)
					.where(claimed),
			),
			tx
				.update(mediaAssets)
				.set({ supersededAt: now })
				.where(
					and(
						claimed,
						scope,
						eq(mediaAssets.kind, asset.kind),
						isNull(mediaAssets.supersededAt),
						ne(mediaAssets.id, asset.id),
					),
				),
		]);
		const [row] = await db
			.select()
			.from(mediaAssets)
			.where(eq(mediaAssets.id, asset.id))
			.limit(1);
		if (!row) {
			throw uploadNotPendingError();
		}
		return row;
	},

	deleteById: async (id: string): Promise<boolean> => {
		const rows = await db
			.delete(mediaAssets)
			.where(eq(mediaAssets.id, id))
			.returning({ id: mediaAssets.id });
		return rows.length > 0;
	},

	sumActiveSizeByOrg: async (orgId: string): Promise<number> => {
		const [row] = await db
			.select({
				value: sql<number>`coalesce(sum(${mediaAssets.size}), 0)`,
			})
			.from(mediaAssets)
			.where(
				and(
					eq(mediaAssets.orgId, orgId),
					isNull(mediaAssets.supersededAt),
					notInArray(mediaAssets.kind, [...NON_QUOTA_MEDIA_KINDS]),
				),
			)
			.limit(1);
		return numeric(row?.value);
	},

	findSupersededBefore: async (
		before: Date,
		limit: number,
	): Promise<MediaAssetRow[]> => {
		return db
			.select()
			.from(mediaAssets)
			.where(
				and(
					isNotNull(mediaAssets.supersededAt),
					lt(mediaAssets.supersededAt, before),
				),
			)
			.orderBy(asc(mediaAssets.supersededAt))
			.limit(limit);
	},
});

export type MediaAssetDao = ReturnType<typeof createMediaAssetDao>;
