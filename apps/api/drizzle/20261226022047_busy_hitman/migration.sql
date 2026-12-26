ALTER TABLE `stripe_webhook_events` ADD `created_at` integer;--> statement-breakpoint
ALTER TABLE `webhook_deliveries` ADD `attempt_token` text;--> statement-breakpoint
CREATE TABLE `__tmp_oauth_access_token` AS SELECT `id`, `token`, `client_id`, `session_id`, `user_id`, `reference_id`, `authorization_code_id`, `resources`, `requested_user_info_claims`, `refresh_id`, `expires_at`, `created_at`, `revoked`, `confirmation`, `scopes` FROM `oauth_access_token`;--> statement-breakpoint
DROP TABLE `oauth_access_token`;--> statement-breakpoint
CREATE TABLE `__new_oauth_refresh_token` (
	`id` text PRIMARY KEY,
	`token` text NOT NULL UNIQUE,
	`client_id` text NOT NULL,
	`session_id` text,
	`user_id` text NOT NULL,
	`reference_id` text,
	`authorization_code_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`expires_at` integer,
	`created_at` integer,
	`revoked` integer,
	`rotated_at` integer,
	`rotation_replay_response` text,
	`rotation_replay_expires_at` integer,
	`auth_time` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	CONSTRAINT `fk_oauth_refresh_token_client_id_oauth_client_client_id_fk` FOREIGN KEY (`client_id`) REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_refresh_token_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_oauth_refresh_token_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_oauth_refresh_token`(`id`, `token`, `client_id`, `session_id`, `user_id`, `reference_id`, `authorization_code_id`, `resources`, `requested_user_info_claims`, `expires_at`, `created_at`, `revoked`, `rotated_at`, `rotation_replay_response`, `rotation_replay_expires_at`, `auth_time`, `confirmation`, `scopes`) SELECT `id`, `token`, `client_id`, `session_id`, `user_id`, `reference_id`, `authorization_code_id`, `resources`, `requested_user_info_claims`, `expires_at`, `created_at`, `revoked`, `rotated_at`, `rotation_replay_response`, `rotation_replay_expires_at`, `auth_time`, `confirmation`, `scopes` FROM `oauth_refresh_token`;--> statement-breakpoint
DROP TABLE `oauth_refresh_token`;--> statement-breakpoint
ALTER TABLE `__new_oauth_refresh_token` RENAME TO `oauth_refresh_token`;--> statement-breakpoint
CREATE TABLE `oauth_access_token` (
	`id` text PRIMARY KEY,
	`token` text UNIQUE,
	`client_id` text NOT NULL,
	`session_id` text,
	`user_id` text,
	`reference_id` text,
	`authorization_code_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`refresh_id` text,
	`expires_at` integer,
	`created_at` integer,
	`revoked` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	CONSTRAINT `fk_oauth_access_token_client_id_oauth_client_client_id_fk` FOREIGN KEY (`client_id`) REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_access_token_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_oauth_access_token_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_access_token_refresh_id_oauth_refresh_token_id_fk` FOREIGN KEY (`refresh_id`) REFERENCES `oauth_refresh_token`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `oauth_access_token`(`id`, `token`, `client_id`, `session_id`, `user_id`, `reference_id`, `authorization_code_id`, `resources`, `requested_user_info_claims`, `refresh_id`, `expires_at`, `created_at`, `revoked`, `confirmation`, `scopes`) SELECT `id`, `token`, `client_id`, `session_id`, `user_id`, `reference_id`, `authorization_code_id`, `resources`, `requested_user_info_claims`, `refresh_id`, `expires_at`, `created_at`, `revoked`, `confirmation`, `scopes` FROM `__tmp_oauth_access_token`;--> statement-breakpoint
DROP TABLE `__tmp_oauth_access_token`;--> statement-breakpoint
CREATE TABLE `__new_oauth_consent` (
	`id` text PRIMARY KEY,
	`client_id` text NOT NULL,
	`user_id` text,
	`reference_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`scopes` text NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	CONSTRAINT `fk_oauth_consent_client_id_oauth_client_client_id_fk` FOREIGN KEY (`client_id`) REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_oauth_consent_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_oauth_consent`(`id`, `client_id`, `user_id`, `reference_id`, `resources`, `requested_user_info_claims`, `scopes`, `created_at`, `updated_at`) SELECT `id`, `client_id`, `user_id`, `reference_id`, `resources`, `requested_user_info_claims`, `scopes`, `created_at`, `updated_at` FROM `oauth_consent`;--> statement-breakpoint
DROP TABLE `oauth_consent`;--> statement-breakpoint
ALTER TABLE `__new_oauth_consent` RENAME TO `oauth_consent`;--> statement-breakpoint
DROP INDEX `notifications_readAt_idx`;--> statement-breakpoint
CREATE INDEX `oauthAccessToken_clientId_idx` ON `oauth_access_token` (`client_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_sessionId_idx` ON `oauth_access_token` (`session_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_userId_idx` ON `oauth_access_token` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_authorizationCodeId_idx` ON `oauth_access_token` (`authorization_code_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_refreshId_idx` ON `oauth_access_token` (`refresh_id`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_expiresAt_idx` ON `oauth_access_token` (`expires_at`);--> statement-breakpoint
CREATE INDEX `oauthConsent_clientId_idx` ON `oauth_consent` (`client_id`);--> statement-breakpoint
CREATE INDEX `oauthConsent_userId_idx` ON `oauth_consent` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_clientId_idx` ON `oauth_refresh_token` (`client_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_sessionId_idx` ON `oauth_refresh_token` (`session_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_userId_idx` ON `oauth_refresh_token` (`user_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_authorizationCodeId_idx` ON `oauth_refresh_token` (`authorization_code_id`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_expiresAt_idx` ON `oauth_refresh_token` (`expires_at`);--> statement-breakpoint
CREATE INDEX `aiConversations_org_user_pinned_last_idx` ON `ai_conversations` (`org_id`,`user_id`,"pinned" desc,"last_message_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX `aiConversations_retention_idx` ON `ai_conversations` (`deleted_at`,`last_message_at`,`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `invitation_pending_orgId_email_uq` ON `invitation` (`organization_id`,lower("email")) WHERE "invitation"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `invitation_status_expiresAt_idx` ON `invitation` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `issueRecurrences_active_nextRunAt_idx` ON `issue_recurrences` (`next_run_at`,`id`) WHERE "issue_recurrences"."active" = 1;--> statement-breakpoint
CREATE INDEX `issues_org_project_active_updated_idx` ON `issues` (`org_id`,`project_id`,`deleted_at`,`archived_at`,"updated_at" desc,"id" asc);--> statement-breakpoint
CREATE INDEX `issues_org_active_updated_idx` ON `issues` (`org_id`,`deleted_at`,`archived_at`,"updated_at" desc,"id" asc);--> statement-breakpoint
CREATE UNIQUE INDEX `member_orgId_userId_uq` ON `member` (`organization_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `notifications_org_user_read_created_idx` ON `notifications` (`org_id`,`user_id`,`read_at`,"created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX `oauthClientAssertion_expiresAt_idx` ON `oauth_client_assertion` (`expires_at`);--> statement-breakpoint
CREATE INDEX `quotaReservations_status_updatedAt_idx` ON `quota_reservations` (`status`,`updated_at`);--> statement-breakpoint
CREATE INDEX `session_expiresAt_idx` ON `session` (`expires_at`);--> statement-breakpoint
CREATE INDEX `stripeWebhookEvents_createdAt_idx` ON `stripe_webhook_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `subscriptions_stripeCustomerId_idx` ON `subscriptions` (`stripe_customer_id`);--> statement-breakpoint
CREATE INDEX `subscriptions_stripeSubscriptionId_idx` ON `subscriptions` (`stripe_subscription_id`);--> statement-breakpoint
CREATE INDEX `verification_expiresAt_idx` ON `verification` (`expires_at`);--> statement-breakpoint
CREATE INDEX `webhookDeliveries_org_webhook_created_idx` ON `webhook_deliveries` (`org_id`,`webhook_id`,"created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX `webhookDeliveries_status_updatedAt_idx` ON `webhook_deliveries` (`status`,`updated_at`);--> statement-breakpoint
CREATE INDEX `webhookDeliveries_createdAt_idx` ON `webhook_deliveries` (`created_at`);--> statement-breakpoint
CREATE INDEX `notifications_readAt_idx` ON `notifications` (`read_at`) WHERE "notifications"."read_at" is not null;