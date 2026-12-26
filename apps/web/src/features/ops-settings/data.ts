import type { OpsChannel, OpsCredential } from "@api/core/lib/ports/ops";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import type { RuntimeConfig } from "@workspace/shared";
import { client, unwrap } from "@/lib/api";
import { codedError } from "@/lib/errors";
import { useInvalidatingMutation } from "@/lib/feature-mutation";

const api = client.api.admin.ops.settings;
const settingsKey = ["admin", "ops-settings"] as const;
const configKey = ["runtime-config"] as const;
const getSettings = () => unwrap(api.$get());
export type Settings = Awaited<ReturnType<typeof getSettings>>;
export type Channel = Settings["channels"][number];

export const settingsQuery = () =>
	queryOptions({
		queryKey: settingsKey,
		queryFn: getSettings,
		gcTime: 0,
		retry: false,
	});

// Credentials stay in the editor. Neither mutation variables nor the query
// cache should contain a bot token or destination URL.
export const checkCredential = (
	channel: OpsChannel,
	credential: OpsCredential,
	send = false,
) => unwrap(api.check.$post({ json: { channel, credential, send } }));
export type Check = Awaited<ReturnType<typeof checkCredential>>;
export type Revision = Parameters<typeof api.$put>[0]["json"];
export const putRevision = (json: Revision) => unwrap(api.$put({ json }));

export function useSaveRevision() {
	const cache = useQueryClient();
	return async (revision: Revision) => {
		const result = await putRevision(revision);
		await Promise.all([
			cache.invalidateQueries({ queryKey: settingsKey }),
			cache.invalidateQueries({ queryKey: ["admin", "ops-alerts"] }),
		]);
		return result;
	};
}

const readConfig = (): Promise<RuntimeConfig> =>
	unwrap(client.api.config.$get(undefined, { init: { cache: "no-store" } }));
export const configQuery = () =>
	queryOptions({
		queryKey: configKey,
		queryFn: readConfig,
		staleTime: 60_000,
		refetchInterval: 60_000,
	});

export type PublicUpdate = {
	previous: RuntimeConfig;
	maintenance: boolean;
	announcement: string;
};
export async function savePublicConfig({
	previous,
	maintenance,
	announcement,
}: PublicUpdate) {
	const current = await readConfig();
	if (
		previous.maintenance !== current.maintenance ||
		previous.announcement !== current.announcement
	) {
		throw codedError("Configuration changed", "CONFLICT");
	}
	return unwrap(
		client.api.admin.config.$put({
			json: {
				version: current.version,
				features: current.features,
				maintenance,
				announcement: announcement.trim() || null,
			},
		}),
	);
}
export function useUpdatePublicConfig() {
	return useInvalidatingMutation({
		mutationFn: savePublicConfig,
		invalidate: (cache, _input, next) => cache.setQueryData(configKey, next),
	});
}
