import type { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ApiErrorCode } from "@workspace/shared";
import { createActivityDao } from "../src/core/dao/activity.dao";
import type { Auth } from "../src/core/lib/auth";
import type { Dependencies } from "../src/dependencies";
import { createActivityService } from "../src/features/activities/services/activity.service";
import { createIssueDao } from "../src/features/issues/dao/issue.dao";
import { createRoutes } from "../src/routes";
import {
	seedIssue,
	seedProject,
	seedStatus,
	seedUser,
} from "./helpers/fixtures";
import { fullFreezeWriteExempt } from "./helpers/route-contributions";
import { createTestDb } from "./helpers/test-db";

const ORG = "org-1";
const OTHER_ORG = "org-2";
const PROJECT = "p-1";
const OTHER_PROJECT = "p-2";
const USER = "user-1";

const insertActivity = (
	sqlite: Database,
	row: {
		id: string;
		orgId: string;
		projectId: string;
		issueId: string;
		actorId: string;
		action: string;
		createdAt: number;
	},
) =>
	sqlite.run(
		`INSERT INTO activities (id, org_id, project_id, issue_id, actor_id, action, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		row.id,
		row.orgId,
		row.projectId,
		row.issueId,
		row.actorId,
		row.action,
		row.createdAt,
	);

const setup = () => {
	const { sqlite, db } = createTestDb();
	seedUser(sqlite, { id: USER });
	seedProject(sqlite, { id: PROJECT, orgId: ORG, name: "Web", key: "WEB" });
	seedProject(sqlite, {
		id: OTHER_PROJECT,
		orgId: ORG,
		name: "API",
		key: "API",
	});
	seedProject(sqlite, {
		id: "p-other",
		orgId: OTHER_ORG,
		name: "Other",
		key: "OTH",
	});
	seedStatus(sqlite, {
		id: "s-backlog",
		orgId: ORG,
		name: "Backlog",
		category: "backlog",
	});
	seedStatus(sqlite, {
		id: "s-other",
		orgId: OTHER_ORG,
		name: "Backlog",
		category: "backlog",
	});
	seedIssue(sqlite, {
		id: "i-1",
		orgId: ORG,
		projectId: PROJECT,
		number: 1,
		title: "First issue",
		statusId: "s-backlog",
	});
	seedIssue(sqlite, {
		id: "i-2",
		orgId: ORG,
		projectId: OTHER_PROJECT,
		number: 1,
		title: "Second issue",
		statusId: "s-backlog",
	});
	seedIssue(sqlite, {
		id: "i-other",
		orgId: OTHER_ORG,
		projectId: "p-other",
		number: 1,
		title: "Foreign issue",
		statusId: "s-other",
	});

	insertActivity(sqlite, {
		id: "a-1",
		orgId: ORG,
		projectId: PROJECT,
		issueId: "i-1",
		actorId: USER,
		action: "issue.created",
		createdAt: 1000,
	});
	insertActivity(sqlite, {
		id: "a-2",
		orgId: ORG,
		projectId: OTHER_PROJECT,
		issueId: "i-2",
		actorId: USER,
		action: "issue.updated",
		createdAt: 2000,
	});
	insertActivity(sqlite, {
		id: "a-other",
		orgId: OTHER_ORG,
		projectId: "p-other",
		issueId: "i-other",
		actorId: USER,
		action: "issue.created",
		createdAt: 3000,
	});

	const activityService = createActivityService({
		activityDao: createActivityDao(db),
		issueDao: createIssueDao(db),
	});
	return { activityService };
};

test("activityService.listByIssue scopes to org/project/number and throws 404 when missing", async () => {
	const { activityService } = setup();
	const items = await activityService.listByIssue(ORG, PROJECT, 1);
	assert.equal(items.length, 1);
	assert.equal(items[0]?.id, "a-1");

	await assert.rejects(
		activityService.listByIssue(ORG, PROJECT, 999),
		(error: unknown) =>
			error instanceof ApiError &&
			error.status === 404 &&
			error.code === ApiErrorCode.ISSUE_NOT_FOUND,
	);
	await assert.rejects(
		activityService.listByIssue(ORG, "p-other", 1),
		(error: unknown) =>
			error instanceof ApiError &&
			error.status === 404 &&
			error.code === ApiErrorCode.ISSUE_NOT_FOUND,
	);
});

test("activityService.listByOrg isolates orgs and filters by projectId", async () => {
	const { activityService } = setup();
	const all = await activityService.listByOrg(ORG, { limit: 10, offset: 0 });
	assert.deepEqual(
		all.map((entry) => entry.id),
		["a-2", "a-1"],
	);
	const filtered = await activityService.listByOrg(ORG, {
		projectId: PROJECT,
		limit: 10,
		offset: 0,
	});
	assert.deepEqual(
		filtered.map((entry) => entry.id),
		["a-1"],
	);
});

const appFor = (member = true) => {
	const { activityService } = setup();
	const auth = {
		api: {
			getSession: async () => ({ user: { id: USER, role: "user" } }),
		},
	} as unknown as Auth;
	const dependencies = {
		daos: {
			memberDao: {
				findByOrgAndUser: async () =>
					member ? { role: "member", frozen: false } : null,
			},
		},
		services: {
			activityService,
		},
	} as unknown as Dependencies;
	return createRoutes({
		auth,
		dependencies,
		freezeWriteExempt: fullFreezeWriteExempt,
	});
};

test("activity routes enforce org membership, validate params/query, and return envelopes", async () => {
	const nonMember = appFor(false);
	assert.equal(
		(await nonMember.request(`/api/orgs/${ORG}/activities`)).status,
		404,
	);

	const app = appFor(true);
	const orgRes = await app.request(
		`/api/orgs/${ORG}/activities?projectId=${PROJECT}&limit=10&offset=0`,
	);
	assert.equal(orgRes.status, 200);
	const orgBody = (await orgRes.json()) as {
		ok: boolean;
		data: Array<{ id: string }>;
	};
	assert.equal(orgBody.ok, true);
	assert.deepEqual(
		orgBody.data.map((entry) => entry.id),
		["a-1"],
	);

	const issueRes = await app.request(
		`/api/orgs/${ORG}/projects/${PROJECT}/issues/1/activities`,
	);
	assert.equal(issueRes.status, 200);
	const issueBody = (await issueRes.json()) as {
		ok: boolean;
		data: Array<{ id: string }>;
	};
	assert.deepEqual(
		issueBody.data.map((entry) => entry.id),
		["a-1"],
	);

	assert.equal(
		(
			await app.request(
				`/api/orgs/${ORG}/projects/${PROJECT}/issues/not-a-num/activities`,
			)
		).status,
		400,
	);
	assert.equal(
		(await app.request(`/api/orgs/${ORG}/activities?offset=999999`)).status,
		400,
	);
	assert.equal(
		(
			await app.request(
				`/api/orgs/${ORG}/projects/${PROJECT}/issues/404/activities`,
			)
		).status,
		404,
	);
});
