import { OpenAPIHono } from "@hono/zod-openapi";
import { ApiErrorCode } from "@workspace/shared";
import { backgroundFromContext } from "../../core/lib/background";
import { createErrorHandler } from "../../core/lib/on-error";
import type { AnalyticsPort } from "../../core/lib/ports/analytics";
import { fail, ok } from "../../core/lib/response";
import { formatZodError } from "../../core/lib/validation";
import type { Dependencies } from "../../dependencies";
import {
	type ApiKeyEnv,
	assertApiKeyScope,
	forbidFrozenOrg,
	rateLimit,
	requireApiKey,
} from "../api-keys/middleware/api-key";
import {
	createIssueRoute,
	deleteIssueRoute,
	getIssueRoute,
	listIssuesRoute,
	updateIssueRoute,
} from "./issues.routes";
import { listLabelsRoute } from "./labels.routes";
import {
	createProjectRoute,
	getProjectRoute,
	listProjectsRoute,
} from "./projects.routes";

type V1Env = {
	Variables: ApiKeyEnv["Variables"];
};

export const createV1App = (
	dependencies: Dependencies,
	analytics?: AnalyticsPort,
) => {
	const { apiKeyDao, memberDao } = dependencies.daos;
	const { planService, projectService, issueService, labelService } =
		dependencies.services;

	// Validation failures (query/body/params) are answered with the same
	// `{ ok: false, error }` envelope the routes document, instead of the
	// framework's raw ZodError payload.
	const app = new OpenAPIHono<V1Env>({
		defaultHook: (result, c) =>
			result.success
				? undefined
				: fail(c, ApiErrorCode.VALIDATION, formatZodError(result.error), 400),
	});
	const resourceMiddleware = [
		requireApiKey(apiKeyDao),
		rateLimit(planService, dependencies.apiRateLimiters),
		forbidFrozenOrg(memberDao),
	] as const;

	for (const base of ["/projects", "/issues", "/labels"]) {
		app.use(`${base}/*`, ...resourceMiddleware);
	}

	app.openapi(listProjectsRoute, async (c) => {
		assertApiKeyScope(c, "read");
		const orgId = c.get("apiKeyAuth").orgId;
		return ok(
			c,
			await projectService.listProjects(orgId, { includeArchived: false }),
			200,
		);
	});

	app.openapi(createProjectRoute, async (c) => {
		assertApiKeyScope(c, "admin");
		const orgId = c.get("apiKeyAuth").orgId;
		return ok(
			c,
			await projectService.createProject(orgId, c.req.valid("json")),
			201,
		);
	});

	app.openapi(getProjectRoute, async (c) => {
		assertApiKeyScope(c, "read");
		const orgId = c.get("apiKeyAuth").orgId;
		return ok(
			c,
			await projectService.getProject(orgId, c.req.param("projectId")),
			200,
		);
	});

	app.openapi(createIssueRoute, async (c) => {
		assertApiKeyScope(c, "write");
		const orgId = c.get("apiKeyAuth").orgId;
		const issue = await issueService.createIssue(
			orgId,
			c.req.param("projectId"),
			null,
			c.req.valid("json"),
			backgroundFromContext(c),
		);
		return ok(c, issue, 201);
	});

	app.openapi(listIssuesRoute, async (c) => {
		assertApiKeyScope(c, "read");
		const orgId = c.get("apiKeyAuth").orgId;
		return ok(
			c,
			await issueService.listIssues(orgId, null, c.req.valid("query")),
			200,
		);
	});

	app.openapi(getIssueRoute, async (c) => {
		assertApiKeyScope(c, "read");
		const orgId = c.get("apiKeyAuth").orgId;
		return ok(
			c,
			await issueService.getIssueById(orgId, c.req.param("issueId")),
			200,
		);
	});

	app.openapi(updateIssueRoute, async (c) => {
		assertApiKeyScope(c, "write");
		const orgId = c.get("apiKeyAuth").orgId;
		const updated = await issueService.updateIssueById(
			orgId,
			c.req.param("issueId"),
			null,
			c.req.valid("json"),
			backgroundFromContext(c),
		);
		return ok(c, updated, 200);
	});

	app.openapi(deleteIssueRoute, async (c) => {
		assertApiKeyScope(c, "write");
		const orgId = c.get("apiKeyAuth").orgId;
		await issueService.deleteIssueById(
			orgId,
			c.req.param("issueId"),
			null,
			backgroundFromContext(c),
		);
		return ok(c, { deleted: true }, 200);
	});

	app.openapi(listLabelsRoute, async (c) => {
		assertApiKeyScope(c, "read");
		const orgId = c.get("apiKeyAuth").orgId;
		return ok(c, await labelService.listLabels(orgId), 200);
	});

	app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
		type: "http",
		scheme: "bearer",
		description: "API key (sk_...)",
	});

	// The registered routes are fixed for this app instance. Serialize their document
	// on first use so other requests pay no generation cost, including at startup.
	let documentJson: string | undefined;
	app.get("/openapi.json", (c) => {
		documentJson ??= JSON.stringify(
			app.getOpenAPIDocument({
				openapi: "3.0.3",
				info: {
					title: "Issue Tracker Public API",
					version: "1.0.0",
					description:
						"Public API authenticated with Bearer API keys (sk_...). All endpoints are rate limited per key. Issues expose parentId; issue relations are not exposed by this API version yet.",
				},
				servers: [{ url: "/api/v1" }],
				security: [{ bearerAuth: [] }],
			}),
		);
		return c.body(documentJson, 200, { "Content-Type": "application/json" });
	});

	app.onError(createErrorHandler("v1", analytics));

	return app;
};

export type V1App = ReturnType<typeof createV1App>;
