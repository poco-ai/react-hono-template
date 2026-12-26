import {
	ApiError,
	ApiErrorCode,
	type InternalQuotaOverviewDto,
	type PlanName,
} from "@workspace/shared";
import type { CoreDaos } from "../../core/compose";
import type { Database } from "../../db/types";
import { createConsoleReader, type TimelineInput } from "./dao";

type BillingSummary = InternalQuotaOverviewDto & {
	plan: PlanName;
	currentPeriodEnd: string | null;
	mockMode: boolean;
};

type Sources = {
	db: Database;
	daos: Pick<CoreDaos, "adminUserDao" | "organizationDao" | "memberDao">;
	remote?: boolean;
	billing?: (orgId: string) => Promise<BillingSummary>;
	usage?: (
		orgId: string,
		fromDay: string,
		toDay: string,
	) => Promise<{
		requests: number;
		inputTokens: number;
		outputTokens: number;
		toolCalls: number;
	}>;
};

const safeName = (name: string) =>
	name.includes("@") ? `${name.slice(0, 1)}•••` : name;

export function createOpsConsoleService({
	db,
	daos,
	remote,
	billing,
	usage,
}: Sources) {
	const reader = createConsoleReader(db);
	const subscription = async (orgId: string) => {
		if (!billing) return null;
		const [details, local] = await Promise.all([
			billing(orgId),
			remote ? null : reader.subscription(orgId),
		]);
		return {
			plan: details.plan,
			currentPeriodEnd: details.currentPeriodEnd,
			source: remote
				? ("remote" as const)
				: local?.stripe
					? ("stripe" as const)
					: details.mockMode
						? ("mock" as const)
						: ("local" as const),
			status: local?.status ?? null,
			updatedAt: local?.updatedAt ?? null,
			credits: details.credits.available,
			meters: details.meters,
		};
	};
	return {
		overview: async (days: 7 | 28, now = new Date()) => {
			const [trend, totals] = await Promise.all([
				reader.trend(days, now),
				daos.organizationDao.getStats(),
			]);
			return {
				...trend,
				totals: {
					...totals,
					proOrgs: billing && !remote ? totals.proOrgs : null,
				},
			};
		},
		user: async (id: string) => {
			const profile = await daos.adminUserDao.findById(id);
			if (!profile)
				throw new ApiError(ApiErrorCode.NOT_FOUND, "User not found");
			const [account, memberships] = await Promise.all([
				reader.account(id),
				daos.memberDao.listMembershipsByUser(id),
			]);
			return {
				id,
				name: safeName(profile.name),
				role: profile.role,
				emailVerified: profile.emailVerified,
				banned: Boolean(profile.banned),
				createdAt: profile.createdAt,
				memberships,
				...account,
			};
		},
		org: async (id: string, page: number, now = new Date()) => {
			const org = await daos.organizationDao.findById(id);
			if (!org)
				throw new ApiError(ApiErrorCode.NOT_FOUND, "Organization not found");
			const day = now.toISOString().slice(0, 10);
			const [members, plan, ai] = await Promise.all([
				reader.orgMembers(id, page),
				subscription(id).catch(() => "unavailable" as const),
				usage?.(id, `${day.slice(0, 7)}-01`, day).catch(
					() => "unavailable" as const,
				) ?? null,
			]);
			return {
				id,
				name: org.name,
				slug: org.slug,
				createdAt: org.createdAt,
				frozen: org.frozen,
				members: {
					...members,
					items: members.items.map((item) => ({
						...item,
						name: safeName(item.name),
						joined: item.joined.toISOString(),
					})),
				},
				plan,
				ai,
			};
		},
		timeline: async (input: TimelineInput, includeAudit: boolean) => {
			if (!input.userId && !input.orgId)
				throw new ApiError(ApiErrorCode.VALIDATION, "Missing target");
			if (
				input.userId &&
				input.orgId &&
				!(await daos.memberDao.findByOrgAndUser(input.orgId, input.userId))
			) {
				throw new ApiError(ApiErrorCode.NOT_FOUND, "Membership not found");
			}
			return reader.timeline(input, includeAudit);
		},
	};
}
export type OpsConsoleService = ReturnType<typeof createOpsConsoleService>;
export type ConsoleSources = Sources;
