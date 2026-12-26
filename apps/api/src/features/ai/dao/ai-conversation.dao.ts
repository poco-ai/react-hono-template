import {
	and,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { instrMatch } from "../../../core/dao/search-sql";
import { aiConversations } from "../../../db/schema";
import type { Database } from "../../../db/types";
import type { AiConversationDto } from "../dto/ai.dto";

type ConversationRow = typeof aiConversations.$inferSelect;

export type AiConversationCursor = {
	pinned: boolean;
	activityAt: number;
	id: string;
};

const toDto = (row: ConversationRow): AiConversationDto => ({
	id: row.id,
	orgId: row.orgId,
	userId: row.userId,
	title: row.title,
	contextType: row.contextType,
	contextId: row.contextId,
	pinned: row.pinned,
	model: row.model,
	lastMessageAt: row.lastMessageAt ? row.lastMessageAt.toISOString() : null,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
});

const activityAt = sql<number>`coalesce(${aiConversations.lastMessageAt}, ${aiConversations.createdAt})`;

const cursorCondition = (cursor: AiConversationCursor): SQL | undefined =>
	or(
		cursor.pinned ? eq(aiConversations.pinned, false) : undefined,
		and(
			eq(aiConversations.pinned, cursor.pinned),
			sql`(${activityAt} < ${cursor.activityAt}
				or (${activityAt} = ${cursor.activityAt} and ${aiConversations.id} < ${cursor.id}))`,
		),
	);

export const createAiConversationDao = (db: Database) => ({
	create: async (data: {
		id: string;
		orgId: string;
		userId: string;
		title: string | null;
		contextType: string | null;
		contextId: string | null;
		model?: string | null;
	}): Promise<AiConversationDto> => {
		const [row] = await db.insert(aiConversations).values(data).returning();
		return toDto(row);
	},

	/** Owner-scoped lookup. Deleted conversations are invisible. */
	findById: async (
		orgId: string,
		userId: string,
		id: string,
	): Promise<AiConversationDto | null> => {
		const [row] = await db
			.select()
			.from(aiConversations)
			.where(
				and(
					eq(aiConversations.orgId, orgId),
					eq(aiConversations.userId, userId),
					eq(aiConversations.id, id),
					isNull(aiConversations.deletedAt),
				),
			)
			.limit(1);
		return row ? toDto(row) : null;
	},

	listByUser: async (
		orgId: string,
		userId: string,
		options: {
			limit: number;
			search?: string;
			cursor?: AiConversationCursor;
		},
	): Promise<{ items: AiConversationDto[]; hasMore: boolean }> => {
		const conditions: (SQL | undefined)[] = [
			eq(aiConversations.orgId, orgId),
			eq(aiConversations.userId, userId),
			isNull(aiConversations.deletedAt),
		];
		if (options.search) {
			conditions.push(
				instrMatch(options.search, sql`coalesce(${aiConversations.title}, '')`),
			);
		}
		if (options.cursor) {
			conditions.push(cursorCondition(options.cursor));
		}
		const rows = await db
			.select()
			.from(aiConversations)
			.where(and(...conditions))
			.orderBy(
				desc(aiConversations.pinned),
				desc(activityAt),
				desc(aiConversations.id),
			)
			.limit(options.limit + 1);
		const hasMore = rows.length > options.limit;
		return {
			items: rows.slice(0, options.limit).map(toDto),
			hasMore,
		};
	},

	update: async (
		orgId: string,
		userId: string,
		id: string,
		patch: { title?: string | null; pinned?: boolean },
	): Promise<AiConversationDto | null> => {
		if (Object.keys(patch).length === 0) {
			const [row] = await db
				.select()
				.from(aiConversations)
				.where(
					and(
						eq(aiConversations.orgId, orgId),
						eq(aiConversations.userId, userId),
						eq(aiConversations.id, id),
						isNull(aiConversations.deletedAt),
					),
				)
				.limit(1);
			return row ? toDto(row) : null;
		}
		const rows = await db
			.update(aiConversations)
			.set(patch)
			.where(
				and(
					eq(aiConversations.orgId, orgId),
					eq(aiConversations.userId, userId),
					eq(aiConversations.id, id),
					isNull(aiConversations.deletedAt),
				),
			)
			.returning();
		const row = rows[0];
		return row ? toDto(row) : null;
	},

	/**
	 * Removes conversations older than each organization's retention window as
	 * well as long-ago soft-deleted conversations, in bounded batches.
	 * Messages cascade; tool-call rows keep their audit trail.
	 */
	deleteExpired: async (now = new Date(), limit = 500): Promise<number> => {
		const nowMs = now.getTime();
		const softDeleteCutoff = new Date(nowMs - 30 * 24 * 60 * 60 * 1000);
		const expiredRows = await db
			.delete(aiConversations)
			.where(
				inArray(
					aiConversations.id,
					db
						.select({ id: aiConversations.id })
						.from(aiConversations)
						.where(
							and(
								isNull(aiConversations.deletedAt),
								sql`coalesce(${aiConversations.lastMessageAt}, ${aiConversations.updatedAt}) <
									cast(${nowMs} as bigint) -
									cast(coalesce((select retention_days from org_ai_settings where org_id = ${aiConversations.orgId}), 30) as bigint) * 86400000`,
							),
						)
						.limit(limit),
				),
			)
			.returning({ id: aiConversations.id });
		const purgedSoftDeleted = await db
			.delete(aiConversations)
			.where(
				inArray(
					aiConversations.id,
					db
						.select({ id: aiConversations.id })
						.from(aiConversations)
						.where(
							and(
								isNotNull(aiConversations.deletedAt),
								lt(aiConversations.deletedAt, softDeleteCutoff),
							),
						)
						.limit(limit),
				),
			)
			.returning({ id: aiConversations.id });
		return expiredRows.length + purgedSoftDeleted.length;
	},

	softDelete: async (
		orgId: string,
		userId: string,
		id: string,
	): Promise<boolean> => {
		const rows = await db
			.update(aiConversations)
			.set({ deletedAt: new Date() })
			.where(
				and(
					eq(aiConversations.orgId, orgId),
					eq(aiConversations.userId, userId),
					eq(aiConversations.id, id),
					isNull(aiConversations.deletedAt),
				),
			)
			.returning({ id: aiConversations.id });
		return rows.length > 0;
	},

	/** Sets the title only while it is still empty (first user message). */
	setTitleIfEmpty: async (
		orgId: string,
		userId: string,
		id: string,
		title: string,
	): Promise<void> => {
		await db
			.update(aiConversations)
			.set({ title })
			.where(
				and(
					eq(aiConversations.orgId, orgId),
					eq(aiConversations.userId, userId),
					eq(aiConversations.id, id),
					isNull(aiConversations.deletedAt),
					or(isNull(aiConversations.title), eq(aiConversations.title, "")),
				),
			);
	},

	touch: async (
		orgId: string,
		userId: string,
		id: string,
		patch: { lastMessageAt: Date; model?: string | null },
	): Promise<void> => {
		await db
			.update(aiConversations)
			.set(patch)
			.where(
				and(
					eq(aiConversations.orgId, orgId),
					eq(aiConversations.userId, userId),
					eq(aiConversations.id, id),
					isNull(aiConversations.deletedAt),
				),
			);
	},
});

export type AiConversationDao = ReturnType<typeof createAiConversationDao>;
