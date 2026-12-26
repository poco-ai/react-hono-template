import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ApiErrorCode } from "@workspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { createAuditDao } from "../src/core/dao/audit.dao";
import { createMemberDao } from "../src/core/dao/member.dao";
import { createErrorHandler } from "../src/core/lib/on-error";
import {
	type AnalyticsPort,
	createAnalyticsHolder,
	noopAnalytics,
} from "../src/core/lib/ports/analytics";
import {
	patchRequestMeta,
	runWithRequestMeta,
} from "../src/core/lib/request-context";
import { createAuditService } from "../src/core/services/audit.service";
import {
	createPlanService,
	createStaticPlanSource,
} from "../src/core/services/plan.service";
import {
	DEFAULT_API_SAMPLE_RATE,
	DEFAULT_POSTHOG_HOST,
	DEFAULT_SLOW_REQUEST_MS,
	resolveAnalyticsConfig,
} from "../src/features/analytics/config";
import {
	createPostHogAnalytics,
	type PostHogClientLike,
} from "../src/features/analytics/posthog";
import { createBillingDao } from "../src/features/billing/dao/billing.dao";
import { createBillingService } from "../src/features/billing/services/billing.service";
import { seedMember, seedOrganization, seedUser } from "./helpers/fixtures";
import { createTestDb } from "./helpers/test-db";

const createStubClient = () => {
	const captures: Array<Parameters<PostHogClientLike["capture"]>[0]> = [];
	const identifies: Array<Parameters<PostHogClientLike["identify"]>[0]> = [];
	const groupIdentifies: Array<
		Parameters<PostHogClientLike["groupIdentify"]>[0]
	> = [];
	const exceptions: Array<{
		error: unknown;
		distinctId?: string;
		properties?: Record<string, unknown>;
	}> = [];
	let flushes = 0;
	let shutdowns = 0;
	let shouldThrow = false;

	const client: PostHogClientLike = {
		capture: (payload) => {
			if (shouldThrow) throw new Error("network down");
			captures.push(payload);
		},
		identify: (payload) => {
			if (shouldThrow) throw new Error("network down");
			identifies.push(payload);
		},
		groupIdentify: (payload) => {
			if (shouldThrow) throw new Error("network down");
			groupIdentifies.push(payload);
		},
		captureException: (error, distinctId, properties) => {
			if (shouldThrow) throw new Error("network down");
			exceptions.push({ error, distinctId, properties });
		},
		isFeatureEnabled: async (key) => {
			if (shouldThrow) throw new Error("flag error");
			return key === "enabled-flag";
		},
		getFeatureFlag: async (key) => {
			if (shouldThrow) throw new Error("flag error");
			return key === "variant-flag" ? "beta" : false;
		},
		getAllFlags: async () => {
			if (shouldThrow) throw new Error("flag error");
			return { "enabled-flag": true, "variant-flag": "beta" };
		},
		flush: async () => {
			if (shouldThrow) throw new Error("flush error");
			flushes += 1;
		},
		shutdown: async () => {
			if (shouldThrow) throw new Error("shutdown error");
			shutdowns += 1;
		},
	};

	return {
		client,
		captures,
		identifies,
		groupIdentifies,
		exceptions,
		getFlushes: () => flushes,
		getShutdowns: () => shutdowns,
		setThrow: (value: boolean) => {
			shouldThrow = value;
		},
	};
};

test("resolveAnalyticsConfig defaults to disabled and normalizes options", () => {
	const empty = resolveAnalyticsConfig({});
	assert.equal(empty.enabled, false);
	assert.equal(empty.apiKey, null);
	assert.equal(empty.host, DEFAULT_POSTHOG_HOST);
	assert.equal(empty.apiSampleRate, DEFAULT_API_SAMPLE_RATE);
	assert.equal(empty.slowRequestMs, DEFAULT_SLOW_REQUEST_MS);

	const missingKey = resolveAnalyticsConfig({ POSTHOG_ENABLED: "true" });
	assert.equal(missingKey.enabled, false);

	const enabled = resolveAnalyticsConfig({
		POSTHOG_ENABLED: "true",
		POSTHOG_API_KEY: " phc_test_key ",
		POSTHOG_HOST: "https://eu.i.posthog.com///",
		POSTHOG_PERSONAL_API_KEY: " phx_personal ",
		POSTHOG_API_SAMPLE_RATE: "1.5",
		POSTHOG_SLOW_REQUEST_MS: "2500",
	});
	assert.equal(enabled.enabled, true);
	assert.equal(enabled.apiKey, "phc_test_key");
	assert.equal(enabled.host, "https://eu.i.posthog.com");
	assert.equal(enabled.personalApiKey, "phx_personal");
	assert.equal(enabled.apiSampleRate, 1);
	assert.equal(enabled.slowRequestMs, 2500);
});

