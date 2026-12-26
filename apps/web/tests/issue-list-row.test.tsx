import assert from "node:assert/strict";
import { test } from "node:test";
import type { IssueDetailDto } from "@api/features/issues/dto/issue.dto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	RouterContextProvider,
} from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { IssueListRow } from "../src/features/issues/components/issue-list-row";
import { createAppRouter } from "../src/router";

test("closed issue menus render the current status without reading menu options", () => {
	const client = new QueryClient();
	const router = createAppRouter(client);
	router.update({
		context: { queryClient: client },
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	const options: never[] = [];
	Object.defineProperty(options, 0, {
		get() {
			assert.fail("closed menu read an option");
		},
	});
	const issue = {
		id: "i",
		number: 7,
		title: "Prepare report",
		status: { name: "Review", category: "started", color: "#334455" },
		priority: 1,
		assigneeId: null,
	} as IssueDetailDto;
	const html = renderToStaticMarkup(
		<QueryClientProvider client={client}>
			<RouterContextProvider router={router}>
				<table>
					<tbody>
						<IssueListRow
							orgId="org"
							projectId="project"
							projectKey="DEMO"
							issue={issue}
							columns={["status", "priority", "assignee"]}
							density="comfortable"
							filters={{ page: 1, search: "" }}
							selected={false}
							frozen={false}
							statuses={options}
							members={options}
							memberById={new Map()}
							labelById={new Map()}
							onToggle={() => {}}
							onRequestArchive={() => {}}
							onRequestDelete={() => {}}
						/>
					</tbody>
				</table>
			</RouterContextProvider>
		</QueryClientProvider>,
	);
	assert.match(html, /Review/);
	assert.match(html, /DEMO-7/);
	assert.match(html, /Prepare report/);
});
