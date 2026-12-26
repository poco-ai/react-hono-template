import { z } from "zod";
import { paginationQueryShape } from "./schemas/pagination";

export const AUDIT_ACTIONS = [
	"member.invited",
	"member.removed",
	"member.role_changed",
	"apikey.created",
	"apikey.revoked",
	"billing.plan_changed",
	"quota.adjusted",
	"quota.policy_changed",
	"webhook.created",
	"webhook.updated",
	"webhook.deleted",
	"ai.settings_changed",
	"oauth_client.created",
	"oauth_client.updated",
	"oauth_client.secret_rotated",
	"oauth_client.deleted",
	"config.updated",
	"admin.user.role_changed",
	"admin.user.banned",
	"admin.user.unbanned",
	"admin.org.frozen",
	"admin.org.unfrozen",
	"admin.audit.exported",
	"ops.settings.publish",
	"ops.settings.revoke",
	"ops.settings.test",
	"ops.view.start",
	"ops.view.end",
	"ops.view.denied",
	"ops.view.read",
	"ops.alert.claim",
	"ops.alert.silence",
	"ops.alert.verify",
	"ops.alert.resolve",
	"ops.alert.test",
	"ops.alert.retry",
	"ops.alert.rule",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ACTOR_TYPES = ["user", "api_key", "system"] as const;

export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

export const AUDIT_RESULTS = ["success", "denied"] as const;

export type AuditResult = (typeof AUDIT_RESULTS)[number];

export const SENSITIVE_KEY_PATTERN =
	/(authorization|cookie|secret|password|signature|x-api-key|api[_-]?key|prompt|otp|credential|content|tokenHash|token_hash|\btoken\b|[_-]token$|Token$)/i;

const SECRET_TEXT_SOURCE =
	"\\b(?:sk_[A-Za-z0-9_-]{8,}|whsec_[A-Za-z0-9_+/=-]{8,}|re_[A-Za-z0-9_-]{8,})\\b|Bearer\\s+[A-Za-z0-9._~+/=-]{8,}|\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b";

const SECRET_TEXT = new RegExp(SECRET_TEXT_SOURCE, "i");
export const SECRET_TEXT_PATTERN = new RegExp(SECRET_TEXT_SOURCE, "gi");
export const CREDENTIAL_URL_PATTERN =
	/\b((?:postgres(?:ql)?|rediss?|https?):\/\/)([^/\s@?#]+)@/gi;

/**
 * Replaces recognizable bearer tokens, API keys, webhook secrets, JWTs, and
 * credential-bearing URLs (`scheme://user:pass@host`) inside text.
 */
export const redactSecretText = (text: string): string =>
	text
		.replace(CREDENTIAL_URL_PATTERN, "$1[REDACTED]@")
		.replace(SECRET_TEXT_PATTERN, "[redacted]");

/** Drops secrets, prompts and file bodies before an audit row is stored. */
export const redactAuditValue = (value: unknown, depth = 0): unknown => {
	if (depth > 6) return null;
	if (Array.isArray(value)) {
		return value.map((item) => redactAuditValue(item, depth + 1));
	}
	if (value && typeof value === "object") {
		const redacted: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value)) {
			redacted[key] = SENSITIVE_KEY_PATTERN.test(key)
				? "[redacted]"
				: redactAuditValue(item, depth + 1);
		}
		return redacted;
	}
	if (typeof value === "string") {
		if (SECRET_TEXT.test(value)) return "[redacted]";
		return value.replace(CREDENTIAL_URL_PATTERN, "$1[REDACTED]@");
	}
	return value;
};

export const auditListQuerySchema = z.object({
	...paginationQueryShape(20),
	action: z.enum(AUDIT_ACTIONS).optional(),
	actorId: z.string().trim().min(1).max(200).optional(),
	from: z.iso.datetime().optional(),
	to: z.iso.datetime().optional(),
});

export type AuditListQuery = z.infer<typeof auditListQuerySchema>;

export const adminAuditListQuerySchema = auditListQuerySchema.extend({
	orgId: z.string().trim().min(1).max(200).optional(),
	targetId: z.string().trim().min(1).max(200).optional(),
	requestId: z.string().trim().min(1).max(128).optional(),
	result: z.enum(AUDIT_RESULTS).optional(),
});

export type AdminAuditListQuery = z.infer<typeof adminAuditListQuerySchema>;
