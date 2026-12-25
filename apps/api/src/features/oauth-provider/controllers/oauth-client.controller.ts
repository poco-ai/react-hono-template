import type {
	CreateOauthClientInput,
	UpdateOauthClientInput,
} from "@workspace/shared";
import type { Context } from "hono";
import type { Auth } from "../../../core/lib/auth";
import type { OauthClientParams, ParamContext } from "../../../core/lib/params";
import { ok } from "../../../core/lib/response";
import type { SessionEnv } from "../../../core/middleware/auth";
import type { OauthClientService } from "../services/oauth-client.service";

export const createOauthClientController = (
	service: OauthClientService,
	auth?: Auth,
) => {
	const requireAuthHandle = () => {
		if (!auth) {
			throw new Error("OAuth client routes require an auth instance");
		}
		return auth;
	};

	return {
		list: async (c: Context<SessionEnv>) =>
			ok(c, { items: await service.list() }),

		create: async (c: Context<SessionEnv>, input: CreateOauthClientInput) => {
			const created = await service.create({
				auth: requireAuthHandle(),
				headers: c.req.raw.headers,
				actorId: c.get("session").user.id,
				input,
			});
			return ok(c, created, 201);
		},

		update: async (
			c: ParamContext<OauthClientParams, SessionEnv>,
			input: UpdateOauthClientInput,
		) =>
			ok(
				c,
				await service.update({
					actorId: c.get("session").user.id,
					clientId: c.req.valid("param").clientId,
					input,
				}),
			),

		rotateSecret: async (c: ParamContext<OauthClientParams, SessionEnv>) =>
			ok(
				c,
				await service.rotateSecret({
					auth: requireAuthHandle(),
					headers: c.req.raw.headers,
					actorId: c.get("session").user.id,
					clientId: c.req.valid("param").clientId,
				}),
			),

		remove: async (c: ParamContext<OauthClientParams, SessionEnv>) =>
			ok(
				c,
				await service.remove({
					actorId: c.get("session").user.id,
					clientId: c.req.valid("param").clientId,
				}),
			),
	};
};
