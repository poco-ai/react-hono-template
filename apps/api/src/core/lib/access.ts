import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements } from "better-auth/plugins/admin/access";

export const statements = {
	...defaultStatements,
	org: ["list", "freeze", "stats", "quota"],
	config: ["write"],
	ops: [
		"overview",
		"growth",
		"support",
		"audit",
		"export",
		"alerts",
		"manage-alerts",
		"settings",
		"view-as",
	],
	oauthClient: ["list", "create", "update", "delete"],
};

export const ac = createAccessControl(statements);

export const userRole = ac.newRole({});

export const adminRole = ac.newRole({
	user: ["create", "list", "set-role", "ban", "delete", "get", "update"],
	session: ["list", "revoke", "delete"],
	org: ["list", "freeze", "stats", "quota"],
	config: ["write"],
	ops: statements.ops,
	oauthClient: ["list", "create", "update", "delete"],
});

export const roles = { admin: adminRole, user: userRole } as const;

export type RoleName = keyof typeof roles;

export type Permission = {
	[K in keyof typeof statements]?: (typeof statements)[K][number][];
};

export const hasAdminRole = (role: string | null | undefined): boolean =>
	typeof role === "string" &&
	role
		.split(",")
		.map((part) => part.trim())
		.includes("admin");

export const hasPermission = (
	role: string | null | undefined,
	permission: Permission,
): boolean => {
	if (!role || !Object.hasOwn(roles, role)) {
		return false;
	}
	const roleDef = roles[role as RoleName];
	return roleDef.authorize(permission)?.success ?? false;
};
