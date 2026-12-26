import {
	ApiError,
	ApiErrorCode,
	isAllowedWebhookUrl,
	isIpLiteral,
	isPrivateOrBlockedHost,
} from "@workspace/shared";
import type { BackgroundFn } from "../../../core/lib/background";
import { logger } from "../../../core/lib/logger";
import type { CleanupHandler } from "../../../core/lib/ports/cleanup";
import {
	ABANDONED_DELIVERY_AGE_MS,
	ABANDONED_DELIVERY_ERROR,
	type WebhookJobQueue,
} from "../../../core/lib/ports/webhooks";
import type { WebhookDao } from "../dao/webhook.dao";
import type { WebhookDeliveryDao } from "../dao/webhook-delivery.dao";
import type { WebhookDeliveryDto } from "../dto/webhook.dto";
import {
	signLegacyPayload,
	signStandardWebhook,
} from "../lib/webhook-signature";

export {
	ABANDONED_DELIVERY_AGE_MS,
	ABANDONED_DELIVERY_ERROR,
	WEBHOOK_MAX_ATTEMPTS,
	WEBHOOK_RETRY_DELAY_MS,
	type WebhookJobQueue,
} from "../../../core/lib/ports/webhooks";

const WEBHOOK_TIMEOUT_MS = 5_000;
const WEBHOOK_DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const WEBHOOK_DELIVERY_CLEANUP_LIMIT = 500;

/**
 * Periodic cleanup contribution of the webhooks feature: fails abandoned
 * deliveries so queue retries cannot resurrect them later, and prunes old logs.
 */
export const createWebhookCleanupHandler =
	(
		deliveryDao: Pick<WebhookDeliveryDao, "failAbandoned"> & {
			deleteOlderThan?: WebhookDeliveryDao["deleteOlderThan"];
		},
	): CleanupHandler =>
	async (now) => {
		const failedDeliveries = await deliveryDao.failAbandoned(
			new Date(now.getTime() - ABANDONED_DELIVERY_AGE_MS),
			now,
			ABANDONED_DELIVERY_ERROR,
		);
		const deletedDeliveries = deliveryDao.deleteOlderThan
			? await deliveryDao.deleteOlderThan(
					new Date(now.getTime() - WEBHOOK_DELIVERY_RETENTION_MS),
					WEBHOOK_DELIVERY_CLEANUP_LIMIT,
				)
			: 0;
		return { failedDeliveries, deletedDeliveries };
	};

export type WebhookTarget = {
	id: string;
	url: string;
	secret: string;
};

export type QueuedDeliveryOutcome =
	| "success"
	| "failed"
	| "failed_terminal"
	| "missing"
	| "duplicate";

type AttemptResult = {
	success: boolean;
	retryable: boolean;
	responseStatus: number | null;
	lastError: string | null;
};

export type WebhookHostResolver = (hostname: string) => Promise<string[]>;

const isRetryableHttpStatus = (status: number): boolean =>
	status === 408 || status === 429 || status >= 500;

const classifyFetchError = (err: unknown): string => {
	if (err instanceof Error) {
		if (err.name === "TimeoutError" || err.name === "AbortError") {
			return "Request timed out";
		}
	}
	return "Network request failed";
};

