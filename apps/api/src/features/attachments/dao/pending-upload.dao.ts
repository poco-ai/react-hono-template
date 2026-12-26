import {
	and,
	asc,
	eq,
	exists,
	gt,
	inArray,
	isNull,
	lt,
	notInArray,
	type SQL,
	sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { sqlCast, sqlNow } from "../../../core/lib/sql-dialect";
import { organization } from "../../../db/auth-schema";
import { runBatch } from "../../../db/run-batch";
import { attachments, mediaAssets, pendingUploads } from "../../../db/schema";
import type { Database } from "../../../db/types";
import {
	NON_QUOTA_MEDIA_KINDS,
	QUOTA_UPLOAD_KINDS,
	type UploadKind,
} from "../lib/uploads";

export type PendingUploadRow = {
	id: string;
	key: string;
	kind: string;
	orgId: string | null;
	userId: string;
	targetId: string | null;
	declaredSize: number;
	contentType: string;
	expiresAt: Date;
	createdAt: Date;
};

const numeric = (value: unknown) => Number(value ?? 0);

/** A register may spend time inspecting S3. Recheck and consume its reservation
 * inside the same transaction as all asset and activity writes. */
export async function registerPendingUpload(
	db: Database,
	key: string,
	write: (tx: Database, claimed: SQL) => BatchItem<"sqlite">[],
) {
	const receipt = crypto.randomUUID();
	await runBatch(db, (tx) => {
		const ownsReservation = eq(pendingUploads.id, receipt);
		const claimed = exists(
			tx
				.select({ id: pendingUploads.id })
				.from(pendingUploads)
				.where(ownsReservation),
		);
		return [
			tx
				.update(pendingUploads)
				.set({ id: receipt })
				.where(
					and(
						eq(pendingUploads.key, key),
						gt(pendingUploads.expiresAt, sqlNow()),
					),
				),
			...write(tx, claimed),
			tx.delete(pendingUploads).where(ownsReservation),
		];
	});
}

export const createPendingUploadDao = (db: Database) => ({
	create: async (data: {
		id: string;
		key: string;
		kind: UploadKind;
		orgId: string | null;
		userId: string;
		targetId: string | null;
		declaredSize: number;
		contentType: string;
		expiresAt: Date;
	}): Promise<void> => {
		await db.insert(pendingUploads).values(data);
	},

	/**
	 * Serializes independent-mode storage byte and per-target count checks on
	 * the organization row (PG row lock / D1 atomic batch) so concurrent
	 * presigns cannot overshoot the limit.
	 */
	createWithQuota: async (
		data: {
			id: string;
			key: string;
			kind: "issue_attachment" | "comment_attachment";
			orgId: string;
			userId: string;
			targetId: string;
			declaredSize: number;
			contentType: string;
			expiresAt: Date;
		},
		quota: {
			maxStorageBytes: number | null;
			maxTargetCount: number;
		},
	): Promise<boolean> => {
		const storageOk =
			quota.maxStorageBytes === null || quota.maxStorageBytes < 0
				? sql`1 = 1`
				: sql`(
					coalesce((select sum(${attachments.size}) from ${attachments} where ${attachments.orgId} = ${data.orgId}), 0)
					+ coalesce((select sum(${pendingUploads.declaredSize}) from ${pendingUploads} where ${pendingUploads.orgId} = ${data.orgId} and ${pendingUploads.expiresAt} > ${sqlNow()} and ${inArray(pendingUploads.kind, [...QUOTA_UPLOAD_KINDS])}), 0)
					+ coalesce((select sum(${mediaAssets.size}) from ${mediaAssets} where ${mediaAssets.orgId} = ${data.orgId} and ${isNull(mediaAssets.supersededAt)} and ${notInArray(mediaAssets.kind, [...NON_QUOTA_MEDIA_KINDS])}), 0)
					+ ${data.declaredSize}
				) <= ${quota.maxStorageBytes}`;
		const existingTargetCount =
			data.kind === "issue_attachment"
				? sql`coalesce((select count(*) from ${attachments} where ${attachments.orgId} = ${data.orgId} and ${attachments.issueId} = ${data.targetId} and ${isNull(attachments.commentId)}), 0)`
				: sql`coalesce((select count(*) from ${attachments} where ${attachments.orgId} = ${data.orgId} and ${attachments.commentId} = ${data.targetId}), 0)`;
		const targetOk =
			quota.maxTargetCount < 0
				? sql`1 = 1`
				: sql`(
					${existingTargetCount}
					+ coalesce((select count(*) from ${pendingUploads} where ${pendingUploads.orgId} = ${data.orgId} and ${pendingUploads.kind} = ${data.kind} and ${pendingUploads.targetId} = ${data.targetId} and ${pendingUploads.expiresAt} > ${sqlNow()}), 0)
					+ 1
				) <= ${quota.maxTargetCount}`;

		await runBatch(db, (tx) => [
			tx
				.update(organization)
				.set({ frozen: sql`${organization.frozen}` })
				.where(eq(organization.id, data.orgId)),
			tx.insert(pendingUploads).select(
				tx
					.select({
						id: sqlCast(data.id, "text").as("id"),
						key: sqlCast(data.key, "text").as("key"),
						kind: sqlCast(data.kind, "text").as("kind"),
						orgId: sqlCast(data.orgId, "text").as("org_id"),
						userId: sqlCast(data.userId, "text").as("user_id"),
						targetId: sqlCast(data.targetId, "text").as("target_id"),
						declaredSize: sqlCast(data.declaredSize, "integer").as(
							"declared_size",
						),
						contentType: sqlCast(data.contentType, "text").as("content_type"),
						expiresAt: sqlCast(data.expiresAt.getTime(), "bigint").as(
							"expires_at",
						),
						createdAt: sqlNow().as("created_at"),
					})
					.from(sql`(select 1) as _`)
					.where(and(storageOk, targetOk)),
			),
		]);
		const [inserted] = await db
			.select({ id: pendingUploads.id })
			.from(pendingUploads)
			.where(eq(pendingUploads.id, data.id))
			.limit(1);
		return Boolean(inserted);
	},

	findByKey: async (key: string): Promise<PendingUploadRow | null> => {
		const [row] = await db
			.select()
			.from(pendingUploads)
			.where(eq(pendingUploads.key, key))
			.limit(1);
		return row ?? null;
	},

	deleteByKey: async (key: string): Promise<void> => {
		await db.delete(pendingUploads).where(eq(pendingUploads.key, key));
	},

	// Register and cleanup contend on the same row. Pin the expiry in the past
	// so even an older in-flight registration cannot consume it after cleanup wins.
	claimExpired: async (key: string, now: Date): Promise<boolean> => {
		const rows = await db
			.update(pendingUploads)
			.set({ expiresAt: new Date(0) })
			.where(
				and(eq(pendingUploads.key, key), lt(pendingUploads.expiresAt, now)),
			)
			.returning({ id: pendingUploads.id });
		return rows.length > 0;
	},

	deleteByKeyIfExpired: async (key: string, now: Date): Promise<boolean> => {
		const rows = await db
			.delete(pendingUploads)
			.where(
				and(eq(pendingUploads.key, key), lt(pendingUploads.expiresAt, now)),
			)
			.returning({ key: pendingUploads.key });
		return rows.length > 0;
	},

	findExpired: async (
		now: Date,
		limit: number,
	): Promise<PendingUploadRow[]> => {
		return db
			.select()
			.from(pendingUploads)
			.where(lt(pendingUploads.expiresAt, now))
			.orderBy(asc(pendingUploads.expiresAt))
			.limit(limit);
	},

	sumDeclaredSizeByOrg: async (orgId: string, now: Date): Promise<number> => {
		const [row] = await db
			.select({
				value: sql<number>`coalesce(sum(${pendingUploads.declaredSize}), 0)`,
			})
			.from(pendingUploads)
			.where(
				and(
					eq(pendingUploads.orgId, orgId),
					gt(pendingUploads.expiresAt, now),
					inArray(pendingUploads.kind, [...QUOTA_UPLOAD_KINDS]),
				),
			)
			.limit(1);
		return numeric(row?.value);
	},

	countByTarget: async (
		orgId: string,
		kind: UploadKind,
		targetId: string,
		now: Date,
	): Promise<number> => {
		const [row] = await db
			.select({
				value: sql<number>`count(*)`,
			})
			.from(pendingUploads)
			.where(
				and(
					eq(pendingUploads.orgId, orgId),
					eq(pendingUploads.kind, kind),
					eq(pendingUploads.targetId, targetId),
					gt(pendingUploads.expiresAt, now),
				),
			)
			.limit(1);
		return numeric(row?.value);
	},
});

export type PendingUploadDao = ReturnType<typeof createPendingUploadDao>;
