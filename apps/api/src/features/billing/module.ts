import { ApiErrorCode } from "@workspace/shared";
import type { FeatureModule, StripeWebhookHandler } from "../../core/compose";
import type {
	AttachmentUsageDao,
	MediaAssetUsageDao,
	PendingUploadUsageDao,
} from "../../core/lib/ports/storage-usage";
import {
	createRemoteBillingClient,
	DEFAULT_LOCAL_BILLING_CONFIG,
	REMOTE_BILLING_FORBIDDEN_MESSAGE,
} from "../../core/lib/remote-billing";
import { fail } from "../../core/lib/response";
import type { FullFeatureContext } from "../../feature-context";
import { createStripeController } from "./controllers/stripe.controller";
import { createBillingDao } from "./dao/billing.dao";
import { createQuotaDao } from "./dao/quota.dao";
import { type StripeSetup, setupStripe } from "./lib/stripe";
import { createAdminQuotaRoutes } from "./routes/admin-quota";
import { createBillingRoutes } from "./routes/billing";
import { createInternalBillingRoutes } from "./routes/internal-billing";
import { createBillingService } from "./services/billing.service";
import {
	createQuotaCleanupHandler,
	createQuotaService,
	type QuotaService,
} from "./services/quota.service";
import { createRemoteQuotaService } from "./services/remote-quota.service";
import { createStorageUsageService } from "./services/storage-usage.service";

export type BillingDaos = { billingDao: ReturnType<typeof createBillingDao> };

/**
 * Billing: subscriptions, quota ledger and storage accounting. Registers
 * first among the features (mirroring the former dependencies.ts, where
 * `quotaService` was the first feature service built) so every plan-gated
 * feature can consume quota and storage usage.
 *
 * In `local` mode, the DB-backed plan source replaces the holder's static free
 * default and `/internal/billing/*` is mounted (failing closed with 404 when
 * `INTERNAL_SERVICE_TOKEN` is unset). In `remote` mode, plans, quotas and
 * credits delegate to the central billing hub and local mutations fail closed.
 */
