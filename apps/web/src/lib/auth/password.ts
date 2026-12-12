import {
	type AuthLocalization,
	validateMatchingValue,
	validateStringLength,
} from "@better-auth-ui/core";

export function passwordValidators(
	settings:
		| { minPasswordLength?: number; maxPasswordLength?: number }
		| undefined,
	copy: Pick<
		AuthLocalization,
		"tooShort" | "tooLong" | "fieldRequired" | "passwordsDoNotMatch"
	>,
) {
	const { minPasswordLength: minLength, maxPasswordLength: maxLength } =
		settings ?? {};
	const rules = {
		minLength,
		maxLength,
		minLengthMessage: copy.tooShort.replace("{{min}}", String(minLength)),
		maxLengthMessage: copy.tooLong.replace("{{max}}", String(maxLength)),
		requiredMessage: copy.fieldRequired,
	};
	const password = (value: string) => validateStringLength(value, rules);
	return {
		password,
		confirm: (value: string, original: string) =>
			password(value) ??
			validateMatchingValue(value, original, copy.passwordsDoNotMatch),
	};
}
