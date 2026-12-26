import {
	ApiErrorCode,
	type InternalEntitlementsDto,
	type InternalQuotaAuthorizeResultDto,
	type InternalQuotaAuthorizeStorageResultDto,
	type InternalQuotaReconcileGaugeResultDto,
	type InternalQuotaReleaseResultDto,
	type InternalQuotaSettleResultDto,
	internalQuotaAuthorizeSchema,
	internalQuotaAuthorizeStorageSchema,
	internalQuotaReconcileGaugeSchema,
	internalQuotaReleaseSchema,
	internalQuotaSettleSchema,
	PLANS,
} from "@workspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { timingSafeEqualString } from "../../../core/lib/crypto";
import { createErrorHandler } from "../../../core/lib/on-error";
import { adminOrgParams } from "../../../core/lib/params";
import type { AnalyticsPort } from "../../../core/lib/ports/analytics";
import type { PlanNameSource } from "../../../core/lib/ports/plan";
import type { StorageUsage } from "../../../core/lib/ports/storage-usage";
import { patchRequestMeta } from "../../../core/lib/request-context";
import { fail, ok } from "../../../core/lib/response";
import { validate } from "../../../core/lib/validation";
import type { QuotaService } from "../services/quota.service";

const INTERNAL_BILLING_BODY_LIMIT_BYTES = 256 * 1024;
const BEARER_HEADER_PATTERN = /^Bearer\s+(\S+)$/i;

/**
 * Hub-side internal billing/quota API mounted directly in `app.ts` at
 * `/internal/billing` (outside `/api/*` CORS, browser sessions, and `AppType`).
 *
 * - Returns `404` for every request when `INTERNAL_SERVICE_TOKEN` is unset.
 * - Requires `Authorization: Bearer <token>` matched in constant time.
 * - Never logs the Authorization header or token value.
 */
export const createInternalBillingRoutes = ({
	internalServiceToken,
	plans,
	quota,
	storageUsage,
	analytics,
}: {
	internalServiceToken: string | null;
	plans: PlanNameSource;
	quota: Pick<
		QuotaService,
		| "overview"
		| "authorize"
		| "authorizeStorage"
		| "settleWithOutcome"
		| "release"
		| "reconcileGauge"
	>;
	storageUsage?: Pick<StorageUsage, "getOrgUsage">;
	analytics?: AnalyticsPort;
}) => {
	const app = new Hono();
	app.onError(createErrorHandler("internal-billing", analytics));
	app.notFound((c) => fail(c, ApiErrorCode.NOT_FOUND, "Not found", 404));

	app.use("*", async (c, next) => {
		if (!internalServiceToken) {
			return fail(c, ApiErrorCode.NOT_FOUND, "Not found", 404);
		}
		const authHeader = c.req.header("authorization") ?? "";
		const match = BEARER_HEADER_PATTERN.exec(authHeader.trim());
		if (
			!match?.[1] ||
			!(await timingSafeEqualString(match[1], internalServiceToken))
		) {
			return fail(c, ApiErrorCode.UNAUTHORIZED, "Unauthorized", 401);
		}
		await next();
	});

	app.use(
		"*",
		bodyLimit({
			maxSize: INTERNAL_BILLING_BODY_LIMIT_BYTES,
			onError: (c) =>
				fail(c, ApiErrorCode.FILE_TOO_LARGE, "Request body too large", 413),
		}),
	);

	app.get(
		"/orgs/:orgId/entitlements",
		validate(adminOrgParams, "param"),
		async (c) => {
			const { orgId } = c.req.valid("param");
			patchRequestMeta({ orgId });
			const [plan, storage] = await Promise.all([
				plans.getPlanForOrg(orgId),
				storageUsage ? storageUsage.getOrgUsage(orgId) : Promise.resolve(null),
			]);
			const overview = await quota.overview(orgId, storage?.total ?? 0);
			return ok<InternalEntitlementsDto>(c, {
				orgId,
				plan,
				limits: PLANS[plan],
				quota: overview,
			});
		},
	);

	app.post(
		"/quota/authorize",
		validate(internalQuotaAuthorizeSchema, "json"),
		async (c) => {
			const body = c.req.valid("json");
			patchRequestMeta({ orgId: body.orgId });
			const row = await quota.authorize(body);
			return ok<InternalQuotaAuthorizeResultDto>(c, {
				reserved: true,
				id: row.id,
				status: row.status,
			});
		},
	);

	app.post(
		"/quota/authorize-storage",
		validate(internalQuotaAuthorizeStorageSchema, "json"),
		async (c) => {
			const body = c.req.valid("json");
			patchRequestMeta({ orgId: body.orgId });
			const row = await quota.authorizeStorage(body);
			return ok<InternalQuotaAuthorizeStorageResultDto>(c, {
				reserved: Boolean(row),
			});
		},
	);

	app.post(
		"/quota/settle",
		validate(internalQuotaSettleSchema, "json"),
		async (c) => {
			// Strip client-supplied `aiUsage` so the hub records centralized
			// meter/credit accounting without touching its own `ai_usage_daily`
			// table (child apps run their local usage sink when `won === true`).
			const { aiUsage: _clientAiUsage, ...settleInput } = c.req.valid("json");
			patchRequestMeta({ orgId: settleInput.orgId });
			const won = await quota.settleWithOutcome(settleInput);
			return ok<InternalQuotaSettleResultDto>(c, {
				settled: true,
				won,
			});
		},
	);

	app.post(
		"/quota/release",
		validate(internalQuotaReleaseSchema, "json"),
		async (c) => {
			const body = c.req.valid("json");
			patchRequestMeta({ orgId: body.orgId });
			await quota.release(body);
			return ok<InternalQuotaReleaseResultDto>(c, {
				released: true,
			});
		},
	);

	app.post(
		"/quota/reconcile-gauge",
		validate(internalQuotaReconcileGaugeSchema, "json"),
		async (c) => {
			const body = c.req.valid("json");
			patchRequestMeta({ orgId: body.orgId });
			await quota.reconcileGauge(body);
			return ok<InternalQuotaReconcileGaugeResultDto>(c, {
				reconciled: true,
			});
		},
	);

	return app;
};