test("createPostHogAnalytics returns noop when disabled and lazily initializes when enabled", async () => {
	let constructed = 0;
	const disabled = createPostHogAnalytics(resolveAnalyticsConfig({}), {
		clientFactory: () => {
			constructed += 1;
			return createStubClient().client;
		},
	});
	assert.equal(disabled, noopAnalytics);
	assert.equal(disabled.enabled, false);
	disabled.capture({ distinctId: "u1", event: "noop" });
	assert.equal(constructed, 0);

	const stub = createStubClient();
	const active = createPostHogAnalytics(
		resolveAnalyticsConfig({
			POSTHOG_ENABLED: "true",
			POSTHOG_API_KEY: "phc_123",
		}),
		{
			clientFactory: () => {
				constructed += 1;
				return stub.client;
			},
		},
	);
	assert.equal(active.enabled, true);
	assert.equal(constructed, 0);
	// Flush before any event stays a no-op without constructing the client.
	await active.flush();
	assert.equal(constructed, 0);

	await runWithRequestMeta(
		{
			requestId: "req-1",
			ipAddress: "203.0.113.10",
			userAgent: "TestAgent/1.0",
		},
		async () => {
			patchRequestMeta({ userId: "user-1", orgId: "org-1" });
			active.identify({
				distinctId: "user-1",
				properties: { email: "a@example.com" },
				setOnce: { created_at: "2026-01-01T00:00:00.000Z" },
			});
			active.groupIdentify({
				groupType: "organization",
				groupKey: "org-1",
				distinctId: "user-1",
				properties: { plan: "free" },
			});
			active.capture({
				distinctId: "user-1",
				event: "issue.created",
				groups: { organization: "org-1" },
				properties: { priority: "high" },
			});
			active.capture({
				distinctId: "user-1",
				event: "issue.completed",
				properties: { version: 1 },
				includeRequestMeta: false,
			});
			active.captureException({
				error: new Error("boom"),
				properties: { error_surface: "api" },
			});
		},
	);

	assert.equal(constructed, 1);
	assert.equal(stub.identifies.length, 1);
	assert.deepEqual(stub.identifies[0]?.properties, {
		$set: { email: "a@example.com" },
		$set_once: { created_at: "2026-01-01T00:00:00.000Z" },
	});
	assert.equal(stub.groupIdentifies.length, 1);
	assert.equal(stub.captures[0]?.properties?.request_id, "req-1");
	assert.equal(stub.captures[0]?.properties?.$ip, "203.0.113.10");
	assert.equal(stub.captures[0]?.properties?.priority, "high");
	assert.deepEqual(stub.captures[1]?.properties, { version: 1 });
	assert.equal(stub.exceptions[0]?.distinctId, "user-1");
	assert.equal(stub.exceptions[0]?.properties?.org_id, "org-1");

	assert.equal(await active.isFeatureEnabled("enabled-flag", "user-1"), true);
	assert.equal(await active.getFeatureFlag("variant-flag", "user-1"), "beta");
	assert.deepEqual(await active.getAllFlags("user-1"), {
		"enabled-flag": true,
		"variant-flag": "beta",
	});

	await active.flush();
	await active.shutdown();
	assert.equal(stub.getFlushes(), 1);
	assert.equal(stub.getShutdowns(), 1);

	// Analytics errors are swallowed and never throw into request paths.
	stub.setThrow(true);
	active.capture({ distinctId: "u1", event: "safe" });
	assert.equal(
		await active.isFeatureEnabled("enabled-flag", "user-1"),
		undefined,
	);
	assert.deepEqual(await active.getAllFlags("user-1"), {});
	await active.flush();
});

