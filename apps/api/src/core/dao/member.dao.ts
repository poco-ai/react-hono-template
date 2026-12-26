import { and, asc, count, eq, inArray, isNotNull, lt } from "drizzle-orm";
import {
	invitation,
	member,
	organization,
	session,
	user,
	verification,
} from "../../db/auth-schema";
import { subscriptions } from "../../db/schema";
import type { Database } from "../../db/types";

export type MemberWithOrg = {
	id: string;
	organizationId: string;
	userId: string;
	role: string;
	createdAt: Date;
	updatedAt: Date;
	frozen: boolean;
};

export type MemberOrgSummary = {
	id: string;
	name: string;
	slug: string;
	frozen: boolean;
	role: string;
};

export type MemberDirectoryEntry = {
	userId: string;
	name: string;
	email: string;
	image: string | null;
	role: string;
	createdAt: Date;
};

export const createMemberDao = (db: Database) => ({
	findByOrgAndUser: async (
		orgId: string,
		userId: string,
	): Promise<MemberWithOrg | undefined> => {
		const [row] = await db
			.select({ member, frozen: organization.frozen })
			.from(member)
			.innerJoin(organization, eq(member.organizationId, organization.id))
			.where(and(eq(member.organizationId, orgId), eq(member.userId, userId)))
			.limit(1);
		return row ? { ...row.member, frozen: row.frozen } : undefined;
	},

	isOrgFrozen: async (orgId: string): Promise<boolean> => {
		const [row] = await db
			.select({ frozen: organization.frozen })
			.from(organization)
			.where(eq(organization.id, orgId))
			.limit(1);
		return row?.frozen ?? false;
	},

	listMembershipsByUser: async (
		userId: string,
	): Promise<MemberOrgSummary[]> => {
		const rows = await db
			.select({
				id: organization.id,
				name: organization.name,
				slug: organization.slug,
				frozen: organization.frozen,
				role: member.role,
			})
			.from(member)
			.innerJoin(organization, eq(organization.id, member.organizationId))
			.where(eq(member.userId, userId))
			.orderBy(asc(organization.name), asc(organization.id));
		return rows;
	},

	listByOrg: async (orgId: string): Promise<MemberDirectoryEntry[]> => {
		const rows = await db
			.select({
				userId: member.userId,
				name: user.name,
				email: user.email,
				image: user.image,
				role: member.role,
				createdAt: member.createdAt,
			})
			.from(member)
			.innerJoin(user, eq(user.id, member.userId))
			.where(eq(member.organizationId, orgId))
			.orderBy(asc(user.name), asc(member.userId));
		return rows;
	},

	/** Restricts a candidate id list to actual organization members. */
	filterMemberIds: async (
		orgId: string,
		userIds: string[],
	): Promise<string[]> => {
		if (userIds.length === 0) {
			return [];
		}
		const found: string[] = [];
		// D1 caps bound parameters per statement (~100); 2 params per row, so
		// query in chunks of 50 to stay far below the limit.
		for (let start = 0; start < userIds.length; start += 50) {
			const rows = await db
				.select({ userId: member.userId })
				.from(member)
				.where(
					and(
						eq(member.organizationId, orgId),
						inArray(member.userId, userIds.slice(start, start + 50)),
					),
				);
			for (const row of rows) {
				found.push(row.userId);
			}
		}
		return found;
	},

	countByOrg: async (orgId: string): Promise<number> => {
		const [row] = await db
			.select({ value: count() })
			.from(member)
			.where(eq(member.organizationId, orgId));
		return row?.value ?? 0;
	},

	countPendingInvitationsByOrg: async (orgId: string): Promise<number> => {
		const [row] = await db
			.select({ value: count() })
			.from(invitation)
			.where(
				and(
					eq(invitation.organizationId, orgId),
					eq(invitation.status, "pending"),
				),
			);
		return row?.value ?? 0;
	},

	deleteExpiredPending: async (now: Date, limit = 500): Promise<number> => {
		const rows = await db
			.delete(invitation)
			.where(
				inArray(
					invitation.id,
					db
						.select({ id: invitation.id })
						.from(invitation)
						.where(
							and(
								eq(invitation.status, "pending"),
								isNotNull(invitation.expiresAt),
								lt(invitation.expiresAt, now),
							),
						)
						.limit(limit),
				),
			)
			.returning({ id: invitation.id });
		return rows.length;
	},

	/** Bounded retention sweep for expired sessions and verification tokens. */
	deleteExpiredAuthRecords: async (
		now: Date,
		limit = 500,
	): Promise<{ expiredSessions: number; expiredVerifications: number }> => {
		const expiredSessions = await db
			.delete(session)
			.where(
				inArray(
					session.id,
					db
						.select({ id: session.id })
						.from(session)
						.where(lt(session.expiresAt, now))
						.limit(limit),
				),
			)
			.returning({ id: session.id });
		const expiredVerifications = await db
			.delete(verification)
			.where(
				inArray(
					verification.id,
					db
						.select({ id: verification.id })
						.from(verification)
						.where(lt(verification.expiresAt, now))
						.limit(limit),
				),
			)
			.returning({ id: verification.id });
		return {
			expiredSessions: expiredSessions.length,
			expiredVerifications: expiredVerifications.length,
		};
	},

	findInvitationOrgId: async (invitationId: string): Promise<string | null> => {
		const [row] = await db
			.select({ organizationId: invitation.organizationId })
			.from(invitation)
			.where(eq(invitation.id, invitationId))
			.limit(1);
		return row?.organizationId ?? null;
	},

	countByUser: async (userId: string): Promise<number> => {
		const [row] = await db
			.select({ value: count() })
			.from(member)
			.where(eq(member.userId, userId));
		return row?.value ?? 0;
	},

	listOrgPlansByUser: async (userId: string): Promise<string[]> => {
		const rows = await db
			.select({ plan: subscriptions.plan })
			.from(member)
			.leftJoin(subscriptions, eq(member.organizationId, subscriptions.orgId))
			.where(eq(member.userId, userId));
		return rows.map((row) => row.plan ?? "free");
	},

	findOwnerEmail: async (orgId: string): Promise<string | null> => {
		const [row] = await db
			.select({ email: user.email })
			.from(member)
			.innerJoin(user, eq(member.userId, user.id))
			.where(and(eq(member.organizationId, orgId), eq(member.role, "owner")))
			.limit(1);
		return row?.email ?? null;
	},
});

export type MemberDao = ReturnType<typeof createMemberDao>;
