import type { OpsChannel, OpsCredential } from "../../core/lib/ports/ops";

const encoder = new TextEncoder();
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (value: string) =>
	Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

/** Key material is supplied by the deployment and never persisted in the DB. */
export const importChannelKey = async (raw?: string) => {
	if (!raw) return null;
	try {
		const bytes = decode(raw.trim());
		if (bytes.length !== 32) return null;
		const fingerprint = await crypto.subtle.digest("SHA-256", bytes);
		const id = encode(new Uint8Array(fingerprint, 0, 9));
		const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
			"encrypt",
			"decrypt",
		]);
		return { id, key };
	} catch {
		return null;
	}
};
type ChannelKey = NonNullable<Awaited<ReturnType<typeof importChannelKey>>>;
type Scope = { channel: string; version: number; label: string };

// Binding the revision prevents swapping sealed values between rows or channels.
const binding = ({ channel, version, label }: Scope) =>
	encoder.encode(JSON.stringify(["ops-v1", channel, version, label]));

export const sealCredential = async (
	key: ChannelKey,
	scope: Scope & { channel: OpsChannel },
	credential: OpsCredential,
) => {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: binding(scope) },
		key.key,
		encoder.encode(JSON.stringify(credential)),
	);
	return `${encode(iv)}.${encode(new Uint8Array(data))}`;
};

export const openCredential = async (
	key: ChannelKey,
	scope: Scope,
	ciphertext: string,
): Promise<OpsCredential | null> => {
	try {
		const [iv, data, extra] = ciphertext.split(".");
		if (!iv || !data || extra !== undefined) return null;
		const decoded = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: decode(iv), additionalData: binding(scope) },
			key.key,
			decode(data),
		);
		return JSON.parse(new TextDecoder().decode(decoded));
	} catch {
		// Never log either the decrypted value or errors from a credential parser.
		return null;
	}
};
