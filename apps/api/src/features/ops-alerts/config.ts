import { isValidChannel } from "../../core/lib/ops-channels";
import type {
	OpsChannelResolver,
	OpsCredential,
} from "../../core/lib/ports/ops";
import type { OpsAlertsEnvConfigPort } from "../../core/lib/ports/platform";
import type { Channel } from "./model";

function reportZone(name: string) {
	try {
		return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions()
			.timeZone;
	} catch {
		// A bad schedule setting must not block delivery and security checks.
		return "UTC";
	}
}

export function createAlertConfig(
	env: OpsAlertsEnvConfigPort,
	settings?: OpsChannelResolver,
) {
	const credentials: Record<Channel, OpsCredential> = {
		feishu: {
			url: env.OPS_ALERTS_FEISHU_URL,
			secret: env.OPS_ALERTS_FEISHU_SECRET,
		},
		wecom: { url: env.OPS_ALERTS_WECOM_URL },
		telegram: {
			token: env.OPS_ALERTS_TELEGRAM_TOKEN,
			chatId: env.OPS_ALERTS_TELEGRAM_CHAT_ID,
		},
		discord: { url: env.OPS_ALERTS_DISCORD_URL },
	};
	const enabled = env.OPS_ALERTS_ENABLED === "true";
	const token = env.OPS_ALERTS_POSTHOG_TOKEN ?? "";
	const ids = (env.OPS_ALERTS_POSTHOG_IDS ?? "")
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);
	const environment = env.OPS_ALERTS_ENV?.trim() || "default";
	const timeZone = reportZone(env.OPS_ALERTS_TIMEZONE?.trim() || "UTC");
	return {
		environment,
		enabled,
		timeZone,
		posthog:
			enabled && token.length >= 32 && ids.length ? { token, ids } : null,
		resolve: async (channel: Channel) => {
			if (!enabled) return null;
			const managed = await settings?.resolveChannel(channel).catch(() => null);
			const config = managed === undefined ? credentials[channel] : managed;
			return config && isValidChannel(channel, config) ? config : null;
		},
	};
}

export type AlertConfig = ReturnType<typeof createAlertConfig>;

/** Compute local half-open day boundaries even across daylight-saving changes. */
export function digestPeriod(now: Date, timeZone: string) {
	const clock = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	});
	const local = (instant: Date) => {
		const parts = Object.fromEntries(
			clock
				.formatToParts(instant)
				.map((part) => [part.type, Number(part.value)]),
		);
		return Date.UTC(
			parts.year,
			parts.month - 1,
			parts.day,
			parts.hour,
			parts.minute,
			parts.second,
		);
	};
	const dayMs = 86_400_000;
	const wall = local(now);
	const today = Math.floor(wall / dayMs) * dayMs;
	if (wall - today < (9 * 60 + 15) * 60_000) return null;
	const midnight = (day: number) => {
		const guess = day + (day - local(new Date(day)));
		return new Date(guess + (day - local(new Date(guess))));
	};
	return {
		day: new Date(today - dayMs).toISOString().slice(0, 10),
		from: midnight(today - dayMs),
		to: midnight(today),
	};
}
