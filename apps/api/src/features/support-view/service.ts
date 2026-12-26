import { ApiError, ApiErrorCode, PLANS } from "@workspace/shared";
import { and, eq, gt, lte } from "drizzle-orm";
import { z } from "zod";
import { hasAdminRole, hasPermission } from "../../core/lib/access";
import type { SessionData } from "../../core/lib/auth";
import { isUniqueConstraintViolation } from "../../core/lib/db-errors";
import type { AuditService } from "../../core/services/audit.service";
import type { PlanService } from "../../core/services/plan.service";
import { runBatch } from "../../db/run-batch";
import {
	auditEvents,
	member,
	organization,
	session,
	supportViews,
	user,
} from "../../db/schema";
import type { Database } from "../../db/types";

const TTL = 15 * 60_000;
export const startSchema = z.strictObject({
	userId: z.string().trim().min(1).max(200),
	orgId: z.string().trim().min(1).max(200),
	reason: z.enum(["access", "billing", "quota"]),
});
type View = typeof supportViews.$inferSelect;
type Options = {
	db: Database;
	enabled: boolean;
	audit: AuditService;
	countMembers: (orgId: string) => Promise<number>;
	plans: Pick<PlanService, "getPlanForOrg">;
};
const forbidden = () =>
	new ApiError(ApiErrorCode.FORBIDDEN, "Support access denied.");
const conflict = () =>
	new ApiError(ApiErrorCode.CONFLICT, "Exit the current support view first.");

