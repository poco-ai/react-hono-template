export type RequestMeta = {
	requestId: string;
	ipAddress: string | null;
	userAgent: string | null;
	userId?: string | null;
	orgId?: string | null;
	authMethod?: "session" | "api_key" | "oauth" | null;
	apiKeyId?: string | null;
	supportBlocked?: boolean;
};

export type RequestMetaStore = {
	getStore(): RequestMeta | undefined;
	run<T>(meta: RequestMeta, fn: () => Promise<T>): Promise<T>;
};

let activeStore: RequestMetaStore | undefined;
let resolvedFallback = false;

/**
 * Registers the runtime's AsyncLocalStorage instance without importing
 * `node:async_hooks` here (which would leak ambient Node types into `apps/web`
 * via the `@api/*` alias).
 */
export const registerRequestMetaStore = (store: RequestMetaStore): void => {
	activeStore = store;
};

const resolveStore = (): RequestMetaStore | undefined => {
	if (activeStore) return activeStore;
	if (!resolvedFallback) {
		resolvedFallback = true;
		const proc = (
			globalThis as {
				process?: {
					getBuiltinModule?: (
						id: string,
					) => { AsyncLocalStorage?: new () => RequestMetaStore } | undefined;
				};
			}
		).process;
		const Als = proc?.getBuiltinModule?.("node:async_hooks")?.AsyncLocalStorage;
		if (typeof Als === "function") {
			activeStore = new Als();
		}
	}
	return activeStore;
};

export const currentRequestMeta = (): RequestMeta | undefined =>
	resolveStore()?.getStore();

export const patchRequestMeta = (patch: Partial<RequestMeta>): void => {
	const store = resolveStore()?.getStore();
	if (!store) return;
	Object.assign(store, patch);
};

export const runWithRequestMeta = <T>(
	meta: RequestMeta,
	fn: () => Promise<T>,
): Promise<T> => {
	const store = resolveStore();
	if (!store) return fn();
	return store.run(meta, fn);
};
