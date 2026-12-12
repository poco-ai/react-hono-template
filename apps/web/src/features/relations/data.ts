import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { CreateIssueRelationInput } from "@workspace/shared";
import { invalidateIssueQueries } from "@/features/issues/data";
import { issueRelationsKey } from "@/features/keys";
import { client, unwrap } from "@/lib/api";
import { useInvalidatingMutation } from "@/lib/feature-mutation";

export function issueRelationsQuery(
	orgId: string,
	projectId: string,
	number: number,
) {
	return queryOptions({
		queryKey: issueRelationsKey(orgId, projectId, number),
		queryFn: () =>
			unwrap(
				client.api.orgs[":orgId"].projects[":projectId"].issues[
					":number"
				].relations.$get({
					param: { orgId, projectId, number: String(number) },
				}),
			),
	});
}

export const createIssueRelation = (
	orgId: string,
	projectId: string,
	number: number,
	input: CreateIssueRelationInput,
) =>
	unwrap(
		client.api.orgs[":orgId"].projects[":projectId"].issues[
			":number"
		].relations.$post({
			param: { orgId, projectId, number: String(number) },
			json: input,
		}),
	);

export const deleteIssueRelation = (
	orgId: string,
	projectId: string,
	number: number,
	relationId: string,
) =>
	unwrap(
		client.api.orgs[":orgId"].projects[":projectId"].issues[
			":number"
		].relations[":relationId"].$delete({
			param: { orgId, projectId, number: String(number), relationId },
		}),
	);

export function useCreateIssueRelation(
	orgId: string,
	projectId: string,
	issueNumber: number,
) {
	return useInvalidatingMutation({
		mutationFn: (input: CreateIssueRelationInput) =>
			createIssueRelation(orgId, projectId, issueNumber, input),
		invalidate: (client) =>
			invalidateRelationQueries(client, orgId, projectId, issueNumber),
	});
}

export function useDeleteIssueRelation(
	orgId: string,
	projectId: string,
	issueNumber: number,
) {
	return useInvalidatingMutation({
		mutationFn: (relationId: string) =>
			deleteIssueRelation(orgId, projectId, issueNumber, relationId),
		invalidate: (client) =>
			invalidateRelationQueries(client, orgId, projectId, issueNumber),
	});
}

/** The project root already covers relations, issue details and activities. */
export const invalidateRelationQueries = (
	queryClient: QueryClient,
	orgId: string,
	_projectId: string,
	_issueNumber: number,
) => invalidateIssueQueries(queryClient, orgId);
