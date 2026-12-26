import {
	and,
	count,
	desc,
	eq,
	inArray,
	isNull,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
	type ActivityInsert,
	activityInsertStatement,
	activityInsertWhenStatement,
} from "../../../core/dao/activity.dao";
import { queryInChunks } from "../../../core/dao/chunk";
import { sqlCast, sqlNow } from "../../../core/lib/sql-dialect";
import { uploadNotPendingError } from "../../../core/lib/storage/upload-flow";
import { user } from "../../../db/auth-schema";
import { getSqlDialect } from "../../../db/dialect";
import { runBatch } from "../../../db/run-batch";
import { attachments, comments } from "../../../db/schema";
import type { Database } from "../../../db/types";
import type { AttachmentDto } from "../dto/attachment.dto";
import { registerPendingUpload } from "./pending-upload.dao";

const ATTACHMENT_SELECT = {
	id: attachments.id,
	orgId: attachments.orgId,
	issueId: attachments.issueId,
	commentId: attachments.commentId,
	key: attachments.key,
	filename: attachments.filename,
	contentType: attachments.contentType,
	size: attachments.size,
	createdAt: attachments.createdAt,
	// Joined columns need unique SQL names — see drizzle-orm#6038.
	uploader: {
		id: user.id.as("uploader_user_id"),
		name: user.name.as("uploader_user_name"),
		email: user.email.as("uploader_user_email"),
		image: user.image.as("uploader_user_image"),
	},
};

type AttachmentJoinRow = {
	id: string;
	orgId: string;
	issueId: string;
	commentId: string | null;
	key: string;
	filename: string;
	contentType: string;
	size: number;
	createdAt: Date;
	uploader: {
		id: string;
		name: string;
		email: string;
		image: string | null;
	} | null;
};

const toAttachmentDto = (row: AttachmentJoinRow): AttachmentDto => ({
	...row,
	createdAt: row.createdAt.toISOString(),
});

