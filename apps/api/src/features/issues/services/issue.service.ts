import {
	ApiError,
	ApiErrorCode,
	type CreateIssueInput,
	type IssueListQuery,
	isTerminalStatusCategory,
	normalizeIssueSorts,
	type UpdateIssueInput,
} from "@workspace/shared";
import {
	type ActivityInsert,
	createActivityRow,
} from "../../../core/dao/activity.dao";
import type { MemberDao } from "../../../core/dao/member.dao";
import type { BackgroundFn } from "../../../core/lib/background";
import type { CycleGuard } from "../../../core/lib/ports/cycle-guard";
import {
	bestEffortNotification,
	type IssueNotifications,
} from "../../../core/lib/ports/notifications";
import type { WebhookDispatcher } from "../../../core/lib/ports/webhook-dispatcher";
import type { LabelDao } from "../../labels/dao/label.dao";
import type { ProjectDao } from "../../projects/dao/project.dao";
import { assertProjectWritable } from "../../projects/services/project-access";
import type { StatusDto } from "../../statuses/dto/status.dto";
import type { StatusService } from "../../statuses/services/status.service";
import type { IssueDao } from "../dao/issue.dao";
import type {
	IssueDetailDto,
	IssueDto,
	IssueLinkSummaryDto,
	IssueNavigationDto,
	IssueOverviewDto,
	ListIssuesDto,
	TriageListDto,
} from "../dto/issue.dto";

import { issueKey } from "../issue-key";
import { createIssueCsvService } from "./issue-csv.service";

export { issueKey };

const toDueDate = (
	value: string | null | undefined,
): Date | null | undefined =>
	value === undefined ? undefined : value === null ? null : new Date(value);

const toLinkSummary = (issue: IssueDto): IssueLinkSummaryDto => ({
	id: issue.id,
	orgId: issue.orgId,
	projectId: issue.projectId,
	number: issue.number,
	title: issue.title,
	statusId: issue.statusId,
	status: issue.status,
	priority: issue.priority,
	parentId: issue.parentId,
});

export type IssueFieldDiff = {
	field: string;
	oldValue: string | null;
	newValue: string | null;
};

export const computeIssueDiff = (
	current: IssueDetailDto,
	input: UpdateIssueInput,
	resolvedStatus?: StatusDto,
): IssueFieldDiff[] => {
	const diffs: IssueFieldDiff[] = [];
	if (input.title !== undefined && input.title !== current.title) {
		diffs.push({
			field: "title",
			oldValue: current.title,
			newValue: input.title,
		});
	}
	if (
		"description" in input &&
		input.description !== undefined &&
		input.description !== (current.description ?? null)
	) {
		diffs.push({ field: "description", oldValue: null, newValue: null });
	}
	// Activities store status *names* so history does not drift when a status
	// is renamed later.
	if (resolvedStatus && resolvedStatus.id !== current.statusId) {
		diffs.push({
			field: "status",
			oldValue: current.status.name,
			newValue: resolvedStatus.name,
		});
	}
	if (
		"priority" in input &&
		input.priority !== undefined &&
		input.priority !== current.priority
	) {
		diffs.push({
			field: "priority",
			oldValue: String(current.priority),
			newValue: String(input.priority ?? 0),
		});
	}
	if (
		"assigneeId" in input &&
		input.assigneeId !== undefined &&
		(input.assigneeId ?? null) !== current.assigneeId
	) {
		diffs.push({
			field: "assigneeId",
			oldValue: current.assigneeId ?? "",
			newValue: input.assigneeId ?? "",
		});
	}
	if ("dueDate" in input && input.dueDate !== undefined) {
		const oldDue = current.dueDate ? Date.parse(current.dueDate) : null;
		const newDue = input.dueDate ? Date.parse(input.dueDate) : null;
		if (oldDue !== newDue) {
			diffs.push({
				field: "dueDate",
				oldValue: current.dueDate ?? "",
				newValue: input.dueDate ?? "",
			});
		}
	}
	if (
		"estimate" in input &&
		input.estimate !== undefined &&
		input.estimate !== current.estimate
	) {
		diffs.push({
			field: "estimate",
			oldValue: current.estimate != null ? String(current.estimate) : "",
			newValue: input.estimate != null ? String(input.estimate) : "",
		});
	}
	if (input.labelIds) {
		const oldValue = [...current.labelIds].sort().join(",");
		const newValue = [...input.labelIds].sort().join(",");
		if (oldValue !== newValue) {
			diffs.push({ field: "labels", oldValue, newValue });
		}
	}
	return diffs;
};

