CREATE TABLE `stripe_webhook_events` (
	`event_id` text PRIMARY KEY,
	`org_id` text NOT NULL,
	`subscription_id` text NOT NULL,
	`revision` integer NOT NULL,
	CONSTRAINT `fk_stripe_webhook_events_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stripeWebhookEvents_org_revision_uq` ON `stripe_webhook_events` (`org_id`,`revision`);--> statement-breakpoint
CREATE INDEX `stripeWebhookEvents_subscription_idx` ON `stripe_webhook_events` (`subscription_id`);