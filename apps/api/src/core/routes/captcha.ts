import { Hono } from "hono";
import { createCaptchaController } from "../controllers/captcha.controller";
import type { TurnstileConfig } from "../lib/turnstile";

export const createCaptchaRoutes = (turnstile?: TurnstileConfig) => {
	const captchaController = createCaptchaController(turnstile);
	return new Hono().get("/api/captcha/config", (c) =>
		captchaController.config(c),
	);
};
