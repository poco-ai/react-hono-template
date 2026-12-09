/** Issue key as displayed in activity history, e.g. `WEB-12`. */
export const issueKey = (projectKey: string, number: number) =>
	`${projectKey}-${number}`;
