import { createContext, useContext } from "react";

export type AuthMode = "local" | "remote";

export type RemoteAuthSso = {
	providerId: string;
	name: string;
	accountUrl: string | null;
};

export type OauthProvidersPayload = {
	providers?: readonly string[];
	authMode?: AuthMode;
	allowLocalLogin?: boolean;
	sso?: RemoteAuthSso | null;
};

export type RemoteAuthState = {
	authMode: AuthMode;
	allowLocalLogin: boolean;
	sso: RemoteAuthSso | null;
	isSsoOnly: boolean;
	isLoading: boolean;
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Defense-in-depth check before turning a server-provided URL into an `<a href>`. */
export function sanitizeExternalAccountUrl(
	value: string | null | undefined,
): string | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.includes("*")) return null;
	try {
		const url = new URL(trimmed);
		const isHttps = url.protocol === "https:";
		const isLoopbackHttp =
			url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
		if (!isHttps && !isLoopbackHttp) return null;
		if (url.username || url.password || url.hash) return null;
		return url.toString();
	} catch {
		return null;
	}
}

export const DEFAULT_REMOTE_AUTH_STATE: RemoteAuthState = {
	authMode: "local",
	allowLocalLogin: true,
	sso: null,
	isSsoOnly: false,
	isLoading: false,
};

export function resolveRemoteAuthState(
	payload: OauthProvidersPayload | null | undefined,
	isLoading = false,
): RemoteAuthState {
	const authMode: AuthMode =
		payload?.authMode === "remote" ? "remote" : "local";
	const allowLocalLogin = payload?.allowLocalLogin ?? authMode === "local";
	const sso = payload?.sso
		? {
				providerId: payload.sso.providerId,
				name: payload.sso.name,
				accountUrl: sanitizeExternalAccountUrl(payload.sso.accountUrl),
			}
		: null;
	return {
		authMode,
		allowLocalLogin,
		sso,
		isSsoOnly: authMode === "remote" && !allowLocalLogin,
		isLoading,
	};
}

export const RemoteAuthContext = createContext<RemoteAuthState>(
	DEFAULT_REMOTE_AUTH_STATE,
);

export function useRemoteAuth(): RemoteAuthState {
	return useContext(RemoteAuthContext);
}