const buildActivity = (
	orgId: string,
	projectId: string,
	issueId: string,
	actorId: string,
	action: string,
	diff?: IssueFieldDiff,
): ActivityInsert =>
	createActivityRow({
		orgId,
		projectId,
		issueId,
		actorId,
		action,
		field: diff?.field,
		oldValue: diff?.oldValue,
		newValue: diff?.newValue,
	});

/**
 * Validates the two-level parent rule: the parent must exist in the same
 * organization/project, must not itself have a parent, and the issue being
 * reparented must not already have children (which would create a third level).
 */
export const assertValidParent = async ({
	issueDao,
	orgId,
	projectId,
	parentId,
	currentId,
}: {
	issueDao: Pick<IssueDao, "findById" | "hasChildren">;
	orgId: string;
	projectId: string;
	parentId: string;
	currentId?: string;
}): Promise<IssueDto> => {
	const parent = await issueDao.findById(orgId, parentId);
	if (!parent) {
		throw new ApiError(
			ApiErrorCode.ISSUE_PARENT_INVALID,
			"Parent issue does not exist in this organization",
		);
	}
	if (parent.projectId !== projectId) {
		throw new ApiError(
			ApiErrorCode.ISSUE_PARENT_INVALID,
			"Parent issue must belong to the same project",
		);
	}
	if (currentId && parent.id === currentId) {
		throw new ApiError(
			ApiErrorCode.ISSUE_PARENT_INVALID,
			"An issue cannot be its own parent",
		);
	}
	if (parent.parentId) {
		throw new ApiError(
			ApiErrorCode.ISSUE_PARENT_DEPTH,
			"Sub-issues cannot be nested more than two levels deep",
		);
	}
	if (currentId && (await issueDao.hasChildren(orgId, currentId))) {
		throw new ApiError(
			ApiErrorCode.ISSUE_PARENT_DEPTH,
			"An issue with sub-issues cannot become a sub-issue",
		);
	}
	return parent;
};

