import {
	ApiError,
	ApiErrorCode,
	ATTACHMENT_CONTENT_TYPES,
	type AttachmentPresignInput,
	type RegisterAttachmentInput,
} from "@workspace/shared";
import {
	type ActivityInsert,
	createActivityRow,
} from "../../../core/dao/activity.dao";
import type { BackgroundFn } from "../../../core/lib/background";
import { logger } from "../../../core/lib/logger";
import type { CleanupHandler } from "../../../core/lib/ports/cleanup";
import type { PlanLimitsSource } from "../../../core/lib/ports/plan";
import type { StorageAdapter } from "../../../core/lib/ports/platform";
import type { StorageQuota } from "../../../core/lib/ports/quota";
import type { StorageUsage } from "../../../core/lib/ports/storage-usage";
import type { WebhookDispatcher } from "../../../core/lib/ports/webhook-dispatcher";
import {
	assertStoredContentType,
	assertUploadedObject,
	loadPendingUpload,
	reserveUpload,
} from "../../../core/lib/storage/upload-flow";
import type { CommentDao } from "../../comments/dao/comment.dao";
import type { IssueDao } from "../../issues/dao/issue.dao";
import type { IssueDto } from "../../issues/dto/issue.dto";
import type { ProjectDao } from "../../projects/dao/project.dao";
import { assertProjectWritable } from "../../projects/services/project-access";
import type { AttachmentDao } from "../dao/attachment.dao";
import type { MediaAssetDao } from "../dao/media-asset.dao";
import type { PendingUploadDao } from "../dao/pending-upload.dao";
import type {
	AttachmentDto,
	AttachmentWithUrlDto,
	PresignAttachmentResponseDto,
} from "../dto/attachment.dto";
import { PENDING_CLEANUP_LIMIT, SUPERSEDED_MEDIA_TTL_MS } from "../lib/uploads";

export const ATTACHMENT_UPLOAD_URL_EXPIRES_IN = 600;
export const ATTACHMENT_DOWNLOAD_URL_EXPIRES_IN = 300;

const EXTENSION_PATTERN = /^[a-z0-9]{1,8}$/;

const extensionOf = (filename: string) => {
	const ext = (filename.split(".").pop() ?? "").toLowerCase();
	return EXTENSION_PATTERN.test(ext) ? ext : "bin";
};

const requireStorage = (storage: StorageAdapter | null): StorageAdapter => {
	if (!storage) {
		throw new ApiError(
			ApiErrorCode.SERVICE_UNAVAILABLE,
			"Storage is not configured",
		);
	}
	return storage;
};

const assertContentTypeAllowed = (contentType: string) => {
	if (!(ATTACHMENT_CONTENT_TYPES as readonly string[]).includes(contentType)) {
		throw new ApiError(
			ApiErrorCode.FILE_TYPE_NOT_ALLOWED,
			`Content type "${contentType}" is not allowed for attachments`,
		);
	}
};

/**
 * Periodic cleanup contribution of the attachments feature: reclaims expired
 * pending-upload reservations (and their objects, when never registered) and
 * superseded media after their grace period.
 */
export const createStorageCleanupHandler =
	({
		pendingUploadDao,
		attachmentDao,
		mediaAssetDao,
		storage,
		quota,
	}: {
		pendingUploadDao: Pick<
			PendingUploadDao,
			"findExpired" | "claimExpired" | "deleteByKeyIfExpired"
		>;
		attachmentDao?: Pick<AttachmentDao, "existsByKey">;
		mediaAssetDao: Pick<
			MediaAssetDao,
			"findSupersededBefore" | "deleteById" | "existsByKey"
		>;
		storage?: Pick<StorageAdapter, "remove"> | null;
		quota?: Pick<StorageQuota, "release">;
	}): CleanupHandler =>
	async (now) => {
		let expiredPendingUploads = 0;
		const expired = await pendingUploadDao.findExpired(
			now,
			PENDING_CLEANUP_LIMIT,
		);
		for (const row of expired) {
			try {
				if (!(await pendingUploadDao.claimExpired(row.key, now))) continue;
				const registered =
					(await attachmentDao?.existsByKey(row.key)) ||
					(await mediaAssetDao.existsByKey(row.key));
				if (!registered) {
					if (!storage) {
						logger.warn(
							"pending upload expired without configured storage adapter; leaving pinned until storage is available",
							{ component: "cleanup", key: row.key },
						);
						continue;
					}
					await storage.remove(row.key);
				}
				if (!registered && row.orgId) {
					await quota?.release({
						orgId: row.orgId,
						idempotencyKey: `storage:${row.key}`,
					});
				}
				if (await pendingUploadDao.deleteByKeyIfExpired(row.key, now))
					expiredPendingUploads += 1;
			} catch (error) {
				logger.error("pending upload delete failed", {
					component: "cleanup",
					key: row.key,
					err: error,
				});
			}
		}
		let supersededMedia = 0;
		const cutoff = new Date(now.getTime() - SUPERSEDED_MEDIA_TTL_MS);
		const stale = await mediaAssetDao.findSupersededBefore(
			cutoff,
			PENDING_CLEANUP_LIMIT,
		);
		for (const asset of stale) {
			try {
				if (storage) {
					await storage.remove(asset.key);
				}
				await mediaAssetDao.deleteById(asset.id);
				supersededMedia += 1;
			} catch (error) {
				logger.error("superseded media delete failed", {
					component: "cleanup",
					key: asset.key,
					err: error,
				});
			}
		}
		return { expiredPendingUploads, supersededMedia };
	};

