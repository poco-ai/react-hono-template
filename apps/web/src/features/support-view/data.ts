import {
	type QueryClient,
	queryOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { client, unwrap } from "@/lib/api";

const channelName = "admin-support-view";
const endpoint = () => client.api.admin.ops["view-as"];
export const reasons = ["access", "billing", "quota"] as const;
export type Reason = (typeof reasons)[number];

export const getView = (signal?: AbortSignal) =>
	unwrap(endpoint().$get({}, { init: { signal } }));
export const startView = (json: {
	userId: string;
	orgId: string;
	reason: Reason;
}) => unwrap(endpoint().$post({ json }));
export const endView = () => unwrap(endpoint().$delete());

type Snapshot = Awaited<ReturnType<typeof getView>>;
export type SupportSummary = NonNullable<Snapshot["view"]>;

const key = (sessionId: string) => ["support-view", sessionId] as const;
export const supportQuery = (sessionId: string) =>
	queryOptions({
		queryKey: key(sessionId),
		queryFn: ({ signal }) => getView(signal),
		enabled: !!sessionId,
		staleTime: 30_000,
		gcTime: 0,
		retry: false,
		refetchOnWindowFocus: "always",
		refetchInterval: (query) => (query.state.data?.view ? 60_000 : false),
	});

function notify() {
	if (typeof BroadcastChannel === "undefined") return;
	const channel = new BroadcastChannel(channelName);
	channel.postMessage("refresh");
	channel.close();
}

// Share only a signal. Every tab must reauthorize against its own session.
export function useSupportSync(sessionId: string) {
	const cache = useQueryClient();
	useEffect(() => {
		if (!sessionId || typeof BroadcastChannel === "undefined") return;
		const channel = new BroadcastChannel(channelName);
		channel.onmessage = () =>
			void cache.invalidateQueries({ queryKey: key(sessionId) });
		return () => channel.close();
	}, [cache, sessionId]);
}

async function publish(
	cache: QueryClient,
	sessionId: string,
	snapshot: Snapshot,
) {
	const queryKey = key(sessionId);
	await cache.cancelQueries({ queryKey });
	cache.setQueryData(queryKey, snapshot);
	notify();
}

export function useStartView(sessionId: string) {
	const cache = useQueryClient();
	return useMutation({
		mutationFn: startView,
		gcTime: 0,
		onSuccess: (data) => publish(cache, sessionId, data),
		onError: () => cache.invalidateQueries({ queryKey: key(sessionId) }),
	});
}
export function useEndView(sessionId: string) {
	const cache = useQueryClient();
	return useMutation({
		mutationFn: endView,
		gcTime: 0,
		onSuccess: async (data) => {
			await publish(cache, sessionId, { ...data, fresh: false });
			await cache.invalidateQueries({ queryKey: key(sessionId) });
		},
	});
}
