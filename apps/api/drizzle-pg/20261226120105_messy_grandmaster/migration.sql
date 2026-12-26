CREATE TABLE "ops_alert_deliveries" (
	"id" text PRIMARY KEY,
	"alert_id" text,
	"channel" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"response_status" integer,
	"next_attempt_at" bigint DEFAULT (cast(extract(epoch from now()) * 1000 as bigint)) NOT NULL,
	"created_at" bigint DEFAULT (cast(extract(epoch from now()) * 1000 as bigint)) NOT NULL,
	"updated_at" bigint DEFAULT (cast(extract(epoch from now()) * 1000 as bigint)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_alert_rules" (
	"rule" text PRIMARY KEY,
	"enabled" boolean DEFAULT true NOT NULL,
	"targets" text NOT NULL,
	"checked_at" bigint,
	"updated_at" bigint DEFAULT (cast(extract(epoch from now()) * 1000 as bigint)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_alerts" (
	"id" text PRIMARY KEY,
	"rule" text NOT NULL,
	"dedupe_key" text,
	"severity" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"targets" text,
	"notified_at" bigint,
	"subject" text,
	"digest" text,
	"occurrences" integer DEFAULT 1 NOT NULL,
	"owner_id" text,
	"muted_until" bigint,
	"resolved_at" bigint,
	"created_at" bigint DEFAULT (cast(extract(epoch from now()) * 1000 as bigint)) NOT NULL,
	"last_seen_at" bigint DEFAULT (cast(extract(epoch from now()) * 1000 as bigint)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_channel_versions" (
	"channel" text,
	"version" integer,
	"label" text NOT NULL,
	"ciphertext" text,
	"key_id" text,
	"actor_id" text,
	"created_at" bigint DEFAULT (cast(extract(epoch from now()) * 1000 as bigint)) NOT NULL,
	CONSTRAINT "ops_channel_versions_pkey" PRIMARY KEY("channel","version")
);
--> statement-breakpoint
CREATE TABLE "support_views" (
	"id" text PRIMARY KEY,
	"session_id" text NOT NULL UNIQUE,
	"actor_id" text NOT NULL,
	"target_id" text NOT NULL,
	"org_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" bigint DEFAULT (cast(extract(epoch from now()) * 1000 as bigint)) NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ops_alert_delivery_target_idx" ON "ops_alert_deliveries" ("alert_id","channel","kind");--> statement-breakpoint
CREATE INDEX "ops_alert_delivery_next_idx" ON "ops_alert_deliveries" ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "ops_alert_delivery_updated_idx" ON "ops_alert_deliveries" ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ops_alerts_dedupe_idx" ON "ops_alerts" ("dedupe_key");--> statement-breakpoint
CREATE INDEX "ops_alerts_state_created_idx" ON "ops_alerts" ("state","created_at");--> statement-breakpoint
CREATE INDEX "ops_alerts_last_seen_idx" ON "ops_alerts" ("last_seen_at");--> statement-breakpoint
CREATE INDEX "support_views_expires_idx" ON "support_views" ("expires_at");--> statement-breakpoint
ALTER TABLE "ops_alert_deliveries" ADD CONSTRAINT "ops_alert_deliveries_alert_id_ops_alerts_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "ops_alerts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ops_alerts" ADD CONSTRAINT "ops_alerts_owner_id_user_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ops_channel_versions" ADD CONSTRAINT "ops_channel_versions_actor_id_user_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "support_views" ADD CONSTRAINT "support_views_session_id_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "support_views" ADD CONSTRAINT "support_views_actor_id_user_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "support_views" ADD CONSTRAINT "support_views_target_id_user_id_fkey" FOREIGN KEY ("target_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "support_views" ADD CONSTRAINT "support_views_org_id_organization_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organization"("id") ON DELETE CASCADE;