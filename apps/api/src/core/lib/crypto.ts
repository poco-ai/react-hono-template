const toHex = (bytes: Uint8Array) =>
	Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const sha256Bytes = async (value: string) =>
	new Uint8Array(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
	);

export const sha256Hex = async (value: string) =>
	toHex(await sha256Bytes(value));

/**
 * Constant-time string comparison using SHA-256 digests so comparison cost
 * does not depend on input length. Works on both Cloudflare Workers and Bun.
 */
export const timingSafeEqualString = async (
	a: string,
	b: string,
): Promise<boolean> => {
	const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
	let diff = 0;
	for (let i = 0; i < hashA.length; i++) {
		diff |= (hashA[i] ?? 0) ^ (hashB[i] ?? 0);
	}
	return diff === 0;
};

export const randomHex = (byteLength: number) =>
	toHex(crypto.getRandomValues(new Uint8Array(byteLength)));

export const randomBase64Url = (byteLength: number) => {
	const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};