export const createAttachmentDao = (db: Database) => ({
	listByIssue: async (
		orgId: string,
		issueId: string,
	): Promise<AttachmentDto[]> => {
		const rows = await db
			.select(ATTACHMENT_SELECT)
			.from(attachments)
			.leftJoin(user, eq(user.id, attachments.uploaderId))
			.where(
				and(
					eq(attachments.orgId, orgId),
					eq(attachments.issueId, issueId),
					isNull(attachments.commentId),
				),
			)
			.orderBy(desc(attachments.createdAt), desc(attachments.id));
		return rows.map(toAttachmentDto);
	},

	findById: async (
		orgId: string,
		id: string,
	): Promise<AttachmentDto | null> => {
		const [row] = await db
			.select(ATTACHMENT_SELECT)
			.from(attachments)
			.leftJoin(user, eq(user.id, attachments.uploaderId))
			.where(and(eq(attachments.orgId, orgId), eq(attachments.id, id)))
			.limit(1);
		return row ? toAttachmentDto(row) : null;
	},

	create: async (
		data: {
			id: string;
			orgId: string;
			issueId: string;
			commentId?: string | null;
			uploaderId: string | null;
			key: string;
			filename: string;
			contentType: string;
			size: number;
		},
		activity?: ActivityInsert,
		pendingKey?: string,
		extraStatements?: (tx: Database, claimed?: SQL) => BatchItem<"sqlite">[],
	): Promise<AttachmentDto> => {
		if (pendingKey) {
			await registerPendingUpload(db, pendingKey, (tx, claimed) => {
				const insert = tx.insert(attachments).select(
					tx
						.select({
							id: sqlCast(data.id, "text").as("id"),
							orgId: sqlCast(data.orgId, "text").as("org_id"),
							issueId: sqlCast(data.issueId, "text").as("issue_id"),
							uploaderId: sqlCast(data.uploaderId, "text").as("uploader_id"),
							commentId: sqlCast(data.commentId ?? null, "text").as(
								"comment_id",
							),
							key: sqlCast(data.key, "text").as("key"),
							filename: sqlCast(data.filename, "text").as("filename"),
							contentType: sqlCast(data.contentType, "text").as("content_type"),
							size: sqlCast(data.size, "integer").as("size"),
							createdAt: sqlNow().as("created_at"),
						})
						.from(sql`(select 1) as _`)
						.where(claimed),
				);
				return [
					insert,
					...(activity
						? [activityInsertWhenStatement(tx, activity, claimed)]
						: []),
					...(extraStatements ? extraStatements(tx, claimed) : []),
				];
			});
		} else {
			await runBatch(db, (tx) => {
				const insert = tx
					.insert(attachments)
					.values({ ...data, commentId: data.commentId ?? null });
				return [
					insert,
					...(activity ? [activityInsertStatement(tx, [activity])] : []),
					...(extraStatements ? extraStatements(tx) : []),
				];
			});
		}
		const [row] = await db
			.select()
			.from(attachments)
			.where(
				and(eq(attachments.orgId, data.orgId), eq(attachments.id, data.id)),
			)
			.limit(1);
		if (!row) {
			if (pendingKey) throw uploadNotPendingError();
			throw new Error(`Attachment ${data.id} not found after insert`);
		}
		let uploader: AttachmentJoinRow["uploader"] = null;
		if (row.uploaderId) {
			const [uploaderRow] = await db
				.select({
					id: user.id,
					name: user.name,
					email: user.email,
					image: user.image,
				})
				.from(user)
				.where(eq(user.id, row.uploaderId))
				.limit(1);
			uploader = uploaderRow ?? null;
		}
		return {
			id: row.id,
			orgId: row.orgId,
			issueId: row.issueId,
			commentId: row.commentId,
			key: row.key,
			filename: row.filename,
			contentType: row.contentType,
			size: row.size,
			uploader,
			createdAt: row.createdAt.toISOString(),
		};
	},

	delete: async (
		orgId: string,
		id: string,
		activity?: ActivityInsert,
	): Promise<{ id: string; key: string; size: number } | null> => {
		const scope = and(eq(attachments.orgId, orgId), eq(attachments.id, id));
		const txDb = db as unknown as {
			transaction?: <T>(fn: (tx: Database) => Promise<T>) => Promise<T>;
		};
		if (
			activity &&
			getSqlDialect() === "postgres" &&
			typeof txDb.transaction === "function"
		) {
			return txDb.transaction(async (tx) => {
				const rows = (await tx.delete(attachments).where(scope).returning({
					id: attachments.id,
					key: attachments.key,
					size: attachments.size,
				})) as { id: string; key: string; size: number }[];
				if (rows.length === 0) return null;
				await activityInsertStatement(tx, [activity]);
				return rows[0];
			});
		}
		const rowExists = sql`EXISTS (
			SELECT 1 FROM ${attachments}
			WHERE ${attachments.orgId} = ${orgId}
				AND ${attachments.id} = ${id}
		)`;
		const results = await runBatch(db, (tx) => {
			const statements: BatchItem<"sqlite">[] = [];
			if (activity) {
				statements.push(activityInsertWhenStatement(tx, activity, rowExists));
			}
			statements.push(
				tx.delete(attachments).where(scope).returning({
					id: attachments.id,
					key: attachments.key,
					size: attachments.size,
				}),
			);
			return statements;
		});
		const rows = results[results.length - 1] as {
			id: string;
			key: string;
			size: number;
		}[];
		return rows[0] ?? null;
	},

	listByComment: async (
		orgId: string,
		commentId: string,
	): Promise<AttachmentDto[]> => {
		const rows = await db
			.select(ATTACHMENT_SELECT)
			.from(attachments)
			.leftJoin(user, eq(user.id, attachments.uploaderId))
			.where(
				and(eq(attachments.orgId, orgId), eq(attachments.commentId, commentId)),
			)
			.orderBy(desc(attachments.createdAt), desc(attachments.id));
		return rows.map(toAttachmentDto);
	},

	listByCommentIds: async (
		orgId: string,
		commentIds: string[],
	): Promise<AttachmentDto[]> => {
		const rows = await queryInChunks(commentIds, (chunk) =>
			db
				.select(ATTACHMENT_SELECT)
				.from(attachments)
				.leftJoin(user, eq(user.id, attachments.uploaderId))
				.where(
					and(
						eq(attachments.orgId, orgId),
						inArray(attachments.commentId, chunk),
					),
				)
				.orderBy(desc(attachments.createdAt), desc(attachments.id)),
		);
		return rows.map(toAttachmentDto);
	},

	sumSizeByOrg: async (orgId: string): Promise<number> => {
		const [row] = await db
			.select({
				value: sql<number>`coalesce(sum(${attachments.size}), 0)`,
			})
			.from(attachments)
			.where(eq(attachments.orgId, orgId))
			.limit(1);
		return Number(row?.value ?? 0);
	},

	countByIssue: async (orgId: string, issueId: string): Promise<number> => {
		const [row] = await db
			.select({ value: count() })
			.from(attachments)
			.where(
				and(
					eq(attachments.orgId, orgId),
					eq(attachments.issueId, issueId),
					isNull(attachments.commentId),
				),
			)
			.limit(1);
		return row?.value ?? 0;
	},

	countByComment: async (orgId: string, commentId: string): Promise<number> => {
		const [row] = await db
			.select({ value: count() })
			.from(attachments)
			.where(
				and(eq(attachments.orgId, orgId), eq(attachments.commentId, commentId)),
			)
			.limit(1);
		return row?.value ?? 0;
	},

	/**
	 * Storage keys attached to a comment and its direct replies (threads are
	 * one level deep). Callers read this BEFORE deleting the rows, then remove
	 * the objects once the database commit has succeeded — deleting the
	 * objects first would leave visible rows pointing at gone objects.
	 */
	listKeysForCommentThread: async (
		orgId: string,
		commentId: string,
	): Promise<string[]> => {
		const replyIds = db
			.select({ id: comments.id })
			.from(comments)
			.where(and(eq(comments.orgId, orgId), eq(comments.parentId, commentId)));
		const rows = await db
			.select({ key: attachments.key })
			.from(attachments)
			.where(
				and(
					eq(attachments.orgId, orgId),
					or(
						eq(attachments.commentId, commentId),
						inArray(attachments.commentId, replyIds),
					),
				),
			);
		return rows.map((row) => row.key);
	},

	/** Storage keys and exact byte total for a comment and its direct replies. */
	listObjectsForCommentThread: async (
		orgId: string,
		commentId: string,
	): Promise<{ keys: string[]; totalBytes: number }> => {
		const replyIds = db
			.select({ id: comments.id })
			.from(comments)
			.where(and(eq(comments.orgId, orgId), eq(comments.parentId, commentId)));
		const rows = await db
			.select({ key: attachments.key, size: attachments.size })
			.from(attachments)
			.where(
				and(
					eq(attachments.orgId, orgId),
					or(
						eq(attachments.commentId, commentId),
						inArray(attachments.commentId, replyIds),
					),
				),
			);
		return {
			keys: rows.map((row) => row.key),
			totalBytes: rows.reduce((sum, row) => sum + Number(row.size), 0),
		};
	},

	/** Composable DELETE statement for a comment thread's attachment rows. */
	deleteForCommentThreadStatement: (
		tx: Database,
		orgId: string,
		commentId: string,
	): BatchItem<"sqlite"> => {
		const replyIds = tx
			.select({ id: comments.id })
			.from(comments)
			.where(and(eq(comments.orgId, orgId), eq(comments.parentId, commentId)));
		return tx
			.delete(attachments)
			.where(
				and(
					eq(attachments.orgId, orgId),
					or(
						eq(attachments.commentId, commentId),
						inArray(attachments.commentId, replyIds),
					),
				),
			);
	},

	/** Removes attachment rows for a comment and its direct replies. */
	deleteForCommentThread: async (
		orgId: string,
		commentId: string,
	): Promise<void> => {
		const replyIds = db
			.select({ id: comments.id })
			.from(comments)
			.where(and(eq(comments.orgId, orgId), eq(comments.parentId, commentId)));
		await db
			.delete(attachments)
			.where(
				and(
					eq(attachments.orgId, orgId),
					or(
						eq(attachments.commentId, commentId),
						inArray(attachments.commentId, replyIds),
					),
				),
			);
	},

	findByKey: async (key: string): Promise<AttachmentDto | null> => {
		const [row] = await db
			.select(ATTACHMENT_SELECT)
			.from(attachments)
			.leftJoin(user, eq(user.id, attachments.uploaderId))
			.where(eq(attachments.key, key))
			.limit(1);
		return row ? toAttachmentDto(row) : null;
	},

	existsByKey: async (key: string): Promise<boolean> => {
		const [row] = await db
			.select({ id: attachments.id })
			.from(attachments)
			.where(eq(attachments.key, key))
			.limit(1);
		return !!row;
	},
});

export type AttachmentDao = ReturnType<typeof createAttachmentDao>;
