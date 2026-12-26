import type { ApiErrorCode } from "@workspace/shared";
import type { TFunction } from "i18next";
import { toast } from "sonner";
import type en from "@/i18n/locales/en";

type Join<P extends string, K extends string> = P extends "" ? K : `${P}.${K}`;

type FlattenKeys<T, P extends string = ""> = T extends string
	? P
	: {
			[K in keyof T & string]: FlattenKeys<T[K], Join<P, K>>;
		}[keyof T & string];

export type TranslationKey = FlattenKeys<typeof en>;
export type ErrorKey = FlattenKeys<typeof en.errors, "errors">;

/** Error carrying a stable code (and optional details) instead of translated copy. */
export interface CodedError extends Error {
	code?: string;
	details?: Record<string, unknown>;
}

/**
 * Builds the error shape thrown by data modules: callers translate the stable
 * code (see `apiErrorMessage`) and never depend on the message being localized.
 */
export const codedError = (
	message: string,
	code?: string,
	details?: Record<string, unknown>,
): CodedError =>
	details === undefined
		? Object.assign(new Error(message), { code })
		: Object.assign(new Error(message), { code, details });

export const errorCode = (err: unknown): string | undefined => {
	if (typeof err !== "object" || err === null || !("code" in err)) {
		return undefined;
	}
	const code = (err as { code?: unknown }).code;
	return typeof code === "string" && code.length > 0 ? code : undefined;
};

export const isNotFoundError = (err: unknown): boolean => {
	const code = errorCode(err);
	return code === "NOT_FOUND" || (code?.endsWith("_NOT_FOUND") ?? false);
};

export const isAbortError = (error: unknown): boolean =>
	typeof error === "object" &&
	error !== null &&
	(error as { name?: unknown }).name === "AbortError";

const RETRYABLE_CODES = new Set([
	"RATE_LIMITED",
	"INTERNAL_ERROR",
	"NETWORK_ERROR",
	"INVALID_RESPONSE",
]);

export const isClientError = (err: unknown): boolean => {
	const code = errorCode(err);
	return code !== undefined && !RETRYABLE_CODES.has(code);
};

// Whitelist of API error codes that have a dedicated translation, typed so
// that keys must exist in the en locale. Unlisted codes and uncoded errors fall back to `fallbackKey`/`errors.generic`.
const CODE_MESSAGE_KEYS: Partial<Record<ApiErrorCode, ErrorKey>> &
	Record<string, ErrorKey> = {
	NETWORK_ERROR: "errors.network",
	INVALID_RESPONSE: "errors.invalidResponse",
	ORG_FROZEN: "errors.codes.ORG_FROZEN",
	PLAN_LIMIT_EXCEEDED: "errors.codes.PLAN_LIMIT_EXCEEDED",
	NOT_FOUND: "errors.codes.NOT_FOUND",
	FORBIDDEN: "errors.codes.FORBIDDEN",
	UNAUTHORIZED: "errors.codes.UNAUTHORIZED",
	UNAUTHENTICATED: "errors.codes.UNAUTHORIZED",
	VALIDATION: "errors.codes.VALIDATION",
	INVALID_PARAM: "errors.codes.VALIDATION",
	CAPTCHA_FAILED: "errors.codes.CAPTCHA_FAILED",
	VERIFICATION_FAILED: "errors.codes.CAPTCHA_FAILED",
	MISSING_RESPONSE: "errors.codes.CAPTCHA_FAILED",
	CONFLICT: "errors.codes.CONFLICT",
	STATUS_NAME_TAKEN: "errors.codes.STATUS_NAME_TAKEN",
	STATUS_LAST_STATUS: "errors.codes.STATUS_LAST_STATUS",
	STATUS_MIGRATION_REQUIRED: "errors.codes.STATUS_MIGRATION_REQUIRED",
	STATUS_MIGRATION_INVALID: "errors.codes.STATUS_MIGRATION_INVALID",
	ISSUE_PARENT_INVALID: "errors.codes.ISSUE_PARENT_INVALID",
	ISSUE_PARENT_DEPTH: "errors.codes.ISSUE_PARENT_DEPTH",
	ISSUE_RELATION_INVALID: "errors.codes.ISSUE_RELATION_INVALID",
	ISSUE_RELATION_EXISTS: "errors.codes.ISSUE_RELATION_EXISTS",
	ISSUE_RELATION_CYCLE: "errors.codes.ISSUE_RELATION_CYCLE",
	PROJECT_ARCHIVED: "errors.codes.PROJECT_ARCHIVED",
	VIEW_LIMIT_REACHED: "errors.codes.VIEW_LIMIT_REACHED",
	VIEW_NOT_FOUND: "errors.codes.VIEW_NOT_FOUND",
	EXPORT_FAILED: "errors.exportFailed",
	MCP_FORBIDDEN_SCOPE: "errors.codes.MCP_FORBIDDEN_SCOPE",
	CYCLE_OVERLAP: "errors.codes.CYCLE_OVERLAP",
	CYCLE_RANGE_INVALID: "errors.codes.CYCLE_RANGE_INVALID",
	CYCLE_TARGET_INVALID: "errors.codes.CYCLE_TARGET_INVALID",
	INVALID_EMAIL_OR_PASSWORD: "errors.invalidEmailOrPassword",
	USER_ALREADY_EXISTS: "errors.userAlreadyExists",
	YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_ORGANIZATION: "errors.orgSettingsRequired",
	YOU_ARE_NOT_ALLOWED_TO_LEAVE_THIS_ORGANIZATION: "errors.orgLeaveOwner",
};

export const apiErrorMessage = (
	t: TFunction,
	error: unknown,
	fallbackKey: TranslationKey = "errors.generic",
): string => {
	const code = errorCode(error);
	if (code) {
		const key = CODE_MESSAGE_KEYS[code];
		if (typeof key === "string") {
			return t(key);
		}
		if (code.endsWith("_NOT_FOUND")) {
			return t("errors.codes.NOT_FOUND");
		}
	}
	return t(fallbackKey);
};

export function toastApiError(t: TFunction, error: unknown) {
	if (!isAbortError(error)) toast.error(apiErrorMessage(t, error));
}
