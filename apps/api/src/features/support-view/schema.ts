import type { SchemaKit } from "../../db/kit";

export const defineSupportViewTables = (kit: SchemaKit) => {
	const { sqliteTable, text, integer, index, timestampDefault } = kit;

	const supportViews = sqliteTable(
		"support_views",
		{
			id: text("id").primaryKey(),
			sessionId: text("session_id")
				.notNull()
				.unique()
				.references(kit.ref("session", "id"), { onDelete: "cascade" }),
			actorId: text("actor_id")
				.notNull()
				.references(kit.ref("user", "id"), { onDelete: "cascade" }),
			targetId: text("target_id")
				.notNull()
				.references(kit.ref("user", "id"), { onDelete: "cascade" }),
			orgId: text("org_id")
				.notNull()
				.references(kit.ref("organization", "id"), { onDelete: "cascade" }),
			reason: text("reason").notNull(),
			createdAt: integer("created_at", { mode: "timestamp_ms" })
				.default(timestampDefault)
				.notNull(),
			expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		},
		(t) => [index("support_views_expires_idx").on(t.expiresAt)],
	);

	return { supportViews };
};
