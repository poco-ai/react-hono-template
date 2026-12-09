import {
	and,
	asc,
	eq,
	exists,
	gt,
	inArray,
	lt,
	type SQL,
	sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { sqlNow } from "../../../core/lib/sql-dialect";
import { runBatch } from "../../../db/run-batch";
import { pendingUploads } from "../../../db/schema";
import type { Database } from "../../../db/types";
import { QUOTA_UPLOAD_KINDS, type UploadKind } from "../lib/uploads";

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
