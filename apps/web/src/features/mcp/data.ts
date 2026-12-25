import { queryOptions } from "@tanstack/react-query";
import { mcpInfoKey } from "@/features/keys";
import { client, unwrap } from "@/lib/api";

export type McpInfoDto = {
	orgId: string;
	enabled: boolean;
	transport: string;
	endpoint: string;
	scopes: {
		apiKey: string[];
		oauth: string[];
	};
	apiKey: {
		scheme: string;
		header: string;
		prefix: string;
	};
	oauth: {
		resource: string;
		loginPage: string;
		consentPage: string;
		dynamicClientRegistration: boolean;
	};
	instructions: string[];
};

export function mcpInfoQuery(orgId: string) {
	return queryOptions({
		queryKey: mcpInfoKey(orgId),
		queryFn: (): Promise<McpInfoDto> =>
			unwrap(
				client.api.orgs[":orgId"].mcp.info.$get({
					param: { orgId },
				}),
			),
	});
}