/** The admin keeps their own authenticated session. No target token is minted. */
export const createSupportViewService = ({
	db,
	enabled,
	audit,
	plans,
	countMembers,
}: Options) => {
	const current = async (sessionId: string) => {
		const [row] = await db
			.select()
			.from(supportViews)
			.where(eq(supportViews.sessionId, sessionId))
			.limit(1);
		return row;
	};
	const actor = async (auth: SessionData) => {
		const [record] = await db
			.select({
				id: user.id,
				role: user.role,
				banned: user.banned,
				createdAt: session.createdAt,
				impersonatedBy: session.impersonatedBy,
			})
			.from(session)
			.innerJoin(user, eq(user.id, session.userId))
			.where(
				and(
					eq(session.id, auth.session.id),
					eq(session.userId, auth.user.id),
					gt(session.expiresAt, new Date()),
				),
			)
			.limit(1);
		if (
			!record ||
			record.banned ||
			record.impersonatedBy ||
			!hasPermission(record.role, { ops: ["view-as"] })
		)
			throw forbidden();
		return {
			actorId: record.id,
			fresh: Date.now() - record.createdAt.getTime() < TTL,
		};
	};
	// Keep the projection deliberately small. Never reuse an admin/user detail DTO here.
	const projection = async (
		actorId: string,
		targetId: string,
		orgId: string,
	) => {
		if (actorId === targetId) return null;
		const [target] = await db
			.select({
				orgName: organization.name,
				frozen: organization.frozen,
				role: member.role,
				emailVerified: user.emailVerified,
				platformRole: user.role,
				banned: user.banned,
			})
			.from(member)
			.innerJoin(user, eq(member.userId, user.id))
			.innerJoin(organization, eq(member.organizationId, organization.id))
			.where(and(eq(member.userId, targetId), eq(member.organizationId, orgId)))
			.limit(1);
		if (!target || target.banned || hasAdminRole(target.platformRole))
			return null;
		const { orgName, frozen, role, emailVerified } = target;
		const [plan, memberCount] = await Promise.all([
			plans.getPlanForOrg(orgId),
			countMembers(orgId),
		]);
		return {
			userId: targetId,
			orgId,
			orgName,
			frozen,
			role,
			emailVerified,
			plan,
			memberCount,
			memberLimit: PLANS[plan].members,
		};
	};
	const record = (
		row: View,
		action:
			| "ops.view.start"
			| "ops.view.read"
			| "ops.view.end"
			| "ops.view.denied",
		state?: string,
	) =>
		audit.prepare({
			orgId: null,
			actorId: row.actorId,
			actorType: "user",
			action,
			targetType: "user",
			targetId: row.targetId,
			result: action === "ops.view.denied" ? "denied" : "success",
			after: { orgId: row.orgId, reason: row.reason, state, viewId: row.id },
		});
	const end = async (row: View, state: string) => {
		await runBatch(db, (tx) => [
			tx.delete(supportViews).where(eq(supportViews.id, row.id)),
			tx.insert(auditEvents).values(record(row, "ops.view.end", state)),
		]);
	};
	const get = async (auth: SessionData) => {
		if (!enabled) return { enabled: false, view: null, fresh: false };
		const row = await current(auth.session.id);
		const { actorId, fresh } = await actor(auth).catch(async (error) => {
			if (
				row &&
				error instanceof ApiError &&
				error.code === ApiErrorCode.FORBIDDEN
			)
				await end(row, "revoked");
			throw error;
		});
		if (!row) return { enabled, fresh, view: null };
		const expired = row.expiresAt.getTime() <= Date.now();
		const target =
			expired || actorId !== row.actorId
				? null
				: await projection(actorId, row.targetId, row.orgId);
		if (!target) {
			await end(row, expired ? "expired" : "revoked");
			return { enabled, fresh, view: null };
		}
		await db.insert(auditEvents).values(record(row, "ops.view.read"));
		return {
			enabled,
			fresh,
			view: {
				...target,
				expiresAt: row.expiresAt.toISOString(),
				reason: row.reason,
			},
		};
	};
	const start = async (
		auth: SessionData,
		input: z.infer<typeof startSchema>,
	) => {
		if (!enabled) throw forbidden();
		const { actorId, fresh } = await actor(auth);
		if (!fresh) throw forbidden();
		const existing = await current(auth.session.id);
		if (existing) {
			if (existing.expiresAt.getTime() > Date.now()) throw conflict();
			await end(existing, "expired");
		}
		const target = await projection(actorId, input.userId, input.orgId);
		if (!target) throw forbidden();
		const row: View = {
			id: crypto.randomUUID(),
			actorId,
			sessionId: auth.session.id,
			targetId: input.userId,
			orgId: input.orgId,
			reason: input.reason,
			createdAt: new Date(),
			expiresAt: new Date(Date.now() + TTL),
		};
		try {
			await runBatch(db, (tx) => [
				tx.insert(supportViews).values(row),
				tx.insert(auditEvents).values(record(row, "ops.view.start")),
			]);
		} catch (error) {
			if (isUniqueConstraintViolation(error)) throw conflict();
			throw error;
		}
		return get(auth);
	};
	const exit = async (auth: SessionData) => {
		const row = await current(auth.session.id);
		if (row && row.actorId === auth.user.id) await end(row, "exit");
		return { enabled, view: null };
	};
	// Coalesce parallel requests from stale tabs without storing any user details.
	const deniedUntil = new Map<string, number>();
	const blocked = async (auth: SessionData) => {
		const row = await current(auth.session.id);
		if (!row) return false;
		if (row.expiresAt.getTime() <= Date.now()) {
			await end(row, "expired");
			return false;
		}
		if ((deniedUntil.get(row.id) ?? 0) <= Date.now()) {
			if (deniedUntil.size >= 256) deniedUntil.clear();
			deniedUntil.set(row.id, Date.now() + 60_000);
			await db.insert(auditEvents).values(record(row, "ops.view.denied"));
		}
		return true;
	};
	const cleanup = async (now: Date) => {
		const rows = await db
			.select()
			.from(supportViews)
			.where(lte(supportViews.expiresAt, now))
			.limit(100);
		for (const row of rows) await end(row, "expired");
		return { supportViews: rows.length };
	};
	return { enabled, get, start, exit, blocked, cleanup };
};
export type SupportViewService = ReturnType<typeof createSupportViewService>;
