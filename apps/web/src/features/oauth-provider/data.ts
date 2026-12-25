import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type {
	CreatedOauthClientDto,
	CreateOauthClientInput,
	OauthClientDto,
	RotateOauthClientSecretDto,
	UpdateOauthClientInput,
} from "@workspace/shared";
import { adminOauthClientsKey } from "@/features/keys";
import { client, unwrap } from "@/lib/api";
import { useInvalidatingMutation } from "@/lib/feature-mutation";
import type { MutationCallbacks } from "@/lib/mutation-callbacks";

export const invalidateAdminOauthClients = (queryClient: QueryClient) =>
	queryClient.invalidateQueries({ queryKey: adminOauthClientsKey() });

export function adminOauthClientsQuery() {
	return queryOptions({
		queryKey: adminOauthClientsKey(),
		queryFn: () => unwrap(client.api.admin["oauth-clients"].$get()),
	});
}

export const createOauthClient = (
	input: CreateOauthClientInput,
): Promise<CreatedOauthClientDto> =>
	unwrap(client.api.admin["oauth-clients"].$post({ json: input }));

export function useCreateOauthClient(
	callbacks?: MutationCallbacks<CreatedOauthClientDto, CreateOauthClientInput>,
) {
	return useInvalidatingMutation({
		mutationFn: createOauthClient,
		invalidate: invalidateAdminOauthClients,
		callbacks,
	});
}

export const updateOauthClient = ({
	clientId,
	input,
}: {
	clientId: string;
	input: UpdateOauthClientInput;
}): Promise<OauthClientDto> =>
	unwrap(
		client.api.admin["oauth-clients"][":clientId"].$patch({
			param: { clientId },
			json: input,
		}),
	);

export function useUpdateOauthClient(
	callbacks?: MutationCallbacks<
		OauthClientDto,
		{ clientId: string; input: UpdateOauthClientInput }
	>,
) {
	return useInvalidatingMutation({
		mutationFn: updateOauthClient,
		invalidate: invalidateAdminOauthClients,
		callbacks,
	});
}

export const rotateOauthClientSecret = (
	clientId: string,
): Promise<RotateOauthClientSecretDto> =>
	unwrap(
		client.api.admin["oauth-clients"][":clientId"]["rotate-secret"].$post({
			param: { clientId },
		}),
	);

export function useRotateOauthClientSecret(
	callbacks?: MutationCallbacks<RotateOauthClientSecretDto, string>,
) {
	return useInvalidatingMutation({
		mutationFn: rotateOauthClientSecret,
		invalidate: invalidateAdminOauthClients,
		callbacks,
	});
}

export const deleteOauthClient = (clientId: string) =>
	unwrap(
		client.api.admin["oauth-clients"][":clientId"].$delete({
			param: { clientId },
		}),
	);

export function useDeleteOauthClient(
	callbacks?: MutationCallbacks<
		Awaited<ReturnType<typeof deleteOauthClient>>,
		string
	>,
) {
	return useInvalidatingMutation({
		mutationFn: deleteOauthClient,
		invalidate: invalidateAdminOauthClients,
		callbacks,
	});
}

export type OAuthConsentResult = {
	redirect: true;
	url: string;
};

/**
 * Completes the better-auth OAuth 2.1 / OIDC consent screen. The endpoint is
 * part of the better-auth handler rather than the typed app router, so it is
 * called with fetch directly.
 */
export async function submitOAuthConsent({
	accept,
	oauthQuery,
}: {
	accept: boolean;
	oauthQuery: string;
}): Promise<OAuthConsentResult> {
	const base = import.meta.env?.VITE_API_URL ?? "";
	const response = await fetch(`${base}/api/auth/oauth2/consent`, {
		method: "POST",
		credentials: "include",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ accept, oauth_query: oauthQuery }),
	});
	const body = (await response.json().catch(() => null)) as
		| OAuthConsentResult
		| { message?: string; error?: string }
		| null;
	if (!response.ok || !body || !("url" in body)) {
		const message =
			body && "message" in body && body.message
				? body.message
				: "Could not complete the authorization request.";
		throw new Error(message);
	}
	return body;
}
