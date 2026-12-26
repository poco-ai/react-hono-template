import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ApiErrorCode } from "@workspace/shared";
import type Stripe from "stripe";
import { createAuditDao } from "../src/core/dao/audit.dao";
import { createAuditService } from "../src/core/services/audit.service";
import { createBillingDao } from "../src/features/billing/dao/billing.dao";
import { createBillingService } from "../src/features/billing/services/billing.service";
import { reconcileStripeEvent } from "../src/features/billing/services/stripe-subscriptions";
import { seedOrganization } from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

type BillingDependencies = Parameters<typeof createBillingService>[0];

test("checkout resolves the owner's email inside the service", async () => {
	const requests: Stripe.Checkout.SessionCreateParams[] = [];
	const service = createBillingService({
		trustedOrigins: ["https://app.example.com"],
		appWebUrl: "https://fallback.example.com",
		memberDao: {
			findOwnerEmail: async (orgId: string) => {
				assert.equal(orgId, "org");
				return "owner@example.com";
			},
		},
		stripeSetup: {
			status: "enabled",
			context: {
				priceId: "price_test",
				client: {
					checkout: {
						sessions: {
							create: async (input: Stripe.Checkout.SessionCreateParams) => {
								requests.push(input);
								return { url: "https://checkout.example.com/session" };
							},
						},
					},
				},
			},
		},
	} as unknown as BillingDependencies);
	assert.deepEqual(
		await service.createCheckout("org", "https://app.example.com"),
		{
			url: "https://checkout.example.com/session",
		},
	);
	assert.equal(requests.length, 1);
	assert.equal(requests[0]?.customer_email, "owner@example.com");
	assert.equal(requests[0]?.client_reference_id, "org");
	assert.deepEqual(requests[0]?.subscription_data?.metadata, { orgId: "org" });
	assert.equal(
		requests[0]?.success_url,
		"https://app.example.com/orgs/org/settings/billing?checkout=success",
	);
	await service.createCheckout("org", "https://evil.example.com");
	assert.equal(
		requests[1]?.success_url,
		"https://fallback.example.com/orgs/org/settings/billing?checkout=success",
	);
	assert.equal(
		requests[1]?.cancel_url,
		"https://fallback.example.com/orgs/org/settings/billing?checkout=canceled",
	);
});

test("mock checkout awaits plan cache invalidation after the subscription write", async () => {
	const events: string[] = [];
	let startInvalidation: () => void = () => {};
	const invalidationStarted = new Promise<void>((resolve) => {
		startInvalidation = resolve;
	});
	let releaseInvalidation: () => void = () => {};
	const invalidationGate = new Promise<void>((resolve) => {
		releaseInvalidation = resolve;
	});
	const service = createBillingService({
		memberDao: {
			countByOrg: async () => 2,
		},
		billingDao: {
			upsert: async (orgId: string) => {
				events.push(`upsert:${orgId}`);
				return null;
			},
		},
		stripeSetup: { status: "disabled", context: null },
		mockEnabled: true,
		plans: {
			invalidatePlanCache: async (orgId: string) => {
				startInvalidation();
				await invalidationGate;
				events.push(`invalidate:${orgId}`);
			},
		},
	} as unknown as BillingDependencies);

	const checkout = service.createCheckout("org", "https://app.example.com");
	await invalidationStarted;

	let settled = false;
	checkout.then(() => {
		settled = true;
	});
	await Promise.resolve();
	assert.equal(settled, false);

	releaseInvalidation();
	assert.deepEqual(await checkout, { url: null });
	assert.deepEqual(events, ["upsert:org", "invalidate:org"]);
});

test("missing or partial Stripe configuration still fails closed", async () => {
	for (const status of ["disabled", "incomplete"]) {
		const service = createBillingService({
			stripeSetup: { status, context: null },
			mockEnabled: status === "incomplete",
		} as unknown as BillingDependencies);
		await assert.rejects(
			service.createCheckout("org", "https://app.example.com"),
			(error: unknown) =>
				error instanceof ApiError &&
				error.status === 503 &&
				error.code === ApiErrorCode.SERVICE_UNAVAILABLE,
		);
	}
});

test("mock portal invalidates the plan cache after the subscription write", async () => {
	const events: string[] = [];
	const service = createBillingService({
		billingDao: { upsert: async () => events.push("upsert") },
		plans: { invalidatePlanCache: async () => events.push("invalidate") },
		stripeSetup: { status: "disabled", context: null },
		mockEnabled: true,
	} as unknown as BillingDependencies);
	assert.deepEqual(
		await service.createPortal("org", "https://app.example.com"),
		{ url: null },
	);
	assert.deepEqual(events, ["upsert", "invalidate"]);
});

const subscription = (
	id: string,
	status: Stripe.Subscription.Status,
	created = 1,
): Stripe.Subscription =>
	({
		id,
		status,
		created,
		customer: "cus_1",
		metadata: {},
		items: {
			data: [{ price: { id: "price_test" }, current_period_end: 1770000000 }],
		},
	}) as unknown as Stripe.Subscription;

