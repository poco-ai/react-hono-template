// biome-ignore lint/suspicious/noControlCharactersInRegex: Explicitly reject ASCII control characters in untrusted URLs.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Validates an external link or same-origin relative path for rendering in
 * `<a href>` / navigation. Allows only `http:`, `https:`, or single-leading-`/`
 * relative paths without backslashes, control characters, or URL userinfo.
 */
export function safeExternalUrl(
	value: string | null | undefined,
): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.includes("\\") || CONTROL_CHARS.test(trimmed)) {
		return null;
	}
	if (trimmed.startsWith("/")) {
		return trimmed.startsWith("//") ? null : trimmed;
	}
	return safeHttpUrl(trimmed);
}

/** Validates an absolute `http:` or `https:` URL without userinfo or backslashes. */
export function safeHttpUrl(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.includes("\\") || CONTROL_CHARS.test(trimmed)) {
		return null;
	}
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return null;
		}
		if (parsed.username || parsed.password) {
			return null;
		}
		return parsed.href;
	} catch {
		return null;
	}
}