export const billingModule = {
	id: "billing",
	platform: (env) => ({
		stripeSetup: setupStripe({
			secretKey: env.STRIPE_SECRET_KEY,
			priceId: env.STRIPE_PRICE_ID,
			webhookSecret: env.STRIPE_WEBHOOK_SECRET,
		}),
	}),
	createDaos: ({ db }) => ({ billingDao: createBillingDao(db) }),
	register: (ctx) => {
		const billingMode = ctx.billingMode ?? DEFAULT_LOCAL_BILLING_CONFIG;
		const isRemote = billingMode.mode === "remote";
		let remoteClient: ReturnType<typeof createRemoteBillingClient> | undefined;
		let quotaService: QuotaService;

		let quotaDao: ReturnType<typeof createQuotaDao> | undefined;
		if (isRemote) {
			if (!billingMode.remote) {
				throw new Error(
					"BILLING_MODE=remote requires remote billing configuration.",
				);
			}
			remoteClient = createRemoteBillingClient(billingMode.remote);
			ctx.setPlanSource(remoteClient.planSource);
			quotaService = createRemoteQuotaService({
				client: remoteClient,
				usageSinks: ctx.quotaUsageSinks,
			});
		} else {
			ctx.setPlanSource({
				load: async (orgId) => {
					const subscription = await ctx.daos.billingDao.findByOrg(orgId);
					return subscription.plan === "pro" ? "pro" : "free";
				},
			});
			quotaDao = createQuotaDao(ctx.db);
			quotaService = createQuotaService({
				dao: quotaDao,
				plans: ctx.core.planService,
				audit: ctx.core.auditService,
				// Live array: ai appends its usage sink when it registers later
				// in phase B; the quota service reads it at settle time.
				usageSinks: ctx.quotaUsageSinks,
			});
		}

		const attachments = ctx.features.findDaos<{
			daos: {
				attachmentDao: AttachmentUsageDao & {
					existsByKey?: (key: string) => Promise<boolean>;
				};
				pendingUploadDao: PendingUploadUsageDao;
				mediaAssetDao: MediaAssetUsageDao & {
					existsByKey?: (key: string) => Promise<boolean>;
				};
			};
		}>("attachments");
		const storageUsageService = attachments
			? createStorageUsageService({
					attachmentDao: attachments.attachmentDao,
					pendingUploadDao: attachments.pendingUploadDao,
					mediaAssetDao: attachments.mediaAssetDao,
					plans: ctx.core.planService,
					quota: quotaService,
				})
			: undefined;
		const billingService = createBillingService({
			billingDao: ctx.daos.billingDao,
			memberDao: ctx.daos.memberDao,
			projectDao: ctx.features.findDaos<{
				daos: {
					projectDao: { countByOrg: (orgId: string) => Promise<number> };
				};
			}>("projects")?.projectDao,
			webhookDao: ctx.features.findDaos<{
				daos: {
					webhookDao: { countByOrg: (orgId: string) => Promise<number> };
				};
			}>("webhooks")?.webhookDao,
			stripeSetup: ctx.stripeSetup as StripeSetup,
			mockEnabled: ctx.billingMockEnabled,
			plans: ctx.core.planService,
			storageUsage: storageUsageService,
			quota: quotaService,
			remoteBilling: remoteClient,
			audit: ctx.core.auditService,
			analytics: ctx.analytics,
			trustedOrigins: ctx.trustedOrigins,
			appWebUrl: ctx.appWebUrl,
		});
		// The Stripe webhook sits outside the typed Hono chain (AppType); the
		// billing module contributes it as an app-level handler so `app.ts` never
		// imports the feature.
		const stripeController = createStripeController({
			service: billingService,
			stripeSetup: ctx.stripeSetup as StripeSetup,
		});
		const internalBillingApp = isRemote
			? null
			: createInternalBillingRoutes({
					internalServiceToken: billingMode.internalServiceToken,
					plans: ctx.core.planService,
					quota: quotaService,
					storageUsage: storageUsageService,
					analytics: ctx.analytics,
				});
		return {
			services: { billingService, quotaService },
			routes: [
				{
					phase: "admin",
					create: () => createAdminQuotaRoutes({ quota: quotaService }),
				},
				{
					phase: "org",
					create: () => createBillingRoutes(billingService),
				},
			],
			// Frozen organizations keep this write path so the subscription
			// can be managed or restored.
			freezeWriteExempt: ["/billing"],
			cleanupHandlers: [
				...(quotaDao
					? [
							createQuotaCleanupHandler({
								quotaDao,
								quotaService,
								storageExists: attachments
									? async (key) =>
											Boolean(
												(await attachments.attachmentDao.existsByKey?.(key)) ||
													(await attachments.mediaAssetDao.existsByKey?.(key)),
											)
									: undefined,
							}),
						]
					: []),
				...(isRemote
					? []
					: [
							async (now: Date) => ({
								deletedStripeEvents:
									await ctx.daos.billingDao.deleteExpiredStripeEvents(
										new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
										500,
									),
							}),
						]),
			],
			// Storage accounting is billing-internal (not part of the public
			// service graph) but the attachments feature consumes it.
			extras: {
				storageUsage: storageUsageService,
				stripeWebhook: (isRemote
					? (c) =>
							fail(
								c,
								ApiErrorCode.FORBIDDEN,
								REMOTE_BILLING_FORBIDDEN_MESSAGE,
								403,
							)
					: (c) =>
							stripeController.webhook(c as never)) as StripeWebhookHandler,
				internalBillingApp,
			},
		};
	},
} satisfies FeatureModule<BillingDaos, FullFeatureContext>;

export type BillingContribution = ReturnType<typeof billingModule.register> & {
	daos: BillingDaos;
};
