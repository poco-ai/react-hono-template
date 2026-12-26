import { ApiError, ApiErrorCode } from "@workspace/shared";
import type { AdminUserDao } from "../dao/admin-user.dao";
import type {
	AdminUserRole,
	ListAdminUsersQueryDto,
} from "../dto/admin-user.dto";
import { hasAdminRole } from "../lib/access";
import type { AuditService } from "./audit.service";

export const createAdminUserService = (
	dao: AdminUserDao,
	audit?: Pick<AuditService, "record">,
) => ({
	listUsers: (query: ListAdminUsersQueryDto) => dao.list(query),

	updateRole: async (
		actorId: string,
		targetId: string,
		role: AdminUserRole,
	) => {
		if (targetId === actorId) {
			throw new ApiError(
				ApiErrorCode.FORBIDDEN,
				"You cannot change your own role",
			);
		}
		const target = await dao.findById(targetId);
		if (!target) {
			throw new ApiError(ApiErrorCode.NOT_FOUND, `User ${targetId} not found`);
		}
		const updated = await dao.updateRole(targetId, role);
		await audit?.record({
			orgId: null,
			actorType: "user",
			actorId,
			action: "admin.user.role_changed",
			targetType: "user",
			targetId,
			before: { role: target.role },
			after: { role },
		});
		return updated;
	},

	banUser: async (actorId: string, targetId: string, banReason?: string) => {
		const target = await dao.findById(targetId);
		if (!target) {
			throw new ApiError(ApiErrorCode.NOT_FOUND, `User ${targetId} not found`);
		}
		if (target.id === actorId) {
			throw new ApiError(ApiErrorCode.FORBIDDEN, "You cannot ban yourself");
		}
		if (hasAdminRole(target.role)) {
			throw new ApiError(ApiErrorCode.FORBIDDEN, "You cannot ban an admin");
		}
		const updated = await dao.ban(targetId, {
			banReason: banReason ?? null,
			banExpires: null,
		});
		await audit?.record({
			orgId: null,
			actorType: "user",
			actorId,
			action: "admin.user.banned",
			targetType: "user",
			targetId,
			before: { banned: target.banned, banReason: target.banReason },
			after: { banned: true, banReason: banReason ?? null },
		});
		return updated;
	},

	unbanUser: async (targetId: string, actorId?: string) => {
		const target = await dao.findById(targetId);
		if (!target) {
			throw new ApiError(ApiErrorCode.NOT_FOUND, `User ${targetId} not found`);
		}
		const updated = await dao.unban(targetId);
		await audit?.record({
			orgId: null,
			actorType: "user",
			actorId: actorId ?? null,
			action: "admin.user.unbanned",
			targetType: "user",
			targetId,
			before: { banned: target.banned, banReason: target.banReason },
			after: { banned: false },
		});
		return updated;
	},
});

export type AdminUserService = ReturnType<typeof createAdminUserService>;
