"use client";

import { useAdminPermission as useLibraryAdminPermission } from "@better-auth-ui/react/plugins/admin";
import type { BetterFetchError } from "better-auth/react";

// Keep this integration within the template's existing administrator workflows.
// Permission checks remain server-owned; newly shipped upstream actions are opt-in.
export const useAdminPermission: typeof useLibraryAdminPermission = (
	client,
	permissions,
	options,
) => {
	const supported = Object.entries(permissions).every(([resource, actions]) =>
		(actions as string[]).every((action) =>
			resource === "session"
				? ["list", "revoke"].includes(action)
				: ["list", "get", "set-role", "ban"].includes(action),
		),
	);
	const result = useLibraryAdminPermission(client, permissions, {
		...options,
		enabled: supported && options?.enabled !== false,
	});
	return supported
		? result
		: ({
				...result,
				isPending: false,
				data: { success: false },
			} as typeof result);
};

export const formatDate = (value: Date | string | undefined | null) =>
	value
		? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
				new Date(value),
			)
		: "–";

export const asAdminRoles = (roles: string[]) => roles as ("user" | "admin")[];

export const getAdminErrorMessage = (error: Error | null) => {
	const authError = error as BetterFetchError | null;
	return authError?.error?.message ?? authError?.message;
};
