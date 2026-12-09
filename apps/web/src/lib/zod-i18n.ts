import { z } from "zod";
import { i18n } from "@/i18n";

/**
 * Translates zod's built-in validation messages with the active language.
 *
 * Language cannot be resolved at module scope (the user can switch it at
 * runtime), so the map reads `i18n` on every parse. A schema-level message
 * (e.g. `.min(1, "...")` or a refinement) still wins over this map: zod only
 * calls the global error map for issues that carry no message.
 */
const isNumericOrigin = (origin: string) =>
	origin === "number" ||
	origin === "int" ||
	origin === "bigint" ||
	origin === "date";

z.config({
	customError: (issue) => {
		switch (issue.code) {
			case "invalid_type":
				// An absent value is "required"; a present value of the wrong
				// type (e.g. text in a number field) is an invalid value.
				return issue.input === undefined
					? i18n.t("form.errors.required")
					: isNumericOrigin(String(issue.origin))
						? i18n.t("form.errors.invalidNumber")
						: i18n.t("form.errors.invalidValue");
			case "too_small": {
				const count = Number(issue.minimum);
				if (isNumericOrigin(issue.origin)) {
					return i18n.t("form.errors.min", { count });
				}
				// Mirrors the previous form copy: an empty string/array is simply
				// "required", anything longer gets a length message.
				return count <= 1
					? i18n.t("form.errors.required")
					: i18n.t("form.errors.minLength", { count });
			}
			case "too_big": {
				const count = Number(issue.maximum);
				return issue.origin === "string"
					? i18n.t("form.errors.maxLength", { count })
					: i18n.t("form.errors.max", { count });
			}
			case "invalid_format":
				if (issue.format === "email") {
					return i18n.t("form.errors.email");
				}
				if (issue.format === "url") {
					return i18n.t("form.errors.url");
				}
				return i18n.t("form.errors.invalidFormat");
			case "invalid_value":
				return i18n.t("form.errors.invalidValue");
			case "not_multiple_of":
				return i18n.t("form.errors.invalidNumber");
			case "invalid_union":
			case "unrecognized_keys":
				return i18n.t("form.errors.invalidValue");
			case "custom":
				return i18n.t("form.errors.invalidValue");
			default:
				return i18n.t("form.errors.required");
		}
	},
});
