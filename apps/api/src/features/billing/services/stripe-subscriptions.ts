import { ApiError, ApiErrorCode } from "@workspace/shared";
import type Stripe from "stripe";
import type { MemberDao } from "../../../core/dao/member.dao";
import type { AnalyticsPort } from "../../../core/lib/ports/analytics";
import type { AuditService } from "../../../core/services/audit.service";
import type { PlanService } from "../../../core/services/plan.service";
import type { BillingDao } from "../dao/billing.dao";
import type { SubscriptionPatch } from "../dto/subscription.dto";
import {
	isStripeConfigured,
	type StripeSetup,
	stripeUnavailableMessage,
} from "../lib/stripe";

const referenceId = (value: string | { id: string } | null) =>
	typeof value === "string" ? value : value?.id;

const planFor = (status: Stripe.Subscription.Status) =>
	status === "active" || status === "trialing" || status === "past_due"
		? ("pro" as const)
		: ("free" as const);

type Dependencies = {
	billingDao: BillingDao;
	memberDao: Pick<MemberDao, "countByOrg">;
	stripeSetup: StripeSetup;
	plans: Pick<PlanService, "invalidatePlanCache">;
	audit?: Pick<AuditService, "prepare">;
	analytics?: AnalyticsPort;
};

/** Events are wake-ups; their embedded snapshots may already be obsolete. */
export const reconcileStripeEvent =
	({
		billingDao,
		memberDao,
		stripeSetup,
		plans,
		audit,
		analytics,
	}: Dependencies) =>
	async (event: Stripe.Event): Promise<void> => {
		if (
			event.type !== "checkout.session.completed" &&
			event.type !== "customer.subscription.updated" &&
			event.type !== "customer.subscription.deleted"
		)
			return;
		if (!isStripeConfigured(stripeSetup)) {
			throw new ApiError(
				ApiErrorCode.SERVICE_UNAVAILABLE,
				stripeUnavailableMessage(stripeSetup),
			);
		}

		const receipt = await billingDao.findStripeEvent(event.id);
		if (receipt) {
			// The previous delivery may have committed but failed to invalidate KV.
			await plans.invalidatePlanCache(receipt.orgId);
			return;
		}

		const stripe = stripeSetup.context;
		let orgId: string | undefined;
		let subscriptionId: string;
		if (event.type === "checkout.session.completed") {
			const session = event.data.object;
			const id = referenceId(session.subscription);
			if (
				session.mode !== "subscription" ||
				!session.client_reference_id ||
				!id
			)
				return;
			orgId = session.client_reference_id;
			subscriptionId = id;
		} else {
			const subscription = event.data.object;
			subscriptionId = subscription.id;
			orgId =
				(await billingDao.findStripeEventOrg(subscriptionId)) ??
				subscription.metadata?.orgId;
			const customer = referenceId(subscription.customer);
			if (!orgId && customer)
				orgId = (await billingDao.findByStripeCustomer(customer))?.orgId;
			if (!orgId) {
				// Older checkouts did not attach orgId to subscription metadata.
				// Let Stripe retry our product after its checkout maps the customer.
				if (
					subscription.items.data.some(
						(item) => item.price.id === stripe.priceId,
					)
				) {
					throw new ApiError(
						ApiErrorCode.SERVICE_UNAVAILABLE,
						"Subscription organization pending checkout",
					);
				}
				return;
			}
		}

		const revision = await billingDao.stripeRevision(orgId);
		const current = await billingDao.findByOrg(orgId);
		const incoming = await stripe.client.subscriptions.retrieve(subscriptionId);
		if (
			current.stripeSubscriptionId !== incoming.id &&
			!incoming.items.data.some((item) => item.price.id === stripe.priceId)
		)
			return;
		let apply = true;
		if (
			current.stripeSubscriptionId &&
			current.stripeSubscriptionId !== subscriptionId
		) {
			const bound = await stripe.client.subscriptions.retrieve(
				current.stripeSubscriptionId,
			);
			// One organization has one subscription. Keep the newer checkout
			// even when an old subscription's cancellation arrives afterwards.
			apply =
				incoming.created > bound.created ||
				(incoming.created === bound.created && incoming.id > bound.id);
		}

		let patch: SubscriptionPatch | undefined;
		if (apply) {
			const periodEnd = incoming.items.data[0]?.current_period_end;
			patch = {
				plan: planFor(incoming.status),
				status: incoming.status,
				stripeCustomerId: referenceId(incoming.customer),
				// Retain the identity after cancellation for delayed events.
				stripeSubscriptionId: incoming.id,
				currentPeriodEnd:
					incoming.status !== "canceled" && periodEnd
						? new Date(periodEnd * 1000)
						: null,
				seats:
					event.type === "checkout.session.completed" ||
					!current.stripeSubscriptionId
						? await memberDao.countByOrg(orgId)
						: current.seats,
			};
		}
		const change =
			patch && current.plan !== patch.plan
				? audit?.prepare({
						orgId,
						actorType: "system",
						action: "billing.plan_changed",
						targetType: "subscription",
						targetId: orgId,
						before: { plan: current.plan },
						after: { plan: patch.plan },
					})
				: undefined;
		const committed = await billingDao.applyStripeEvent(
			{
				eventId: event.id,
				orgId,
				subscriptionId,
				revision: revision + 1,
			},
			patch,
			change,
		);
		if (!committed && !(await billingDao.findStripeEvent(event.id))) {
			// Retry from a fresh Stripe read after a concurrent distinct event.
			throw new ApiError(
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"Concurrent subscription reconciliation, retry",
			);
		}
		await plans.invalidatePlanCache(orgId);
		if (
			committed &&
			patch &&
			current.plan !== patch.plan &&
			analytics?.enabled
		) {
			analytics.groupIdentify({
				groupType: "organization",
				groupKey: orgId,
				properties: {
					plan: patch.plan,
					subscription_status: patch.status,
				},
			});
			analytics.capture({
				distinctId: `org:${orgId}`,
				event: "billing.plan_changed",
				groups: { organization: orgId },
				properties: {
					previous_plan: current.plan,
					next_plan: patch.plan,
					stripe_event_type: event.type,
					source: "stripe",
				},
			});
		}
	};
