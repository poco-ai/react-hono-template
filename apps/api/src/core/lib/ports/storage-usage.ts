import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Database } from "../../../db/types";

/**
 * Ports: storage usage accounting consumed by attachment workflows, plus the
 * attachment/media/pending-upload read shapes the accounting itself needs.
 *
 * The types live in core so `storage-usage.service` (billing) and
 * `attachment.service` (attachments) keep compiling when the *other* feature
 * is trimmed from a preset: billing without attachments can still compile
 * against these structural dao shapes, and attachments without billing
 * injects an unlimited implementation. All signatures are hand-written — do
 * not import feature dao modules from here.
 */

/** Upload kind that reserves org storage capacity. */
export type QuotaUploadKind = "issue_attachment" | "comment_attachment";

export type UploadQuotaTarget =
	| { kind: "issue_attachment"; issueId: string }
	| { kind: "comment_attachment"; commentId: string };

export type OrgStorageUsage = {
	attachments: number;
	pending: number;
	media: number;
	total: number;
};

export type SettleHoldStatementsBuilder = (
	tx: Database,
	guard?: SQL,
) => BatchItem<"sqlite">[];

/** Byte-accounting surface used by attachment.service. */
export type StorageUsage = {
	getOrgUsage: (orgId: string, now?: Date) => Promise<OrgStorageUsage>;
	assertCanUpload: (
		orgId: string,
		size: number,
		target: UploadQuotaTarget,
		now?: Date,
		hold?: { idempotencyKey: string; actorId?: string },
	) => Promise<void>;
	/** Returns the hard byte limit in independent mode, or null when pooled/hybrid. */
	getIndependentStorageLimit?: (orgId: string) => Promise<number | null>;
	settleHold: (orgId: string, idempotencyKey: string) => Promise<void>;
	/** Optional atomic settlement builder for local billing mode. */
	prepareSettleHoldStatements?: (
		orgId: string,
		idempotencyKey: string,
	) => Promise<SettleHoldStatementsBuilder | null>;
	releaseHold: (orgId: string, idempotencyKey: string) => Promise<void>;
	refundGauge: (
		orgId: string,
		previousBytes: number,
		nextBytes: number,
		sourceId: string,
		actorId?: string,
	) => Promise<void>;
};

/** Attachment byte/count reads (AttachmentDao satisfies this structurally). */
export type AttachmentUsageDao = {
	sumSizeByOrg: (orgId: string) => Promise<number>;
	countByIssue: (orgId: string, issueId: string) => Promise<number>;
	countByComment: (orgId: string, commentId: string) => Promise<number>;
};

/** Pending-upload reservation reads (PendingUploadDao satisfies this). */
export type PendingUploadUsageDao = {
	sumDeclaredSizeByOrg: (orgId: string, now: Date) => Promise<number>;
	countByTarget: (
		orgId: string,
		kind: QuotaUploadKind,
		targetId: string,
		now: Date,
	) => Promise<number>;
};

/** Active media byte reads (MediaAssetDao satisfies this structurally). */
export type MediaAssetUsageDao = {
	sumActiveSizeByOrg: (orgId: string) => Promise<number>;
};

/**
 * No-op accounting used when the billing feature is trimmed: uploads are not
 * metered, so every guard passes and the gauge stays at zero.
 */
export const unlimitedStorageUsage: StorageUsage = {
	getOrgUsage: async () => ({ attachments: 0, pending: 0, media: 0, total: 0 }),
	assertCanUpload: async () => {},
	settleHold: async () => {},
	releaseHold: async () => {},
	refundGauge: async () => {},
};
