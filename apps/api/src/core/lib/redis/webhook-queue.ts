import { handleWebhookQueue } from "../../../queue";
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
const VISIBILITY_MS = 30_000;

type QueuedWebhook = {
	deliveryId: string;
	attempts: number;
	claimedAt?: number;
};

const encode = (job: QueuedWebhook) => JSON.stringify(job);

const decode = (raw: string): QueuedWebhook | null => {
	try {
		const parsed = JSON.parse(raw) as QueuedWebhook;
		if (!parsed?.deliveryId || !parsed.attempts) return null;
		return parsed;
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
	if not ok or type(job) ~= 'table' or not job.deliveryId or not job.attempts then return '' end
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

const requeueStale = async (redis: RedisLike) => {
	const processing = await redis.hgetall(PROCESSING_KEY);
	const now = Date.now();
	for (const [receipt, raw] of Object.entries(processing)) {
		const job = decode(raw);
		if (!job || now - (job.claimedAt ?? 0) < VISIBILITY_MS) continue;
		// The interrupted consumer may already have recorded this attempt in SQL.
		const attempts = Math.min(job.attempts + 1, WEBHOOK_MAX_ATTEMPTS);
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
			Date.now() + WEBHOOK_RETRY_DELAY_MS,
			encode({ deliveryId: job.deliveryId, attempts: job.attempts + 1 }),
		);
	} else {
		await redis.hdel(PROCESSING_KEY, receipt);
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
		const raw = await redis.eval(
			CLAIM_READY,
			2,
			READY_KEY,
			PROCESSING_KEY,
			receipt,
			Date.now(),
		);
		if (typeof raw !== "string") break;
		const job = decode(raw);
		if (job) await handleOne(redis, deliveries, receipt, job);
		processed += 1;
	}
	return processed;
};

export const startWebhookLoop = (
	redis: RedisLike,
	deliveries: WebhookDeliveryQueueTarget,
	intervalMs = 500,
) => {
	let stopping = false;
	let activeDrain: Promise<void> | undefined;
	const tick = async () => {
		try {
			await drainWebhookQueue(redis, deliveries, {
				shouldStop: () => stopping,
			});
		} catch (error) {
			console.error("[webhook] redis consumer failed:", error);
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
		await activeDrain;
	};
};