const postWebhook = async (
	deliveryId: string,
	url: string,
	secret: string,
	event: string,
	payload: string,
	options: {
		allowLoopback?: boolean;
		resolveHost?: WebhookHostResolver;
	} = {},
): Promise<AttemptResult> => {
	let responseStatus: number | null = null;
	let lastError: string | null = null;
	let retryable = false;
	const timestamp = Math.floor(Date.now() / 1000);
	try {
		if (!isAllowedWebhookUrl(url, { allowLoopback: options.allowLoopback })) {
			return {
				success: false,
				retryable: false,
				responseStatus: null,
				lastError: "Blocked by egress policy",
			};
		}
		if (options.resolveHost) {
			const parsed = new URL(url);
			const hostname = parsed.hostname
				.replace(/^\[|\]$/g, "")
				.replace(/\.+$/, "");
			// Skip DNS lookup for literal IPv4/IPv6 addresses (already checked above).
			if (!isIpLiteral(hostname)) {
				const addresses = await options.resolveHost(hostname);
				if (addresses.length === 0) {
					return {
						success: false,
						retryable: true,
						responseStatus: null,
						lastError: "DNS lookup failed",
					};
				}
				const skipLoopbackDns =
					Boolean(options.allowLoopback) && hostname === "localhost";
				if (
					!skipLoopbackDns &&
					addresses.some((addr) => isPrivateOrBlockedHost(addr))
				) {
					return {
						success: false,
						retryable: false,
						responseStatus: null,
						lastError: "Blocked by egress policy",
					};
				}
			}
		}
		const [legacySignature, standardSignature] = await Promise.all([
			signLegacyPayload(payload, secret),
			signStandardWebhook({ id: deliveryId, timestamp, payload, secret }),
		]);
		const response = await fetch(url, {
			method: "POST",
			redirect: "manual",
			headers: {
				"content-type": "application/json",
				"x-webhook-event": event,
				"x-webhook-delivery": deliveryId,
				"x-webhook-signature": legacySignature,
				"webhook-id": deliveryId,
				"webhook-timestamp": String(timestamp),
				"webhook-signature": standardSignature,
			},
			body: payload,
			signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
		});
		try {
			responseStatus = response.status;
			if (responseStatus < 200 || responseStatus >= 300) {
				lastError = `HTTP ${responseStatus}`;
				retryable = isRetryableHttpStatus(responseStatus);
			}
		} finally {
			await response.body?.cancel().catch(() => {});
		}
	} catch (err) {
		lastError = classifyFetchError(err);
		retryable = true;
	}
	const success =
		responseStatus !== null && responseStatus >= 200 && responseStatus < 300;
	return { success, retryable, responseStatus, lastError };
};

export type { WebhookDispatcher } from "../../../core/lib/ports/webhook-dispatcher";

