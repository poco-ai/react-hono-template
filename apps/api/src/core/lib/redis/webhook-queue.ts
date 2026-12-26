import { handleWebhookQueue } from "../../../queue";
import { logger } from "../logger";
import {
	WEBHOOK_MAX_ATTEMPTS,
	WEBHOOK_RETRY_DELAY_MS,
	type WebhookDeliveryQueueTarget,
	type WebhookJobQueue,
} from "../ports/webhooks";
import type { RedisLike } from "./client";

const READY_KEY = "webhook:ready";
const DELAYED_KEY = "webhook:delayed";
const PROCESSING_KEY = "webhook:processing";
const DLQ_KEY = "webhook:dlq";
const DLQ_MAX_ENTRIES = 1_000;
const VISIBILITY_MS = 30_000;
const STALE_CHECK_INTERVAL_MS = 10_000;
const MAX_RETRY_BACKOFF_MS = 5 * 60_000;

const lastStaleCheck = new WeakMap<RedisLike, number>();

const pushDlq = async (redis: RedisLike, reason: string, raw: string) => {
	logger.warn("moving webhook job to DLQ", { component: "webhook", reason });
	await redis.lpush(
		DLQ_KEY,
		JSON.stringify({ reason, raw, failedAt: new Date().toISOString() }),
	);
	await redis.ltrim(DLQ_KEY, 0, DLQ_MAX_ENTRIES - 1);
};

const nextRetryDelayMs = (attempts: number): number => {
	const base = Math.min(
		MAX_RETRY_BACKOFF_MS,
		WEBHOOK_RETRY_DELAY_MS * 2 ** Math.max(0, attempts - 1),
	);
	const jitter = Math.floor(Math.random() * Math.min(1000, base * 0.25));
	return base + jitter;
};

type QueuedWebhook = {
	deliveryId: string;
	attempts: number;
	claimedAt?: number;
};

const encode = (job: QueuedWebhook) => JSON.stringify(job);

const decode = (raw: string): QueuedWebhook | null => {
	try {
		const parsed = JSON.parse(raw) as Partial<QueuedWebhook>;
		if (
			typeof parsed?.deliveryId !== "string" ||
			parsed.deliveryId.length === 0 ||
			typeof parsed.attempts !== "number" ||
			!Number.isInteger(parsed.attempts) ||
			parsed.attempts < 1
		) {
			return null;
		}
		return parsed as QueuedWebhook;
	} catch {
		return null;
	}
};

export const createRedisWebhookQueue = (redis: RedisLike): WebhookJobQueue => ({
	send: async (message) => {
		await redis.lpush(
			READY_KEY,
			encode({ deliveryId: message.deliveryId, attempts: 1 }),
		);
	},
});

// Keep the existing ready/delayed/processing formats so queued work survives upgrades.
// A separate receipt per claim prevents a late acknowledgment releasing a newer lease.
const CLAIM_READY = `
	local raw = redis.call('RPOP', KEYS[1])
	if not raw then return false end
	local ok, job = pcall(cjson.decode, raw)
	if not ok or type(job) ~= 'table' or type(job.deliveryId) ~= 'string' or job.deliveryId == '' or type(job.attempts) ~= 'number' or job.attempts < 1 or math.floor(job.attempts) ~= job.attempts then
		local dlqEntry = cjson.encode({ reason = 'malformed', raw = raw, failedAt = ARGV[3] })
		redis.call('LPUSH', KEYS[3], dlqEntry)
		redis.call('LTRIM', KEYS[3], 0, tonumber(ARGV[4]))
		return { 'malformed', raw }
	end
	job.claimedAt = tonumber(ARGV[2])
	redis.call('HSET', KEYS[2], ARGV[1], cjson.encode(job))
	return raw
`;

const PROMOTE_DUE = `
	local jobs = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
	for _, raw in ipairs(jobs) do
		redis.call('LPUSH', KEYS[2], raw)
		redis.call('ZREM', KEYS[1], raw)
	end
`;

const RECLAIM = `
	if redis.call('HGET', KEYS[1], ARGV[1]) == ARGV[2] then
		redis.call('LPUSH', KEYS[2], ARGV[3])
		redis.call('HDEL', KEYS[1], ARGV[1])
	end
`;

const RETRY = `
	if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then
		redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3])
		redis.call('HDEL', KEYS[1], ARGV[1])
	end
`;

