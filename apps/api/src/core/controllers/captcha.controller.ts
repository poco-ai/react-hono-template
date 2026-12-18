import type { Context } from "hono";
import { ok } from "../lib/response";
import { publicTurnstileConfig, type TurnstileConfig } from "../lib/turnstile";

export const createCaptchaController = (turnstile?: TurnstileConfig) => ({
	config: (c: Context) => ok(c, publicTurnstileConfig(turnstile)),
});