test("createErrorHandler reports only unhandled 500 errors to analytics", async () => {
	const stub = createStubClient();
	const analytics = createPostHogAnalytics(
		resolveAnalyticsConfig({
			POSTHOG_ENABLED: "true",
			POSTHOG_API_KEY: "phc_123",
		}),
		{ clientFactory: () => stub.client },
	);

	const app = new Hono();
	app.onError(createErrorHandler("api", analytics));
	app.get("/api-error", () => {
		throw new ApiError(ApiErrorCode.NOT_FOUND, "missing");
	});
	app.get("/zod-error", () => {
		z.object({ id: z.string() }).parse({});
		return new Response("ok");
	});
	app.get("/boom", () => {
		throw new Error("unexpected db crash");
	});

	const r1 = await app.request("/api-error");
	assert.equal(r1.status, 404);
	const r2 = await app.request("/zod-error");
	assert.equal(r2.status, 400);
	assert.equal(stub.exceptions.length, 0);

	const r3 = await app.request("/boom");
	assert.equal(r3.status, 500);
	assert.equal(stub.exceptions.length, 1);
	assert.equal(stub.exceptions[0]?.properties?.error_surface, "api");
	assert.equal(stub.exceptions[0]?.properties?.path, "/boom");
});

test("auditService mirrors audit actions without leaking before/after blobs", async () => {
	const { sqlite, db } = createTestDb();
	seedOrganization(sqlite, { id: "org-1" });
	const stub = createStubClient();
	const holder = createAnalyticsHolder();
	const analytics = createPostHogAnalytics(
		resolveAnalyticsConfig({
			POSTHOG_ENABLED: "true",
			POSTHOG_API_KEY: "phc_123",
		}),
		{ clientFactory: () => stub.client },
	);
	const auditService = createAuditService(createAuditDao(db), holder.analytics);
	holder.set(analytics);

	await auditService.record({
		orgId: "org-1",
		actorType: "user",
		actorId: "user-1",
		action: "member.invited",
		targetType: "invitation",
		targetId: "inv-1",
		after: { email: "secret@example.com", role: "member" },
	});

	assert.equal(stub.captures.length, 1);
	assert.equal(stub.captures[0]?.event, "audit.member.invited");
	assert.deepEqual(stub.captures[0]?.groups, { organization: "org-1" });
	assert.equal(stub.captures[0]?.properties?.email, undefined);
	assert.equal(stub.captures[0]?.properties?.target_id, "inv-1");
});

test("billingService tracks checkout and plan changes with organization group updates", async () => {
	const { sqlite, db } = createTestDb();
	seedUser(sqlite, { id: "user-1" });
	seedOrganization(sqlite, { id: "org-1" });
	seedMember(sqlite, { orgId: "org-1", userId: "user-1", role: "owner" });

	const stub = createStubClient();
	const analytics: AnalyticsPort = createPostHogAnalytics(
		resolveAnalyticsConfig({
			POSTHOG_ENABLED: "true",
			POSTHOG_API_KEY: "phc_123",
		}),
		{ clientFactory: () => stub.client },
	);

	const memoryCache = {
		get: async () => null,
		set: async () => true,
		delete: async () => true,
	};
	const billingService = createBillingService({
		billingDao: createBillingDao(db),
		memberDao: createMemberDao(db),
		stripeSetup: { status: "disabled", context: null },
		mockEnabled: true,
		plans: createPlanService(createStaticPlanSource("free"), memoryCache),
		analytics,
	});

	await billingService.createCheckout(
		"org-1",
		"http://localhost:5173",
		"user-1",
	);

	assert.deepEqual(
		stub.captures.map((c) => c.event),
		["billing.checkout_started", "billing.plan_changed"],
	);
	assert.equal(stub.groupIdentifies.length, 1);
	assert.equal(stub.groupIdentifies[0]?.groupType, "organization");
	assert.equal(stub.groupIdentifies[0]?.groupKey, "org-1");
	assert.equal(stub.groupIdentifies[0]?.properties?.plan, "pro");
});
