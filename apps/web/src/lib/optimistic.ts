import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** One optimistic cache write: snapshot `queryKey`, then replace it with `update`. */
export type OptimisticPatch = {
	queryKey: QueryKey;
	update: (previous: unknown) => unknown;
};

/** Patch source produced by a mutation's `optimistic` callback. */
export type OptimisticPatches =
	| OptimisticPatch
	| readonly OptimisticPatch[]
	| Promise<OptimisticPatch | readonly OptimisticPatch[]>;

/** Cache value captured before the first patch was applied. */
export type OptimisticSnapshot = {
	queryKey: QueryKey;
	previous: unknown;
	applied: unknown;
};

/**
 * Typed patch builder. `update` receives the value currently cached under
 * `queryKey` (possibly `undefined`) and returns the optimistic replacement;
 * returning the argument unchanged is a no-op.
 */
export function optimisticPatch<T>(
	queryKey: QueryKey,
	update: (previous: T | undefined) => T | undefined,
): OptimisticPatch {
	return { queryKey, update: update as OptimisticPatch["update"] };
}

export function normalizeOptimisticPatches(
	patches: OptimisticPatch | readonly OptimisticPatch[],
): readonly OptimisticPatch[] {
	return Array.isArray(patches) ? patches : [patches as OptimisticPatch];
}

/**
 * Cancels in-flight refetches, snapshots every key and applies the patches in
 * order. All keys are snapshotted before the first write, so two patches for
 * the same key still roll back to the original value.
 */
export async function applyOptimisticPatches(
	client: QueryClient,
	patches: readonly OptimisticPatch[],
): Promise<OptimisticSnapshot[]> {
	await Promise.all(
		patches.map(({ queryKey }) => client.cancelQueries({ queryKey })),
	);
	const snapshots = patches.map(({ queryKey }) => ({
		queryKey,
		previous: client.getQueryData(queryKey),
	}));
	for (const { queryKey, update } of patches) {
		client.setQueryData<unknown>(queryKey, update);
	}
	return snapshots.map((snapshot) => ({
		...snapshot,
		applied: client.getQueryData(snapshot.queryKey),
	}));
}

/** A later write owns its cached value. Let the settling refetch reconcile overlapping writes. */
export function rollbackOptimisticPatches(
	client: QueryClient,
	snapshots: readonly OptimisticSnapshot[] | undefined,
) {
	for (const { queryKey, previous, applied } of snapshots ?? []) {
		if (
			Object.is(previous, applied) ||
			!Object.is(client.getQueryData(queryKey), applied)
		) {
			continue;
		}
		if (previous === undefined) {
			client.removeQueries({ queryKey, exact: true });
		} else {
			client.setQueryData(queryKey, previous);
		}
	}
}
