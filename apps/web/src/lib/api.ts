import type { AppType } from "@api/routes";
import type { ApiOk, ApiResult } from "@workspace/shared";
import { type ClientResponse, hc } from "hono/client";
import { i18n } from "@/i18n";
import { apiErrorMessage, errorCode, isAbortError } from "@/lib/errors";

export const client = hc<AppType>(import.meta.env?.VITE_API_URL ?? "", {
	init: { credentials: "include" },
});

type UnauthorizedHandler = () => void | Promise<void>;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let unauthorizedInFlight: Promise<void> | null = null;

/** Registers a deduplicated handler for unexpected 401 API responses. */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null) {
	unauthorizedHandler = handler;
}

function notifyUnauthorized() {
	if (!unauthorizedHandler || unauthorizedInFlight) return;
	unauthorizedInFlight = Promise.resolve()
		.then(() => unauthorizedHandler?.())
		.catch(() => {})
		.finally(() => {
			unauthorizedInFlight = null;
		});
}

export async function unwrap<T>(
	res: ClientResponse<ApiOk<T>> | Promise<ClientResponse<ApiOk<T>>>,
): Promise<T> {
	let status: number | undefined;
	let code = "INVALID_RESPONSE";
	let cause: unknown;
	try {
		const response = await res;
		status = response.status;
		const body = (await response.json()) as ApiResult<T> | null;
		if (body?.ok === true && "data" in body) return body.data;
		if (body?.ok === false) code = errorCode(body.error) ?? code;
	} catch (error) {
		if (isAbortError(error)) throw error;
		if (status === undefined) code = "NETWORK_ERROR";
		cause = error;
	}
	if (status === 401) {
		notifyUnauthorized();
	}
	throw Object.assign(new Error(apiErrorMessage(i18n.t, { code }), { cause }), {
		code,
		status,
	});
}

export function isPlanLimitError(err: unknown): boolean {
	const code = errorCode(err);
	return code === "PLAN_LIMIT_EXCEEDED" || code === "VIEW_LIMIT_REACHED";
}
