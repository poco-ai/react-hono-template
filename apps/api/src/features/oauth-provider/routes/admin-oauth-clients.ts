import {
	createOauthClientSchema,
	updateOauthClientSchema,
} from "@workspace/shared";
import { Hono } from "hono";
import type { Auth } from "../../../core/lib/auth";
import { oauthClientParams } from "../../../core/lib/params";
import { validate } from "../../../core/lib/validation";
import type { SessionEnv } from "../../../core/middleware/auth";
import { requirePermission } from "../../../core/middleware/auth";
import { createOauthClientController } from "../controllers/oauth-client.controller";
import type { OauthClientService } from "../services/oauth-client.service";

/**
 * Platform-admin CRUD endpoints for OAuth 2.1 / OIDC client applications.
 * Mounted in the `admin` phase behind `/api/admin/*` `requireAuth(auth)`.
 */
export const createAdminOauthClientRoutes = ({
	oauthClients,
	auth,
}: {
	oauthClients: OauthClientService;
	auth?: Auth;
}) => {
	const controller = createOauthClientController(oauthClients, auth);
	return new Hono<SessionEnv>()
		.get(
			"/api/admin/oauth-clients",
			requirePermission({ oauthClient: ["list"] }),
			(c) => controller.list(c),
		)
		.post(
			"/api/admin/oauth-clients",
			requirePermission({ oauthClient: ["create"] }),
			validate(createOauthClientSchema, "json"),
			(c) => controller.create(c, c.req.valid("json")),
		)
		.patch(
			"/api/admin/oauth-clients/:clientId",
			requirePermission({ oauthClient: ["update"] }),
			validate(oauthClientParams, "param"),
			validate(updateOauthClientSchema, "json"),
			(c) => controller.update(c, c.req.valid("json")),
		)
		.post(
			"/api/admin/oauth-clients/:clientId/rotate-secret",
			requirePermission({ oauthClient: ["update"] }),
			validate(oauthClientParams, "param"),
			(c) => controller.rotateSecret(c),
		)
		.delete(
			"/api/admin/oauth-clients/:clientId",
			requirePermission({ oauthClient: ["delete"] }),
			validate(oauthClientParams, "param"),
			(c) => controller.remove(c),
		);
};