const event = (
	id: string,
	type: Stripe.Event.Type,
	object: unknown,
): Stripe.Event => ({ id, type, data: { object } }) as Stripe.Event;

const checkout = (id: string, sub: string) =>
	event(id, "checkout.session.completed", {
		mode: "subscription",
		client_reference_id: "org",
		subscription: sub,
	});

const setupStripeTest = (
	retrieve: (id: string) => Promise<Stripe.Subscription>,
) => {
	const { db, sqlite } = createTestDb();
	seedOrganization(sqlite, { id: "org" });
	seedOrganization(sqlite, { id: "new-org" });
	const billingDao = createBillingDao(db);
	const invalidations: string[] = [];
	const handle = reconcileStripeEvent({
		billingDao,
		memberDao: { countByOrg: async () => 2 },
		plans: {
			invalidatePlanCache: async (id) => {
				invalidations.push(id);
			},
		},
		audit: createAuditService(createAuditDao(db)),
		stripeSetup: {
			status: "enabled",
			context: {
				priceId: "price_test",
				webhookSecret: "test",
				client: { subscriptions: { retrieve } } as unknown as Stripe,
			},
		},
	});
	return { handle, billingDao, sqlite, invalidations };
};

test("out-of-order snapshots reconcile Stripe's current subscription once per event", async () => {
	const active = subscription("sub_1", "active");
	let current = active;
	let reads = 0;
	const { handle, billingDao, sqlite, invalidations } = setupStripeTest(
		async () => {
			reads++;
			return current;
		},
	);
	const first = checkout("evt_checkout", "sub_1");
	await handle(first);
	await handle(first);
	assert.equal(reads, 1);
	assert.equal((await billingDao.findByOrg("org")).plan, "pro");
	current = subscription("sub_1", "canceled");
	await handle(event("evt_delete", "customer.subscription.deleted", current));
	await handle(event("evt_old", "customer.subscription.updated", active));
	await handle(first);
	assert.equal((await billingDao.findByOrg("org")).plan, "free");
	assert.equal(
		(await billingDao.findByOrg("org")).stripeSubscriptionId,
		"sub_1",
	);
	assert.equal(await billingDao.stripeRevision("org"), 3);
	assert.deepEqual(
		sqlite.query("SELECT count(*) AS n FROM audit_events").get(),
		{ n: 2 },
	);
	assert.equal(invalidations.length, 5);
});

test("an earlier checkout cannot replace a newer organization subscription", async () => {
	const old = subscription("sub_old", "canceled", 1);
	const fresh = subscription("sub_new", "active", 2);
	const { handle, billingDao } = setupStripeTest(async (id) =>
		id === old.id ? old : fresh,
	);
	await handle(checkout("evt_new", fresh.id));
	await handle(checkout("evt_old", old.id));
	await handle(event("evt_deleted", "customer.subscription.deleted", old));
	assert.equal(
		(await billingDao.findByOrg("org")).stripeSubscriptionId,
		fresh.id,
	);
	assert.equal((await billingDao.findByOrg("org")).plan, "pro");
});

test("legacy subscription arriving ahead of checkout is retried and new checkout metadata resolves directly", async () => {
	const active = subscription("sub_1", "active");
	const { handle, billingDao } = setupStripeTest(async () => active);
	const changed = event("evt_early", "customer.subscription.updated", active);
	await assert.rejects(
		handle(changed),
		(e: unknown) => e instanceof ApiError && e.status === 503,
	);
	assert.equal(await billingDao.findStripeEvent(changed.id), undefined);
	await handle(checkout("evt_checkout", active.id));
	await handle(changed);
	assert.equal(await billingDao.stripeRevision("org"), 2);
	const next = subscription("sub_new", "active", 2);
	next.metadata.orgId = "new-org";
	const nextSetup = setupStripeTest(async () => next);
	await nextSetup.handle(
		event("evt_metadata", "customer.subscription.updated", next),
	);
	assert.equal((await nextSetup.billingDao.findByOrg("new-org")).plan, "pro");
});

test("concurrent reconciliations cannot overwrite a newer committed Stripe read", async () => {
	const active = subscription("sub_1", "active");
	active.metadata.orgId = "org";
	const canceled = subscription("sub_1", "canceled");
	let unblock!: () => void;
	let started!: () => void;
	const gate = new Promise<void>((resolve) => {
		unblock = resolve;
	});
	const reading = new Promise<void>((resolve) => {
		started = resolve;
	});
	let reads = 0;
	const { handle, billingDao } = setupStripeTest(async () => {
		if (++reads === 1) {
			started();
			await gate;
			return active;
		}
		return canceled;
	});
	const first = event("evt_slow", "customer.subscription.updated", active);
	const slow = handle(first);
	await reading;
	await handle(event("evt_fast", "customer.subscription.updated", active));
	unblock();
	await assert.rejects(
		slow,
		(e: unknown) => e instanceof ApiError && e.status === 503,
	);
	await handle(first);
	assert.equal((await billingDao.findByOrg("org")).plan, "free");
	assert.equal(await billingDao.stripeRevision("org"), 2);
});