export const createWebhookDeliveryService = ({
	webhookDao,
	deliveryDao,
	queue = null,
	allowLoopback = false,
	resolveHost,
}: {
	webhookDao: WebhookDao;
	deliveryDao: WebhookDeliveryDao;
	queue?: WebhookJobQueue | null;
	allowLoopback?: boolean;
	resolveHost?: WebhookHostResolver;
}) => {
	/**
	 * One HTTP attempt for the queue-less path. Retries belong to Queues so a
	 * slow endpoint cannot stack in-request sleeps on top of queue retries.
	 */
	const deliverOnce = async (
		deliveryId: string,
		url: string,
		secret: string,
		event: string,
		payload: string,
	) => {
		const attemptToken = crypto.randomUUID();
		// The queue send may have committed even though it threw; claiming here
		// makes the in-process fallback and the consumer mutually exclusive.
		if (!(await deliveryDao.claimAttempt(deliveryId, 1, attemptToken))) {
			return;
		}
		const result = await postWebhook(deliveryId, url, secret, event, payload, {
			allowLoopback,
			resolveHost,
		});
		await deliveryDao.recordAttempt(deliveryId, {
			attempts: 1,
			attemptToken,
			status: result.success ? "success" : "failed",
			responseStatus: result.responseStatus,
			lastError: result.lastError,
			lastAttemptAt: new Date(),
		});
	};

	const runInBackground = (
		fn: () => Promise<void>,
		background?: BackgroundFn,
	) => {
		if (background) {
			background(fn);
			return;
		}
		fn().catch((err) =>
			logger.error("webhook delivery failed", { component: "webhook", err }),
		);
	};

	const scheduleDelivery = async (
		deliveryId: string,
		target: { url: string; secret: string; event: string; payload: string },
		background?: BackgroundFn,
	) => {
		if (queue) {
			try {
				await queue.send({ deliveryId });
				return;
			} catch (err) {
				logger.error("webhook queue send failed, delivering in-process", {
					component: "webhook",
					deliveryId,
					err,
				});
			}
		}
		runInBackground(
			() =>
				deliverOnce(
					deliveryId,
					target.url,
					target.secret,
					target.event,
					target.payload,
				),
			background,
		);
	};

	const enqueue = async (
		hook: WebhookTarget,
		orgId: string,
		event: string,
		data: unknown,
		background?: BackgroundFn,
	) => {
		const deliveryId = crypto.randomUUID();
		const payload = JSON.stringify({
			id: deliveryId,
			event,
			orgId,
			createdAt: new Date().toISOString(),
			data,
		});
		await deliveryDao.create({
			id: deliveryId,
			orgId,
			webhookId: hook.id,
			event,
			payload,
			status: "pending",
		});
		await scheduleDelivery(
			deliveryId,
			{ url: hook.url, secret: hook.secret, event, payload },
			background,
		);
	};

	return {
		/** Creates the delivery row, then queues it or falls back to in-process delivery. */
		enqueue,

		/** Resets a stored delivery and schedules it again with its original payload. */
		redeliver: async (
			orgId: string,
			delivery: WebhookDeliveryDto,
			hook: WebhookTarget,
			background?: BackgroundFn,
		) => {
			const reset = await deliveryDao.resetForRedelivery(orgId, delivery.id);
			if (!reset) {
				throw new ApiError(
					ApiErrorCode.CONFLICT,
					"Webhook delivery attempt is currently in flight",
				);
			}
			await scheduleDelivery(
				delivery.id,
				{
					url: hook.url,
					secret: hook.secret,
					event: delivery.event,
					payload: delivery.payload,
				},
				background,
			);
		},

		/**
		 * Best-effort fan-out: the business write is already committed, so a
		 * delivery-record or queue failure must never turn it into a 500 (which
		 * would make clients retry and duplicate the write).
		 */
		dispatch: async (
			orgId: string,
			event: string,
			data: unknown,
			background?: BackgroundFn,
		) => {
			try {
				const hooks = await webhookDao.listByOrgAndEvent(orgId, event, true);
				for (const hook of hooks) {
					try {
						await enqueue(hook, orgId, event, data, background);
					} catch (err) {
						logger.error("webhook enqueue failed", {
							component: "webhook",
							orgId,
							event,
							hookId: hook.id,
							err,
						});
					}
				}
			} catch (err) {
				logger.error("webhook subscriber lookup failed", {
					component: "webhook",
					orgId,
					event,
					err,
				});
			}
		},

		/** One HTTP attempt for a queued delivery. Does not retry inside the call. */
		deliverFromQueue: async (
			deliveryId: string,
			attempts: number,
		): Promise<QueuedDeliveryOutcome> => {
			const delivery = await deliveryDao.findByIdUnscoped(deliveryId);
			if (!delivery) {
				return "missing";
			}
			const hook = await webhookDao.findById(
				delivery.orgId,
				delivery.webhookId,
			);
			if (!hook || (!hook.active && delivery.event !== "ping")) {
				return "missing";
			}
			// At-least-once delivery: claim this attempt atomically before the
			// POST. A message re-delivered after an ack was lost, or a duplicate
			// of an already-successful delivery, loses the claim and is acked
			// without contacting the customer endpoint again.
			const attemptToken = crypto.randomUUID();
			const claimed = await deliveryDao.claimAttempt(
				delivery.id,
				attempts,
				attemptToken,
			);
			if (!claimed) {
				return "duplicate";
			}
			const result = await postWebhook(
				delivery.id,
				hook.url,
				hook.secret,
				delivery.event,
				delivery.payload,
				{ allowLoopback, resolveHost },
			);
			await deliveryDao.recordAttempt(delivery.id, {
				attempts,
				attemptToken,
				status: result.success ? "success" : "failed",
				responseStatus: result.responseStatus,
				lastError: result.lastError,
				lastAttemptAt: new Date(),
			});
			if (result.success) return "success";
			return result.retryable ? "failed" : "failed_terminal";
		},
	};
};

export type WebhookDeliveryService = ReturnType<
	typeof createWebhookDeliveryService
>;
