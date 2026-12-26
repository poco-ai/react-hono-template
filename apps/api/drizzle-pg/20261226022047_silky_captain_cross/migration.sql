ALTER TABLE "stripe_webhook_events" ADD COLUMN "created_at" bigint;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "attempt_token" text;--> statement-breakpoint
ALTER TABLE "credit_balances" ALTER COLUMN "balance" SET DATA TYPE bigint USING "balance"::bigint;--> statement-breakpoint
ALTER TABLE "credit_balances" ALTER COLUMN "reserved" SET DATA TYPE bigint USING "reserved"::bigint;--> statement-breakpoint
ALTER TABLE "quota_policies" ALTER COLUMN "included" SET DATA TYPE bigint USING "included"::bigint;--> statement-breakpoint
ALTER TABLE "quota_policies" ALTER COLUMN "credit_rate" SET DATA TYPE bigint USING "credit_rate"::bigint;--> statement-breakpoint
ALTER TABLE "quota_reservations" ALTER COLUMN "estimated" SET DATA TYPE bigint USING "estimated"::bigint;--> statement-breakpoint
ALTER TABLE "quota_reservations" ALTER COLUMN "settled" SET DATA TYPE bigint USING "settled"::bigint;--> statement-breakpoint
ALTER TABLE "quota_reservations" ALTER COLUMN "meter_held" SET DATA TYPE bigint USING "meter_held"::bigint;--> statement-breakpoint
ALTER TABLE "quota_reservations" ALTER COLUMN "credits_held" SET DATA TYPE bigint USING "credits_held"::bigint;--> statement-breakpoint
ALTER TABLE "usage_balances" ALTER COLUMN "granted" SET DATA TYPE bigint USING "granted"::bigint;--> statement-breakpoint
ALTER TABLE "usage_balances" ALTER COLUMN "consumed" SET DATA TYPE bigint USING "consumed"::bigint;--> statement-breakpoint
ALTER TABLE "usage_balances" ALTER COLUMN "reserved" SET DATA TYPE bigint USING "reserved"::bigint;--> statement-breakpoint
ALTER TABLE "usage_ledger" ALTER COLUMN "quantity" SET DATA TYPE bigint USING "quantity"::bigint;--> statement-breakpoint
ALTER TABLE "usage_ledger" ALTER COLUMN "credits_delta" SET DATA TYPE bigint USING "credits_delta"::bigint;--> statement-breakpoint
DROP INDEX "notifications_readAt_idx";--> statement-breakpoint
CREATE INDEX "notifications_readAt_idx" ON "notifications" ("read_at") WHERE "read_at" is not null;--> statement-breakpoint
CREATE INDEX "aiConversations_org_user_pinned_last_idx" ON "ai_conversations" ("org_id","user_id","pinned" desc,"last_message_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "aiConversations_retention_idx" ON "ai_conversations" ("deleted_at","last_message_at","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invitation_pending_orgId_email_uq" ON "invitation" ("organization_id",lower("email")) WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "invitation_status_expiresAt_idx" ON "invitation" ("status","expires_at");--> statement-breakpoint
CREATE INDEX "issueRecurrences_active_nextRunAt_idx" ON "issue_recurrences" ("next_run_at","id") WHERE "active" = true;--> statement-breakpoint
CREATE INDEX "issues_org_project_active_updated_idx" ON "issues" ("org_id","project_id","deleted_at","archived_at","updated_at" desc,"id" asc);--> statement-breakpoint
CREATE INDEX "issues_org_active_updated_idx" ON "issues" ("org_id","deleted_at","archived_at","updated_at" desc,"id" asc);--> statement-breakpoint
CREATE UNIQUE INDEX "member_orgId_userId_uq" ON "member" ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "notifications_org_user_read_created_idx" ON "notifications" ("org_id","user_id","read_at","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "oauthAccessToken_expiresAt_idx" ON "oauth_access_token" ("expires_at");--> statement-breakpoint
CREATE INDEX "oauthClientAssertion_expiresAt_idx" ON "oauth_client_assertion" ("expires_at");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_expiresAt_idx" ON "oauth_refresh_token" ("expires_at");--> statement-breakpoint
CREATE INDEX "quotaReservations_status_updatedAt_idx" ON "quota_reservations" ("status","updated_at");--> statement-breakpoint
CREATE INDEX "session_expiresAt_idx" ON "session" ("expires_at");--> statement-breakpoint
CREATE INDEX "stripeWebhookEvents_createdAt_idx" ON "stripe_webhook_events" ("created_at");--> statement-breakpoint
CREATE INDEX "subscriptions_stripeCustomerId_idx" ON "subscriptions" ("stripe_customer_id");--> statement-breakpoint
CREATE INDEX "subscriptions_stripeSubscriptionId_idx" ON "subscriptions" ("stripe_subscription_id");--> statement-breakpoint
CREATE INDEX "verification_expiresAt_idx" ON "verification" ("expires_at");--> statement-breakpoint
CREATE INDEX "webhookDeliveries_org_webhook_created_idx" ON "webhook_deliveries" ("org_id","webhook_id","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "webhookDeliveries_status_updatedAt_idx" ON "webhook_deliveries" ("status","updated_at");--> statement-breakpoint
CREATE INDEX "webhookDeliveries_createdAt_idx" ON "webhook_deliveries" ("created_at");--> statement-breakpoint
ALTER TABLE "oauth_access_token" DROP CONSTRAINT "oauth_access_token_client_id_oauth_client_client_id_fkey", ADD CONSTRAINT "oauth_access_token_client_id_oauth_client_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_client"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_access_token" DROP CONSTRAINT "oauth_access_token_user_id_user_id_fkey", ADD CONSTRAINT "oauth_access_token_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_access_token" DROP CONSTRAINT "oauth_access_token_refresh_id_oauth_refresh_token_id_fkey", ADD CONSTRAINT "oauth_access_token_refresh_id_oauth_refresh_token_id_fkey" FOREIGN KEY ("refresh_id") REFERENCES "oauth_refresh_token"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_consent" DROP CONSTRAINT "oauth_consent_client_id_oauth_client_client_id_fkey", ADD CONSTRAINT "oauth_consent_client_id_oauth_client_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_client"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_consent" DROP CONSTRAINT "oauth_consent_user_id_user_id_fkey", ADD CONSTRAINT "oauth_consent_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" DROP CONSTRAINT "oauth_refresh_token_client_id_oauth_client_client_id_fkey", ADD CONSTRAINT "oauth_refresh_token_client_id_oauth_client_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_client"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" DROP CONSTRAINT "oauth_refresh_token_user_id_user_id_fkey", ADD CONSTRAINT "oauth_refresh_token_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;