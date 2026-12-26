import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "react-hono-api",
		entrypoint: "./src/index.ts",
		compatibilityDate: "2026-09-26",
		compatibilityFlags: ["nodejs_compat"],
		observability: {
			enabled: true,
		},
		triggers: [
			// @feature:webhooks:start
			triggers.queue({
				name: "react-hono-webhooks",
				maxBatchSize: 10,
				// WEBHOOK_MAX_ATTEMPTS = 3 = 1 initial delivery + maxRetries (2).
				// Cloudflare's `attempts` starts at 1 and includes the current delivery.
				maxRetries: 2,
				// Queues owns retries now; the Worker no longer sleeps between attempts.
				retryDelay: 5,
				// Messages that still fail after the final attempt are kept for inspection.
				deadLetterQueue: "react-hono-webhooks-dlq",
			}),
			// @feature:webhooks:end
			triggers.scheduled({ schedule: "*/15 * * * *" }),
		],
		env: {
			DB: bindings.d1({
				name: "react-hono-db",
				id: "d9972c1e-73c5-4d0b-8a37-649f06b46fee",
			}),
			KV: bindings.kv({
				id: "104dbf8a6fae459682493aee112b46ed",
			}),
			RATE_LIMITER_FREE: bindings.rateLimit({
				namespace: "1001",
				simple: { limit: 60, period: 60 },
			}),
			RATE_LIMITER_PRO: bindings.rateLimit({
				namespace: "1002",
				simple: { limit: 600, period: 60 },
			}),
			// @feature:ai:start
			RATE_LIMITER_AI_FREE: bindings.rateLimit({
				namespace: "1003",
				simple: { limit: 10, period: 60 },
			}),
			RATE_LIMITER_AI_PRO: bindings.rateLimit({
				namespace: "1004",
				simple: { limit: 60, period: 60 },
			}),
			// @feature:ai:end
			// @feature:webhooks:start
			WEBHOOK_QUEUE: bindings.queue({
				name: "react-hono-webhooks",
			}),
			// @feature:webhooks:end
			// @feature:ai:start
			AI_ENABLED: bindings.text("true"),
			AI_PROVIDER: bindings.text("openai-compatible"),
			AI_BASE_URL: bindings.text("https://api.siliconflow.cn/v1"),
			AI_MODEL: bindings.text("deepseek-ai/DeepSeek-V4.1-Flash"),
			AI_MODEL_ALLOWLIST: bindings.text("deepseek-ai/DeepSeek-V4.1-Flash"),
			AI_MAX_STEPS: bindings.text("8"),
			AI_MAX_OUTPUT_TOKENS: bindings.text("2048"),
			// @feature:ai:end
			APP_WEB_URL: bindings.text("https://react-hono-web.poco-ai.workers.dev"),
			TRUSTED_ORIGINS: bindings.text(
				"https://react-hono-web.poco-ai.workers.dev",
			),
			BETTER_AUTH_URL: bindings.text(
				"https://react-hono-api.poco-ai.workers.dev",
			),
			PUBLIC_API_URL: bindings.text(
				"https://react-hono-api.poco-ai.workers.dev",
			),
			// @feature:mcp:start
			MCP_ENABLED: bindings.text("true"),
			MCP_RESOURCE: bindings.text(
				"https://react-hono-api.poco-ai.workers.dev/mcp",
			),
			MCP_LOGIN_PAGE: bindings.text(
				"https://react-hono-web.poco-ai.workers.dev/login",
			),
			MCP_CONSENT_PAGE: bindings.text(
				"https://react-hono-web.poco-ai.workers.dev/consent",
			),
			MCP_DCR_ENABLED: bindings.text("false"),
			// @feature:mcp:end
			// @feature:attachments:start
			S3_ENDPOINT: bindings.text(
				"https://e3299b6523b3e90e23ce76f0004eda78.r2.cloudflarestorage.com",
			),
			S3_REGION: bindings.text("auto"),
			S3_BUCKET: bindings.text("react-hono-attachments"),
			// @feature:attachments:end
		},
	},
});