const requeueStale = async (redis: RedisLike, force = false) => {
	const now = Date.now();
	if (
		!force &&
		now - (lastStaleCheck.get(redis) ?? 0) < STALE_CHECK_INTERVAL_MS
	) {
		return;
	}
	lastStaleCheck.set(redis, now);
	const processing = await redis.hgetall(PROCESSING_KEY);
	for (const [receipt, raw] of Object.entries(processing)) {
		const job = decode(raw);
		if (!job) {
			await redis.hdel(PROCESSING_KEY, receipt);
			await pushDlq(redis, "malformed", raw);
			continue;
		}
		if (now - (job.claimedAt ?? 0) < VISIBILITY_MS) continue;
		if (job.attempts >= WEBHOOK_MAX_ATTEMPTS) {
			await redis.hdel(PROCESSING_KEY, receipt);
			await pushDlq(redis, "max_attempts_exceeded", raw);
			continue;
		}
		// The interrupted consumer may already have recorded this attempt in SQL.
		const attempts = job.attempts + 1;
		await redis.eval(
			RECLAIM,
			2,
			PROCESSING_KEY,
			READY_KEY,
			receipt,
			raw,
			encode({ deliveryId: job.deliveryId, attempts }),
		);
	}
};

const handleOne = async (
	redis: RedisLike,
	deliveries: WebhookDeliveryQueueTarget,
	receipt: string,
	job: QueuedWebhook,
) => {
	let retry = false;
	await handleWebhookQueue(
		{
			messages: [
				{
					body: { deliveryId: job.deliveryId },
					attempts: job.attempts,
					ack: () => {},
					retry: () => {
						retry = true;
					},
				},
			],
		},
		deliveries,
	);
	if (retry && job.attempts < WEBHOOK_MAX_ATTEMPTS) {
		await redis.eval(
			RETRY,
			2,
			PROCESSING_KEY,
			DELAYED_KEY,
			receipt,
			Date.now() + nextRetryDelayMs(job.attempts),
			encode({ deliveryId: job.deliveryId, attempts: job.attempts + 1 }),
		);
	} else {
		await redis.hdel(PROCESSING_KEY, receipt);
		if (retry) {
			await pushDlq(redis, "max_attempts_exceeded", encode(job));
		}
	}
};

/** Pulls ready jobs and promotes delayed retries. */
export const drainWebhookQueue = async (
	redis: RedisLike,
	deliveries: WebhookDeliveryQueueTarget,
	options?: { max?: number; shouldStop?: () => boolean },
) => {
	const max = options?.max ?? 10;
	await redis.eval(PROMOTE_DUE, 2, DELAYED_KEY, READY_KEY, Date.now(), max);
	await requeueStale(redis);
	let processed = 0;
	while (processed < max && !options?.shouldStop?.()) {
		const receipt = crypto.randomUUID();
		const claimed = await redis.eval(
			CLAIM_READY,
			3,
			READY_KEY,
			PROCESSING_KEY,
			DLQ_KEY,
			receipt,
			Date.now(),
			new Date().toISOString(),
			DLQ_MAX_ENTRIES - 1,
		);
		if (Array.isArray(claimed) && claimed[0] === "malformed") {
			logger.warn("moving webhook job to DLQ", {
				component: "webhook",
				reason: "malformed",
			});
			processed += 1;
			continue;
		}
		if (typeof claimed !== "string") break;
		const job = decode(claimed);
		if (!job) {
			await redis.hdel(PROCESSING_KEY, receipt);
			await pushDlq(redis, "malformed", claimed);
			processed += 1;
			continue;
		}
		await handleOne(redis, deliveries, receipt, job);
		processed += 1;
	}
	return processed;
};

export const startWebhookLoop = (
	redis: RedisLike,
	deliveries: WebhookDeliveryQueueTarget,
	intervalMs = 500,
	shutdownTimeoutMs = 10_000,
) => {
	let stopping = false;
	let activeDrain: Promise<void> | undefined;
	const tick = async () => {
		try {
			await drainWebhookQueue(redis, deliveries, {
				shouldStop: () => stopping,
			});
		} catch (error) {
			logger.error("redis webhook consumer failed", {
				component: "webhook",
				err: error,
			});
		}
	};
	const timer = setInterval(() => {
		// A drained batch may include several slow HTTP deliveries. Do not
		// start a second consumer every time the poll interval elapses.
		if (stopping || activeDrain) return;
		activeDrain = tick().finally(() => {
			activeDrain = undefined;
		});
	}, intervalMs);
	return async () => {
		stopping = true;
		clearInterval(timer);
		if (!activeDrain) return;
		let deadline: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				activeDrain,
				new Promise<void>((resolve) => {
					deadline = setTimeout(resolve, shutdownTimeoutMs);
				}),
			]);
		} finally {
			if (deadline !== undefined) clearTimeout(deadline);
		}
	};
};
