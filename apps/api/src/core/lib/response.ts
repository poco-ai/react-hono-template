import type { ApiErr, ApiOk } from "@workspace/shared";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { currentRequestMeta } from "./request-context";

export const ok = <T, S extends ContentfulStatusCode = 200>(
	c: Context,
	data: T,
	status: S = 200 as S,
) => c.json<ApiOk<T>, S>({ ok: true, data }, status);

export const fail = (
	c: Context,
	code: string,
	message: string,
	status: ContentfulStatusCode,
) => {
	const requestId = currentRequestMeta()?.requestId;
	return c.json<ApiErr>(
		{
			ok: false,
			error: requestId ? { code, message, requestId } : { code, message },
		},
		status,
	);
};
