// Required when apps/web typechecks this file through the @api/* alias:
// the web tsconfig has no "node" types, unlike apps/api.
/// <reference types="node" />
import { AsyncLocalStorage } from "node:async_hooks";

export type RequestMeta = {
	requestId: string;
	ipAddress: string | null;
	userAgent: string | null;
	userId?: string | null;
	orgId?: string | null;
};

const requestMeta = new AsyncLocalStorage<RequestMeta>();

export const currentRequestMeta = (): RequestMeta | undefined =>
	requestMeta.getStore();

export const patchRequestMeta = (patch: Partial<RequestMeta>): void => {
	const store = requestMeta.getStore();
	if (!store) return;
	Object.assign(store, patch);
};

export const runWithRequestMeta = <T>(
	meta: RequestMeta,
	fn: () => Promise<T>,
): Promise<T> => requestMeta.run(meta, fn);