export const createAttachmentService = ({
	attachmentDao,
	issueDao,
	projectDao,
	commentDao,
	pendingUploadDao,
	storage,
	webhooks,
	plans,
	storageUsage,
}: {
	attachmentDao: AttachmentDao;
	issueDao: IssueDao;
	projectDao: ProjectDao;
	commentDao: CommentDao;
	pendingUploadDao: PendingUploadDao;
	storage: StorageAdapter | null;
	webhooks?: WebhookDispatcher;
	plans: PlanLimitsSource;
	storageUsage: StorageUsage;
}) => {
	const assertSizeAllowed = (size: number, maxSize: number) => {
		if (!Number.isSafeInteger(size) || size < 1 || size > maxSize) {
			throw new ApiError(
				ApiErrorCode.FILE_TOO_LARGE,
				`Attachment size must be between 1 byte and ${maxSize} bytes (plan limit)`,
			);
		}
	};

	const requireIssue = async (
		orgId: string,
		projectId: string,
		number: number,
	): Promise<IssueDto> => {
		const issue = await issueDao.findByProjectAndNumber(
			orgId,
			projectId,
			number,
		);
		if (!issue) {
			throw new ApiError(
				ApiErrorCode.ISSUE_NOT_FOUND,
				`Issue #${number} not found`,
			);
		}
		return issue;
	};

	const requireWritableIssue = async (
		orgId: string,
		projectId: string,
		number: number,
	): Promise<IssueDto> => {
		const issue = await requireIssue(orgId, projectId, number);
		assertProjectWritable(await projectDao.findById(orgId, issue.projectId));
		return issue;
	};

	const recordActivity = (
		orgId: string,
		projectId: string,
		issueId: string,
		actorId: string,
		action: string,
		newValue: string,
		field: string | null = null,
	): ActivityInsert =>
		createActivityRow({
			orgId,
			projectId,
			issueId,
			actorId,
			action,
			field,
			newValue,
		});

	const withUrls = async (
		rows: AttachmentDto[],
	): Promise<AttachmentWithUrlDto[]> => {
		if (!storage) {
			return rows.map((row) => ({ ...row, url: null }));
		}
		return Promise.all(
			rows.map(async (row) => ({
				...row,
				url: await storage.presignGet(
					row.key,
					ATTACHMENT_DOWNLOAD_URL_EXPIRES_IN,
				),
			})),
		);
	};

	const requireCommentOnIssue = async (
		orgId: string,
		issueId: string,
		commentId: string,
	) => {
		const comment = await commentDao.findById(orgId, commentId);
		if (!comment || comment.issueId !== issueId) {
			throw new ApiError(
				ApiErrorCode.COMMENT_NOT_FOUND,
				`Comment ${commentId} not found`,
			);
		}
		return comment;
	};

	const assertCommentAuthor = (
		comment: { author: { id: string } },
		userId: string,
	) => {
		if (comment.author.id !== userId) {
			throw new ApiError(
				ApiErrorCode.FORBIDDEN,
				"Only the comment author can attach files to this comment",
			);
		}
	};

	const pendingStoreWithQuota = (
		maxStorageBytes: number | null,
		maxTargetCount: number,
		targetErrorMessage: string,
	) => ({
		deleteByKey: pendingUploadDao.deleteByKey,
		create: async (
			data: Parameters<typeof pendingUploadDao.create>[0],
		): Promise<void> => {
			if (
				pendingUploadDao.createWithQuota &&
				data.orgId &&
				data.targetId &&
				(data.kind === "issue_attachment" || data.kind === "comment_attachment")
			) {
				const ok = await pendingUploadDao.createWithQuota(
					{
						...data,
						orgId: data.orgId,
						targetId: data.targetId,
						kind: data.kind,
					},
					{ maxStorageBytes, maxTargetCount },
				);
				if (!ok) {
					throw new ApiError(
						ApiErrorCode.STORAGE_QUOTA_EXCEEDED,
						targetErrorMessage,
					);
				}
				return;
			}
			await pendingUploadDao.create(data);
		},
	});

	return {
		presignUpload: async (
			orgId: string,
			projectId: string,
			number: number,
			userId: string,
			input: AttachmentPresignInput,
		): Promise<PresignAttachmentResponseDto> => {
			const s3 = requireStorage(storage);
			const issue = await requireWritableIssue(orgId, projectId, number);
			assertContentTypeAllowed(input.contentType);
			const key = `orgs/${orgId}/issues/${issue.id}/${crypto.randomUUID()}.${extensionOf(input.filename)}`;
			const holdKey = `storage:${key}`;
			try {
				await storageUsage.assertCanUpload(
					orgId,
					input.size,
					{ kind: "issue_attachment", issueId: issue.id },
					new Date(),
					{ idempotencyKey: holdKey, actorId: userId },
				);
			} catch (error) {
				await storageUsage.releaseHold(orgId, holdKey);
				throw error;
			}
			try {
				const [limits, maxStorageBytes] = await Promise.all([
					plans.getLimitsForOrg(orgId),
					storageUsage.getIndependentStorageLimit?.(orgId) ?? null,
				]);
				return await reserveUpload({
					pendingUploadDao: pendingStoreWithQuota(
						maxStorageBytes,
						limits.attachmentsPerIssue,
						"Organization storage or issue attachment quota exceeded",
					),
					storage: s3,
					logLabel: "attachment",
					kind: "issue_attachment",
					orgId,
					userId,
					key,
					targetId: issue.id,
					declaredSize: input.size,
					contentType: input.contentType,
					expiresIn: ATTACHMENT_UPLOAD_URL_EXPIRES_IN,
				});
			} catch (error) {
				await storageUsage.releaseHold(orgId, holdKey);
				throw error;
			}
		},

		register: async (
			orgId: string,
			projectId: string,
			number: number,
			userId: string,
			input: RegisterAttachmentInput,
			background?: BackgroundFn,
		): Promise<AttachmentWithUrlDto> => {
			const issue = await requireWritableIssue(orgId, projectId, number);
			const expectedPrefix = `orgs/${orgId}/issues/${issue.id}/`;
			if (!input.key.startsWith(expectedPrefix)) {
				throw new ApiError(
					ApiErrorCode.KEY_MISMATCH,
					"Storage key does not belong to this issue",
				);
			}
			assertContentTypeAllowed(input.contentType);
			const pending = await loadPendingUpload({
				pendingUploadDao,
				key: input.key,
				orgId,
				userId,
				kind: "issue_attachment",
				targetId: issue.id,
			});
			if (input.contentType !== pending.contentType) {
				throw new ApiError(
					ApiErrorCode.VALIDATION,
					"Registered content type does not match the reserved upload",
				);
			}
			const maxSize = (await plans.getLimitsForOrg(orgId)).attachmentMaxSize;
			const stat = await assertUploadedObject({
				storage: requireStorage(storage),
				key: input.key,
				declaredSize: pending.declaredSize,
				maxSize,
				missingCode: ApiErrorCode.KEY_MISMATCH,
				missingMessage:
					"No uploaded object found for this key — upload the file before registering",
				tooLargeMessage: (size) =>
					`Uploaded object is ${size} bytes, exceeding the reserved ${Math.min(maxSize, pending.declaredSize)} byte limit`,
			});
			assertSizeAllowed(stat.size, maxSize);
			assertStoredContentType({
				stat,
				declaredContentType: pending.contentType,
				code: ApiErrorCode.VALIDATION,
				message:
					"Uploaded object content type does not match the registered content type",
			});
			const existing = await attachmentDao.findByKey(input.key);
			if (existing) {
				throw new ApiError(
					ApiErrorCode.CONFLICT,
					"This object has already been registered",
				);
			}
			const settleStatements = await storageUsage.prepareSettleHoldStatements?.(
				orgId,
				`storage:${input.key}`,
			);
			const attachment = await attachmentDao.create(
				{
					id: crypto.randomUUID(),
					orgId,
					issueId: issue.id,
					uploaderId: userId,
					key: input.key,
					filename: input.filename,
					contentType: pending.contentType,
					size: stat.size,
				},
				recordActivity(
					orgId,
					issue.projectId,
					issue.id,
					userId,
					"attachment.added",
					input.filename,
				),
				input.key,
				settleStatements
					? (tx, claimed) => settleStatements(tx, claimed)
					: undefined,
			);
			if (!settleStatements) {
				await storageUsage.settleHold(orgId, `storage:${input.key}`);
			}
			const url = storage
				? await storage.presignGet(
						attachment.key,
						ATTACHMENT_DOWNLOAD_URL_EXPIRES_IN,
					)
				: null;
			const result = { ...attachment, url };
			await webhooks?.dispatch(
				orgId,
				"attachment.added",
				{ attachment, issueId: issue.id, issueNumber: issue.number },
				background,
			);
			return result;
		},

		list: async (
			orgId: string,
			projectId: string,
			number: number,
		): Promise<AttachmentWithUrlDto[]> => {
			const issue = await requireIssue(orgId, projectId, number);
			return withUrls(await attachmentDao.listByIssue(orgId, issue.id));
		},

		remove: async (
			orgId: string,
			projectId: string,
			number: number,
			attachmentId: string,
			actor: { userId: string; role: string },
		) => {
			const issue = await requireWritableIssue(orgId, projectId, number);
			const attachment = await attachmentDao.findById(orgId, attachmentId);
			if (
				!attachment ||
				attachment.issueId !== issue.id ||
				attachment.commentId
			) {
				throw new ApiError(
					ApiErrorCode.ATTACHMENT_NOT_FOUND,
					`Attachment ${attachmentId} not found`,
				);
			}
			const isPrivileged = actor.role === "owner" || actor.role === "admin";
			if (attachment.uploader?.id !== actor.userId && !isPrivileged) {
				throw new ApiError(
					ApiErrorCode.FORBIDDEN,
					"Only the uploader or an organization admin can remove this attachment",
				);
			}
			const deleted = await attachmentDao.delete(
				orgId,
				attachmentId,
				recordActivity(
					orgId,
					issue.projectId,
					issue.id,
					actor.userId,
					"attachment.removed",
					attachment.filename,
				),
			);
			if (!deleted) {
				throw new ApiError(
					ApiErrorCode.ATTACHMENT_NOT_FOUND,
					`Attachment ${attachmentId} not found`,
				);
			}
			try {
				const after = await storageUsage.getOrgUsage(orgId);
				await storageUsage.refundGauge(
					orgId,
					after.total + deleted.size,
					after.total,
					deleted.id,
					actor.userId,
				);
			} catch (e) {
				logger.error("attachment storage refund failed", {
					component: "attachment",
					orgId,
					attachmentId: deleted.id,
					bytes: deleted.size,
					keys: [deleted.key],
					err: e,
				});
			}
			if (storage) {
				try {
					await storage.remove(deleted.key);
				} catch (e) {
					logger.error("attachment storage delete failed", {
						component: "attachment",
						key: deleted.key,
						err: e,
					});
				}
			}
			return { deleted: true };
		},

		presignCommentUpload: async (
			orgId: string,
			projectId: string,
			number: number,
			commentId: string,
			userId: string,
			input: AttachmentPresignInput,
		): Promise<PresignAttachmentResponseDto> => {
			const s3 = requireStorage(storage);
			const issue = await requireWritableIssue(orgId, projectId, number);
			const comment = await requireCommentOnIssue(orgId, issue.id, commentId);
			assertCommentAuthor(comment, userId);
			assertContentTypeAllowed(input.contentType);
			const key = `orgs/${orgId}/issues/${issue.id}/comments/${comment.id}/${crypto.randomUUID()}.${extensionOf(input.filename)}`;
			const holdKey = `storage:${key}`;
			try {
				await storageUsage.assertCanUpload(
					orgId,
					input.size,
					{ kind: "comment_attachment", commentId: comment.id },
					new Date(),
					{ idempotencyKey: holdKey, actorId: userId },
				);
				const [limits, maxStorageBytes] = await Promise.all([
					plans.getLimitsForOrg(orgId),
					storageUsage.getIndependentStorageLimit?.(orgId) ?? null,
				]);
				return await reserveUpload({
					pendingUploadDao: pendingStoreWithQuota(
						maxStorageBytes,
						limits.attachmentsPerComment,
						"Organization storage or comment attachment quota exceeded",
					),
					storage: s3,
					logLabel: "attachment",
					kind: "comment_attachment",
					orgId,
					userId,
					key,
					targetId: comment.id,
					declaredSize: input.size,
					contentType: input.contentType,
					expiresIn: ATTACHMENT_UPLOAD_URL_EXPIRES_IN,
				});
			} catch (error) {
				await storageUsage.releaseHold(orgId, holdKey);
				throw error;
			}
		},

		registerComment: async (
			orgId: string,
			projectId: string,
			number: number,
			commentId: string,
			userId: string,
			input: RegisterAttachmentInput,
			background?: BackgroundFn,
		): Promise<AttachmentWithUrlDto> => {
			const issue = await requireWritableIssue(orgId, projectId, number);
			const comment = await requireCommentOnIssue(orgId, issue.id, commentId);
			assertCommentAuthor(comment, userId);
			const expectedPrefix = `orgs/${orgId}/issues/${issue.id}/comments/${comment.id}/`;
			if (!input.key.startsWith(expectedPrefix)) {
				throw new ApiError(
					ApiErrorCode.KEY_MISMATCH,
					"Storage key does not belong to this comment",
				);
			}
			assertContentTypeAllowed(input.contentType);
			const pending = await loadPendingUpload({
				pendingUploadDao,
				key: input.key,
				orgId,
				userId,
				kind: "comment_attachment",
				targetId: comment.id,
			});
			if (input.contentType !== pending.contentType) {
				throw new ApiError(
					ApiErrorCode.VALIDATION,
					"Registered content type does not match the reserved upload",
				);
			}
			const maxSize = (await plans.getLimitsForOrg(orgId)).attachmentMaxSize;
			const stat = await assertUploadedObject({
				storage: requireStorage(storage),
				key: input.key,
				declaredSize: pending.declaredSize,
				maxSize,
				missingCode: ApiErrorCode.KEY_MISMATCH,
				missingMessage:
					"No uploaded object found for this key — upload the file before registering",
				tooLargeMessage: () =>
					"Uploaded object is larger than the reserved size",
			});
			assertSizeAllowed(stat.size, maxSize);
			assertStoredContentType({
				stat,
				declaredContentType: pending.contentType,
				code: ApiErrorCode.VALIDATION,
				message:
					"Uploaded object content type does not match the registered content type",
			});
			const existing = await attachmentDao.findByKey(input.key);
			if (existing) {
				throw new ApiError(
					ApiErrorCode.CONFLICT,
					"This object has already been registered",
				);
			}
			const settleStatements = await storageUsage.prepareSettleHoldStatements?.(
				orgId,
				`storage:${input.key}`,
			);
			const attachment = await attachmentDao.create(
				{
					id: crypto.randomUUID(),
					orgId,
					issueId: issue.id,
					commentId: comment.id,
					uploaderId: userId,
					key: input.key,
					filename: input.filename,
					contentType: pending.contentType,
					size: stat.size,
				},
				recordActivity(
					orgId,
					issue.projectId,
					issue.id,
					userId,
					"attachment.added",
					input.filename,
					comment.id,
				),
				input.key,
				settleStatements
					? (tx, claimed) => settleStatements(tx, claimed)
					: undefined,
			);
			if (!settleStatements) {
				await storageUsage.settleHold(orgId, `storage:${input.key}`);
			}
			const [result] = await withUrls([attachment]);
			await webhooks?.dispatch(
				orgId,
				"attachment.added",
				{
					attachment,
					issueId: issue.id,
					issueNumber: issue.number,
					commentId: comment.id,
				},
				background,
			);
			return result ?? { ...attachment, url: null };
		},

		listComment: async (
			orgId: string,
			projectId: string,
			number: number,
			commentId: string,
		): Promise<AttachmentWithUrlDto[]> => {
			const issue = await requireIssue(orgId, projectId, number);
			await requireCommentOnIssue(orgId, issue.id, commentId);
			return withUrls(await attachmentDao.listByComment(orgId, commentId));
		},

		removeComment: async (
			orgId: string,
			projectId: string,
			number: number,
			commentId: string,
			attachmentId: string,
			actor: { userId: string; role: string },
		) => {
			const issue = await requireWritableIssue(orgId, projectId, number);
			const comment = await requireCommentOnIssue(orgId, issue.id, commentId);
			const attachment = await attachmentDao.findById(orgId, attachmentId);
			if (
				!attachment ||
				attachment.issueId !== issue.id ||
				attachment.commentId !== comment.id
			) {
				throw new ApiError(
					ApiErrorCode.ATTACHMENT_NOT_FOUND,
					`Attachment ${attachmentId} not found`,
				);
			}
			const isPrivileged = actor.role === "owner" || actor.role === "admin";
			const isUploader = attachment.uploader?.id === actor.userId;
			const isAuthor = comment.author.id === actor.userId;
			if (!isUploader && !isAuthor && !isPrivileged) {
				throw new ApiError(
					ApiErrorCode.FORBIDDEN,
					"Only the uploader, comment author, or an organization admin can remove this attachment",
				);
			}
			const deleted = await attachmentDao.delete(
				orgId,
				attachmentId,
				recordActivity(
					orgId,
					issue.projectId,
					issue.id,
					actor.userId,
					"attachment.removed",
					attachment.filename,
					comment.id,
				),
			);
			if (!deleted) {
				throw new ApiError(
					ApiErrorCode.ATTACHMENT_NOT_FOUND,
					`Attachment ${attachmentId} not found`,
				);
			}
			try {
				const after = await storageUsage.getOrgUsage(orgId);
				await storageUsage.refundGauge(
					orgId,
					after.total + deleted.size,
					after.total,
					deleted.id,
					actor.userId,
				);
			} catch (error) {
				logger.error("attachment storage refund failed", {
					component: "attachment",
					orgId,
					attachmentId: deleted.id,
					bytes: deleted.size,
					keys: [deleted.key],
					err: error,
				});
			}
			if (storage) {
				try {
					await storage.remove(deleted.key);
				} catch (error) {
					logger.error("attachment storage delete failed", {
						component: "attachment",
						key: deleted.key,
						err: error,
					});
				}
			}
			return { deleted: true };
		},

		forComments: async (orgId: string, commentIds: string[]) => {
			const rows = await withUrls(
				await attachmentDao.listByCommentIds(orgId, commentIds),
			);
			const grouped = new Map<string, AttachmentWithUrlDto[]>();
			for (const row of rows) {
				if (!row.commentId) continue;
				const list = grouped.get(row.commentId) ?? [];
				list.push(row);
				grouped.set(row.commentId, list);
			}
			return grouped;
		},

		/** Storage keys for a comment and its replies; read before deleting rows. */
		keysForComment: async (orgId: string, commentId: string) =>
			attachmentDao.listKeysForCommentThread(orgId, commentId),

		/** Storage keys and total byte size for a comment thread. */
		threadObjectsForComment: async (orgId: string, commentId: string) =>
			attachmentDao.listObjectsForCommentThread(orgId, commentId),

		/**
		 * Deletes the attachment rows of a comment thread. The comments feature
		 * calls this before removing the comments when the attachments slice is
		 * enabled (D1 batch semantics stay inside each feature).
		 */
		deleteCommentThreadRows: async (orgId: string, commentId: string) => {
			await attachmentDao.deleteForCommentThread(orgId, commentId);
		},

		deleteCommentThreadStatements: (
			tx: Parameters<typeof attachmentDao.deleteForCommentThreadStatement>[0],
			orgId: string,
			commentId: string,
		) => [attachmentDao.deleteForCommentThreadStatement(tx, orgId, commentId)],

		/** Best-effort object removal; call only after the rows are gone. */
		removeObjects: async (keys: string[]) => {
			if (!storage) return;
			for (const key of keys) {
				try {
					await storage.remove(key);
				} catch (error) {
					logger.error("comment attachment delete failed", {
						component: "attachment",
						key,
						err: error,
					});
				}
			}
		},
	};
};

export type AttachmentService = ReturnType<typeof createAttachmentService>;
