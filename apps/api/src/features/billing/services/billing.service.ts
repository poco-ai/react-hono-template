import { ApiError, ApiErrorCode, PLANS } from "@workspace/shared";
import type { MemberDao } from "../../../core/dao/member.dao";
import type { AnalyticsPort } from "../../../core/lib/ports/analytics";
import {
	REMOTE_BILLING_FORBIDDEN_MESSAGE,
	type RemoteBillingClient,
	withStorageUsageOverride,
} from "../../../core/lib/remote-billing";
import type { AuditService } from "../../../core/services/audit.service";
import type { PlanService } from "../../../core/services/plan.service";
import type { BillingDao } from "../dao/billing.dao";
import type {
	BillingDto,
	BillingLimits,
	CheckoutResponseDto,
	PortalResponseDto,
} from "../dto/billing.dto";
import {
	isStripeConfigured,
	type StripeSetup,
	stripeUnavailableMessage,
} from "../lib/stripe";
import type { QuotaService } from "./quota.service";
import type { StorageUsageService } from "./storage-usage.service";
import { reconcileStripeEvent } from "./stripe-subscriptions";

export const createBillingService = ({
	billingDao,
	memberDao,
	projectDao,
	webhookDao,
	stripeSetup,
	mockEnabled,
	plans,
	storageUsage,
	quota,
	remoteBilling,
	audit,
	analytics,
	trustedOrigins = [],
	appWebUrl = "http://localhost:5173",
}: {
	billingDao: BillingDao;
	memberDao: MemberDao;
	projectDao?: { countByOrg: (orgId: string) => Promise<number> };
	webhookDao?: { countByOrg: (orgId: string) => Promise<number> };
	stripeSetup: StripeSetup;
	mockEnabled: boolean;
	plans: PlanService;
	storageUsage?: Pick<StorageUsageService, "getOrgUsage">;
	quota?: Pick<QuotaService, "overview">;
	remoteBilling?: Pick<RemoteBillingClient, "getEntitlements">;
	audit?: Pick<AuditService, "prepare" | "record">;
	analytics?: AnalyticsPort;
	trustedOrigins?: readonly string[];
	appWebUrl?: string;
}) => {
	const allowedOrigins = new Set(
		trustedOrigins
			.map((entry) => entry.trim().replace(/\/+$/, ""))
			.filter((entry) => entry.length > 0),
	);
	const fallbackOrigin = appWebUrl.trim().replace(/\/+$/, "");
	const resolveRedirectOrigin = (origin: string): string => {
		const normalized = origin.trim().replace(/\/+$/, "");
		return normalized && allowedOrigins.has(normalized)
			? normalized
			: fallbackOrigin;
	};
	const remoteManagedError = () =>
		new ApiError(ApiErrorCode.FORBIDDEN, REMOTE_BILLING_FORBIDDEN_MESSAGE);
	const afterPlanChange = async (
		orgId: string,
		previousPlan: string,
		nextPlan: string,
		actor: { actorType: "user" | "system"; actorId?: string | null },
	) => {
		await plans.invalidatePlanCache(orgId);
		if (previousPlan === nextPlan) return;
		if (analytics?.enabled) {
			analytics.groupIdentify({
				groupType: "organization",
				groupKey: orgId,
				distinctId: actor.actorId ?? undefined,
				properties: { plan: nextPlan },
			});
			analytics.capture({
				distinctId: actor.actorId ?? `org:${orgId}`,
				event: "billing.plan_changed",
				groups: { organization: orgId },
				properties: {
					previous_plan: previousPlan,
					next_plan: nextPlan,
					source: "mock",
				},
			});
		}
		await audit?.record({
			orgId,
			actorType: actor.actorType,
			actorId: actor.actorId,
			action: "billing.plan_changed",
			targetType: "subscription",
			targetId: orgId,
			before: { plan: previousPlan },
			after: { plan: nextPlan },
		});
	};

	const requireCompleteStripe = () => {
		if (isStripeConfigured(stripeSetup)) {
			return stripeSetup.context;
		}
		if (stripeSetup.status === "disabled" && mockEnabled) {
			return null;
		}
		throw new ApiError(
			ApiErrorCode.SERVICE_UNAVAILABLE,
			stripeUnavailableMessage(stripeSetup),
		);
	};

	const localWebhookHandler = reconcileStripeEvent({
		billingDao,
		memberDao,
		stripeSetup,
		plans,
		audit,
		analytics,
	});

	return {
		getBilling: async (orgId: string): Promise<BillingDto> => {
			if (remoteBilling) {
				const [entitlements, members, projects, webhooks, storage] =
					await Promise.all([
						remoteBilling.getEntitlements(orgId),
						memberDao.countByOrg(orgId),
						projectDao ? projectDao.countByOrg(orgId) : Promise.resolve(0),
						webhookDao ? webhookDao.countByOrg(orgId) : Promise.resolve(0),
						storageUsage
							? storageUsage.getOrgUsage(orgId)
							: Promise.resolve(null),
					]);
				const overview = withStorageUsageOverride(
					entitlements.quota,
					storageUsage ? (storage?.total ?? 0) : undefined,
				);
				const storageMeter = overview.meters.find(
					(meter) => meter.meter === "storage.bytes",
				);
				const aiMeter = overview.meters.find(
					(meter) => meter.meter === "ai.tokens",
				);
				const limits: BillingLimits = {
					...PLANS[entitlements.plan],
					...entitlements.limits,
					...(storageMeter ? { storageBytes: storageMeter.included } : {}),
					...(aiMeter ? { aiMonthlyTokens: aiMeter.included } : {}),
				};
				return {
					plan: entitlements.plan,
					limits,
					usage: {
						members,
						projects,
						webhooks,
						storageBytes: storage?.total ?? 0,
					},
					meters: overview.meters,
					credits: overview.credits,
					stripeEnabled: false,
					mockMode: false,
					currentPeriodEnd: null,
				};
			}
			const subscription = await billingDao.findByOrg(orgId);
			const [members, projects, webhooks, storage] = await Promise.all([
				memberDao.countByOrg(orgId),
				projectDao ? projectDao.countByOrg(orgId) : Promise.resolve(0),
				webhookDao ? webhookDao.countByOrg(orgId) : Promise.resolve(0),
				storageUsage ? storageUsage.getOrgUsage(orgId) : Promise.resolve(null),
			]);
			const overview = quota
				? await quota.overview(orgId, storage?.total ?? 0)
				: {
						meters: [],
						credits: { balance: 0, reserved: 0, available: 0 },
					};
			const storageMeter = overview.meters.find(
				(meter) => meter.meter === "storage.bytes",
			);
			const aiMeter = overview.meters.find(
				(meter) => meter.meter === "ai.tokens",
			);
			const limits: BillingLimits = {
				...PLANS[subscription.plan],
				...(storageMeter ? { storageBytes: storageMeter.included } : {}),
				...(aiMeter ? { aiMonthlyTokens: aiMeter.included } : {}),
			};
			return {
				plan: subscription.plan,
				limits,
				usage: {
					members,
					projects,
					webhooks,
					storageBytes: storage?.total ?? 0,
				},
				meters: overview.meters,
				credits: overview.credits,
				stripeEnabled: stripeSetup.status === "enabled",
				mockMode: stripeSetup.status === "disabled" && mockEnabled,
				currentPeriodEnd: subscription.currentPeriodEnd,
			};
		},

		createCheckout: async (
			orgId: string,
			origin: string,
			actorId?: string,
		): Promise<CheckoutResponseDto> => {
			if (remoteBilling) {
				throw remoteManagedError();
			}
			const stripe = requireCompleteStripe();
			if (stripe) {
				const safeOrigin = resolveRedirectOrigin(origin);
				const ownerEmail = await memberDao.findOwnerEmail(orgId);
				const session = await stripe.client.checkout.sessions.create({
					mode: "subscription",
					line_items: [{ price: stripe.priceId, quantity: 1 }],
					customer_email: ownerEmail ?? undefined,
					client_reference_id: orgId,
					subscription_data: { metadata: { orgId } },
					success_url: `${safeOrigin}/orgs/${orgId}/settings/billing?checkout=success`,
					cancel_url: `${safeOrigin}/orgs/${orgId}/settings/billing?checkout=canceled`,
				});
				analytics?.capture({
					distinctId: actorId ?? `org:${orgId}`,
					event: "billing.checkout_started",
					groups: { organization: orgId },
					properties: { mode: "stripe" },
				});
				return { url: session.url };
			}
			const previousPlan =
				(await billingDao.findByOrg?.(orgId))?.plan ?? "free";
			const seats = await memberDao.countByOrg(orgId);
			await billingDao.upsert(orgId, {
				plan: "pro",
				status: "active",
				seats,
			});
			analytics?.capture({
				distinctId: actorId ?? `org:${orgId}`,
				event: "billing.checkout_started",
				groups: { organization: orgId },
				properties: { mode: "mock" },
			});
			await afterPlanChange(orgId, previousPlan, "pro", {
				actorType: "user",
				actorId,
			});
			return { url: null };
		},

		createPortal: async (
			orgId: string,
			origin: string,
			actorId?: string,
		): Promise<PortalResponseDto> => {
			if (remoteBilling) {
				throw remoteManagedError();
			}
			const stripe = requireCompleteStripe();
			if (stripe) {
				const subscription = await billingDao.findByOrg(orgId);
				if (!subscription.stripeCustomerId) {
					throw new ApiError(
						ApiErrorCode.BILLING_ERROR,
						"No billing account for this organization",
					);
				}
				const safeOrigin = resolveRedirectOrigin(origin);
				const session = await stripe.client.billingPortal.sessions.create({
					customer: subscription.stripeCustomerId,
					return_url: `${safeOrigin}/orgs/${orgId}/settings/billing`,
				});
				analytics?.capture({
					distinctId: actorId ?? `org:${orgId}`,
					event: "billing.portal_opened",
					groups: { organization: orgId },
					properties: { mode: "stripe" },
				});
				return { url: session.url };
			}
			const previousPlan =
				(await billingDao.findByOrg?.(orgId))?.plan ?? "free";
			await billingDao.upsert(orgId, {
				plan: "free",
				status: "active",
				currentPeriodEnd: null,
			});
			analytics?.capture({
				distinctId: actorId ?? `org:${orgId}`,
				event: "billing.portal_opened",
				groups: { organization: orgId },
				properties: { mode: "mock" },
			});
			await afterPlanChange(orgId, previousPlan, "free", {
				actorType: "user",
				actorId,
			});
			return { url: null };
		},

		handleWebhookEvent: remoteBilling
			? async () => {
					throw remoteManagedError();
				}
			: localWebhookHandler,
	};
};

export type BillingService = ReturnType<typeof createBillingService>;
