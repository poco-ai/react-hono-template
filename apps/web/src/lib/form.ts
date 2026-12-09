import type { ParseKeysWithoutVariables, TFunction } from "i18next";
import type { ZodError } from "zod";

export type FieldErrors = Record<string, string>;
export type FieldErrorKeys = Record<string, ParseKeysWithoutVariables>;

export function fieldErrorsFromZod(
	error: ZodError,
	t: TFunction,
	patternKeys: FieldErrorKeys = {},
): FieldErrors {
	const errors: FieldErrors = {};
	for (const issue of error.issues) {
		const field = String(issue.path[0] ?? "");
		if (!field || errors[field] !== undefined) {
			continue;
		}
		// `lib/zod-i18n.ts` translates the default messages at parse time, so the
		// issue message is already localized. `patternKeys` still wins for fields
		// whose copy is more specific than the generic zod wording (regex hints,
		// feature-specific limits).
		const patternKey = patternKeys[field];
		errors[field] = patternKey
			? t(patternKey)
			: issue.message || t("form.errors.required");
	}
	return errors;
}

export function focusFirstInvalidField(
	errors: FieldErrors,
	inputIds: Record<string, string>,
): void {
	for (const field of Object.keys(errors)) {
		const id = inputIds[field];
		if (!id) {
			continue;
		}
		const element = document.getElementById(id);
		if (element instanceof HTMLElement) {
			element.focus();
			return;
		}
	}
}
