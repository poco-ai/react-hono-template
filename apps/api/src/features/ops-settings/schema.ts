import type { SchemaKit } from "../../db/kit";

export const defineOpsSettingsTables = (kit: SchemaKit) => {
	const { sqliteTable, text, integer, primaryKey, timestampDefault } = kit;

	// Append-only revisions. A failed compare-and-swap cannot overwrite a newer secret.
	const opsChannelVersions = sqliteTable(
		"ops_channel_versions",
		{
			channel: text("channel").notNull(),
			version: integer("version").notNull(),
			label: text("label").notNull(),
			ciphertext: text("ciphertext"),
			keyId: text("key_id"),
			actorId: text("actor_id").references(kit.ref("user", "id"), {
				onDelete: "set null",
			}),
			createdAt: integer("created_at", { mode: "timestamp_ms" })
				.default(timestampDefault)
				.notNull(),
		},
		(t) => [primaryKey({ columns: [t.channel, t.version] })],
	);

	return { opsChannelVersions };
};
