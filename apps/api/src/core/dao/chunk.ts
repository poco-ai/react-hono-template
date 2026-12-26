/**
 * D1 caps bound parameters per prepared statement (~100). Chunks of 50 keep
 * single-column `inArray` queries safely below the limit even alongside
 * additional WHERE bindings (e.g. `orgId`).
 */
export const IN_ARRAY_CHUNK_SIZE = 50;

export const chunkItems = <T>(
	items: readonly T[],
	size: number = IN_ARRAY_CHUNK_SIZE,
): T[][] => {
	const chunks: T[][] = [];
	for (let start = 0; start < items.length; start += size) {
		chunks.push(items.slice(start, start + size));
	}
	return chunks;
};

/** Runs a query callback over chunks of `ids` and flattens the results. */
export const queryInChunks = async <TId, TResult>(
	ids: readonly TId[],
	run: (chunk: TId[]) => Promise<TResult[]>,
	size: number = IN_ARRAY_CHUNK_SIZE,
): Promise<TResult[]> => {
	if (ids.length === 0) return [];
	const uniqueIds = [...new Set(ids)];
	const results: TResult[] = [];
	for (const chunk of chunkItems(uniqueIds, size)) {
		results.push(...(await run(chunk)));
	}
	return results;
};