export const createIssueService = ({
	issueDao,
	labelDao,
	projectDao,
	memberDao,
	cycleGuard,
	statusService,
	webhooks,
	notifications,
}: {
	issueDao: IssueDao;
	labelDao: LabelDao;
	projectDao: ProjectDao;
	memberDao: MemberDao;
	/**
	 * Cycle assignment guard (planning add-on). Absent guard skips cycle
	 * validation and treats cycle lookups as empty.
	 */
	cycleGuard?: CycleGuard;
	statusService: Pick<
		StatusService,
		"resolveStatus" | "resolveStatusIds" | "listStatuses"
	>;
	webhooks?: WebhookDispatcher;
	notifications?: IssueNotifications;
}) => {
	const service = {
		listIssues: async (
			orgId: string,
			projectId: string | null,
			query: IssueListQuery,
		): Promise<ListIssuesDto> => {
			const statusId = await statusService.resolveStatusIds(orgId, {
				statusIds: query.statusId,
				statusNames: query.status,
			});
			return issueDao.list(orgId, projectId, {
				page: query.page,
				pageSize: query.pageSize,
				statusId: statusId.length > 0 ? statusId : undefined,
				priority: query.priority,
				assigneeId: query.assigneeId,
				labelId: query.labelId,
				search: query.search,
				sort: Array.isArray(query.sort) ? "updated" : query.sort,
				sorts: normalizeIssueSorts(query.sort),
				filter: query.filter,
				projectId: query.projectId,
				cycleId: query.cycleId,
				includeArchived: query.includeArchived,
			});
		},

		getIssue: async (
			orgId: string,
			projectId: string,
			number: number,
		): Promise<IssueOverviewDto & IssueNavigationDto> => {
			const issue = await issueDao.findByProjectAndNumber(
				orgId,
				projectId,
				number,
			);
			if (!issue) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue #${number} not found`,
				);
			}
			const labelIds = await issueDao.findLabelIds(issue.id);
			const [prevNumber, nextNumber, parent, children] = await Promise.all([
				issueDao.findPrevNumber(orgId, projectId, number),
				issueDao.findNextNumber(orgId, projectId, number),
				issue.parentId ? issueDao.findById(orgId, issue.parentId) : null,
				issueDao.findChildren(orgId, issue.id),
			]);
			const subIssues = children.map(toLinkSummary);
			// Progress counts every terminal category (completed *and* canceled),
			// matching how the rest of the app treats "done" work.
			const done = children.filter((child) =>
				isTerminalStatusCategory(child.status.category),
			).length;
			return {
				...issue,
				labelIds,
				prevNumber,
				nextNumber,
				parent: parent ? toLinkSummary(parent) : null,
				subIssues,
				subIssueProgress: { done, total: subIssues.length },
			};
		},

		/** Triage queue: backlog-category issues without an assignee. */
		listTriage: async (
			orgId: string,
			query: { projectId?: string } = {},
		): Promise<TriageListDto> => {
			if (query.projectId) {
				const project = await projectDao.findById(orgId, query.projectId);
				if (!project) {
					throw new ApiError(
						ApiErrorCode.PROJECT_NOT_FOUND,
						`Project ${query.projectId} not found`,
					);
				}
			}
			return { items: await issueDao.listTriage(orgId, query.projectId) };
		},

		/**
		 * Archives an issue: it disappears from lists, search, statistics and
		 * progress bars while the detail page stays reachable. Idempotent.
		 */
		archiveIssue: async (
			orgId: string,
			projectId: string,
			number: number,
			userId: string | null,
			background?: BackgroundFn,
		): Promise<IssueDetailDto> => {
			const issue = await issueDao.findByProjectAndNumber(
				orgId,
				projectId,
				number,
			);
			if (!issue) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue #${number} not found`,
				);
			}
			if (issue.archivedAt) {
				return { ...issue, labelIds: await issueDao.findLabelIds(issue.id) };
			}
			const project = await projectDao.findById(orgId, issue.projectId);
			assertProjectWritable(project);
			const updated = await issueDao.setArchived(
				orgId,
				issue.id,
				new Date(),
				userId
					? buildActivity(
							orgId,
							issue.projectId,
							issue.id,
							userId,
							"issue.updated",
							{
								field: "archived",
								oldValue: null,
								newValue: "archived",
							},
						)
					: undefined,
			);
			if (!updated) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue #${number} not found`,
				);
			}
			const result = {
				...updated,
				labelIds: await issueDao.findLabelIds(issue.id),
			};
			await webhooks?.dispatch(orgId, "issue.updated", result, background);
			return result;
		},

		/** Restores an archived issue to every list/search/progress surface. */
		restoreIssue: async (
			orgId: string,
			projectId: string,
			number: number,
			userId: string | null,
			background?: BackgroundFn,
		): Promise<IssueDetailDto> => {
			const issue = await issueDao.findByProjectAndNumber(
				orgId,
				projectId,
				number,
			);
			if (!issue) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue #${number} not found`,
				);
			}
			if (!issue.archivedAt) {
				return { ...issue, labelIds: await issueDao.findLabelIds(issue.id) };
			}
			const project = await projectDao.findById(orgId, issue.projectId);
			assertProjectWritable(project);
			const updated = await issueDao.setArchived(
				orgId,
				issue.id,
				null,
				userId
					? buildActivity(
							orgId,
							issue.projectId,
							issue.id,
							userId,
							"issue.updated",
							{
								field: "archived",
								oldValue: "archived",
								newValue: null,
							},
						)
					: undefined,
			);
			if (!updated) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue #${number} not found`,
				);
			}
			const result = {
				...updated,
				labelIds: await issueDao.findLabelIds(issue.id),
			};
			await webhooks?.dispatch(orgId, "issue.updated", result, background);
			return result;
		},

		getIssueById: async (
			orgId: string,
			issueId: string,
		): Promise<IssueDetailDto> => {
			const issue = await issueDao.findById(orgId, issueId);
			if (!issue) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue ${issueId} not found`,
				);
			}
			const labelIds = await issueDao.findLabelIds(issue.id);
			return { ...issue, labelIds };
		},

		createIssue: async (
			orgId: string,
			projectId: string,
			userId: string | null,
			input: CreateIssueInput,
			background?: BackgroundFn,
		): Promise<IssueDetailDto> => {
			const project = await projectDao.findById(orgId, projectId);
			if (!project) {
				throw new ApiError(
					ApiErrorCode.PROJECT_NOT_FOUND,
					`Project ${projectId} not found`,
				);
			}
			assertProjectWritable(project);
			const labelIds = input.labelIds ?? [];
			if (labelIds.length > 0) {
				const found = await labelDao.findByIds(orgId, labelIds);
				if (found.length !== labelIds.length) {
					throw new ApiError(
						ApiErrorCode.LABEL_NOT_FOUND,
						"One or more labels do not exist in this organization",
					);
				}
			}
			if (input.assigneeId) {
				const member = await memberDao.findByOrgAndUser(
					orgId,
					input.assigneeId,
				);
				if (!member) {
					throw new ApiError(
						ApiErrorCode.VALIDATION,
						"Assignee must be a member of this organization",
					);
				}
			}
			const parent = input.parentId
				? await assertValidParent({
						issueDao,
						orgId,
						projectId,
						parentId: input.parentId,
					})
				: null;
			if (input.cycleId) {
				await cycleGuard?.assertCycleAssignable(
					orgId,
					projectId,
					input.cycleId,
				);
			}
			const id = crypto.randomUUID();
			const status = await statusService.resolveStatus(orgId, {
				statusId: input.statusId,
				statusName: input.status,
			});
			const activities: ActivityInsert[] = [];
			if (userId) {
				activities.push(
					buildActivity(orgId, projectId, id, userId, "issue.created"),
				);
				if (parent) {
					activities.push(
						buildActivity(orgId, projectId, id, userId, "issue.updated", {
							field: "parent",
							oldValue: null,
							newValue: issueKey(project.key, parent.number),
						}),
					);
				}
			}
			const issue = await issueDao.createWithNumber(
				{
					id,
					orgId,
					projectId,
					title: input.title,
					description: input.description ?? null,
					statusId: status.id,
					priority: input.priority ?? 0,
					assigneeId: input.assigneeId ?? null,
					createdById: userId,
					dueDate: input.dueDate ? new Date(input.dueDate) : null,
					estimate: input.estimate ?? null,
					parentId: parent?.id ?? null,
					cycleId: input.cycleId ?? null,
				},
				labelIds,
				activities,
			);
			const result = { ...issue, labelIds };
			await bestEffortNotification("issue.created", () =>
				notifications?.onIssueCreated(result, userId ?? ""),
			);
			await webhooks?.dispatch(orgId, "issue.created", result, background);
			return result;
		},

		...createIssueCsvService({
			issueDao,
			projectDao,
			statusService,
			labelDao,
			memberDao,
			cycleGuard,
		}),

		updateIssue: async (
			orgId: string,
			projectId: string,
			number: number,
			userId: string | null,
			input: UpdateIssueInput,
			background?: BackgroundFn,
		): Promise<IssueDetailDto> => {
			const issue = await issueDao.findByProjectAndNumber(
				orgId,
				projectId,
				number,
			);
			if (!issue) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue #${number} not found`,
				);
			}
			const project = await projectDao.findById(orgId, issue.projectId);
			assertProjectWritable(project);
			if (input.labelIds) {
				const found = await labelDao.findByIds(orgId, input.labelIds);
				if (found.length !== input.labelIds.length) {
					throw new ApiError(
						ApiErrorCode.LABEL_NOT_FOUND,
						"One or more labels do not exist in this organization",
					);
				}
			}
			if (input.assigneeId) {
				const member = await memberDao.findByOrgAndUser(
					orgId,
					input.assigneeId,
				);
				if (!member) {
					throw new ApiError(
						ApiErrorCode.VALIDATION,
						"Assignee must be a member of this organization",
					);
				}
			}
			const currentLabelIds = await issueDao.findLabelIds(issue.id);
			const current: IssueDetailDto = { ...issue, labelIds: currentLabelIds };
			if (input.cycleId) {
				await cycleGuard?.assertCycleAssignable(
					orgId,
					issue.projectId,
					input.cycleId,
				);
			}
			const resolvedStatus =
				input.statusId !== undefined || input.status !== undefined
					? await statusService.resolveStatus(orgId, {
							statusId: input.statusId,
							statusName: input.status,
						})
					: undefined;
			const diffs = computeIssueDiff(current, input, resolvedStatus);
			const parentChanged =
				"parentId" in input &&
				input.parentId !== undefined &&
				input.parentId !== (issue.parentId ?? null);
			if (parentChanged) {
				const oldParent = issue.parentId
					? await issueDao.findById(orgId, issue.parentId)
					: null;
				const oldValue = oldParent
					? issueKey(project?.key ?? "", oldParent.number)
					: null;
				if (input.parentId) {
					const parent = await assertValidParent({
						issueDao,
						orgId,
						projectId: issue.projectId,
						parentId: input.parentId,
						currentId: issue.id,
					});
					diffs.push({
						field: "parent",
						oldValue,
						newValue: issueKey(project?.key ?? "", parent.number),
					});
				} else {
					diffs.push({ field: "parent", oldValue, newValue: null });
				}
			}
			const statusChanged = diffs.some((diff) => diff.field === "status");
			const cycleChanged =
				"cycleId" in input &&
				input.cycleId !== undefined &&
				(input.cycleId ?? null) !== (issue.cycleId ?? null);
			if (cycleChanged) {
				// Activities store cycle *names* so history survives cycle deletion.
				const oldCycle = issue.cycleId
					? ((await cycleGuard?.findById(orgId, issue.cycleId)) ?? null)
					: null;
				const newCycle = input.cycleId
					? ((await cycleGuard?.findById(orgId, input.cycleId)) ?? null)
					: null;
				diffs.push({
					field: "cycle",
					oldValue: oldCycle?.name ?? null,
					newValue: newCycle?.name ?? null,
				});
			}
			const activityRows = userId
				? diffs.map((diff) =>
						buildActivity(
							orgId,
							issue.projectId,
							issue.id,
							userId,
							"issue.updated",
							diff,
						),
					)
				: [];
			const updated = await issueDao.update(
				orgId,
				issue.id,
				{
					title: input.title,
					description: "description" in input ? input.description : undefined,
					statusId: resolvedStatus?.id,
					priority: "priority" in input ? (input.priority ?? 0) : undefined,
					assigneeId: "assigneeId" in input ? input.assigneeId : undefined,
					dueDate: "dueDate" in input ? toDueDate(input.dueDate) : undefined,
					estimate: "estimate" in input ? input.estimate : undefined,
					parentId: "parentId" in input ? input.parentId : undefined,
					cycleId: "cycleId" in input ? input.cycleId : undefined,
				},
				input.labelIds,
				activityRows,
			);
			if (!updated) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue #${number} not found`,
				);
			}
			const labelIds = await issueDao.findLabelIds(issue.id);
			const result = { ...updated, labelIds };
			if (diffs.length > 0) {
				await webhooks?.dispatch(orgId, "issue.updated", result, background);
			}
			if (statusChanged) {
				await webhooks?.dispatch(
					orgId,
					"issue.status_changed",
					{
						issue: result,
						previousStatus: issue.status.name,
						previousStatusId: issue.statusId,
						// Top-level aliases keep older consumers working while the
						// status object carries the full workflow status.
						statusId: updated.statusId,
						statusName: updated.status.name,
						status: updated.status,
					},
					background,
				);
			}
			if (userId) {
				const assigneeChanged = diffs.some(
					(diff) => diff.field === "assigneeId",
				);
				await bestEffortNotification("issue.updated", () =>
					notifications?.onIssueUpdated({
						issue: result,
						actorId: userId,
						statusChanged,
						assignedUserId:
							assigneeChanged && updated.assigneeId ? updated.assigneeId : null,
					}),
				);
			}
			return result;
		},

		deleteIssue: async (
			orgId: string,
			projectId: string,
			number: number,
			userId: string | null,
			background?: BackgroundFn,
		) => {
			const issue = await issueDao.findByProjectAndNumber(
				orgId,
				projectId,
				number,
			);
			if (!issue) {
				throw new ApiError(
					ApiErrorCode.ISSUE_NOT_FOUND,
					`Issue #${number} not found`,
				);
			}
			const project = await projectDao.findById(orgId, issue.projectId);
			assertProjectWritable(project);
			await issueDao.softDelete(
				orgId,
				issue.id,
				userId
					? buildActivity(
							orgId,
							issue.projectId,
							issue.id,
							userId,
							"issue.deleted",
						)
					: undefined,
			);
			await webhooks?.dispatch(orgId, "issue.deleted", issue, background);
		},

		/**
		 * By-id variants for surfaces that address issues by id (public v1 API,
		 * capabilities): resolve the (projectId, number) pair once, then reuse the
		 * numbered methods so both paths share every rule and side effect.
		 */
		updateIssueById: async (
			orgId: string,
			issueId: string,
			userId: string | null,
			input: UpdateIssueInput,
			background?: BackgroundFn,
		): Promise<IssueDetailDto> => {
			const issue = await service.getIssueById(orgId, issueId);
			return service.updateIssue(
				orgId,
				issue.projectId,
				issue.number,
				userId,
				input,
				background,
			);
		},

		deleteIssueById: async (
			orgId: string,
			issueId: string,
			userId: string | null,
			background?: BackgroundFn,
		) => {
			const issue = await service.getIssueById(orgId, issueId);
			await service.deleteIssue(
				orgId,
				issue.projectId,
				issue.number,
				userId,
				background,
			);
		},
	};
	return service;
};

export type IssueService = ReturnType<typeof createIssueService>;
