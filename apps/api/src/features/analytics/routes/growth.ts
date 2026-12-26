import { Hono } from "hono";
import { z } from "zod";
import { ok } from "../../../core/lib/response";
import { validate } from "../../../core/lib/validation";
import {
	requirePermission,
	type SessionEnv,
} from "../../../core/middleware/auth";
import type { GrowthService } from "../services/growth.service";

const query = z.strictObject({ days: z.enum(["7", "28"]).default("7") });
export const createGrowthRoutes = (service: GrowthService) => {
	const permission = requirePermission({ ops: ["growth"] });
	return new Hono<SessionEnv>()
		.get(
			"/api/admin/ops/metrics",
			permission,
			validate(query, "query"),
			async (c) => {
				c.header("Cache-Control", "private, no-store");
				return ok(
					c,
					await service.read(c.req.valid("query").days === "7" ? 7 : 28),
				);
			},
		)
		.post("/api/admin/ops/metrics/test", permission, async (c) => {
			c.header("Cache-Control", "private, no-store");
			const started = Date.now();
			const { status, capture, updatedAt } = await service.read(7, true);
			return ok(c, {
				status,
				capture,
				updatedAt,
				latencyMs: Date.now() - started,
			});
		});
};
