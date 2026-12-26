export const OPS_CHANNELS = ["feishu", "wecom", "telegram", "discord"] as const;
export type OpsChannel = (typeof OPS_CHANNELS)[number];
export type OpsCredential = {
	url?: string;
	secret?: string;
	token?: string;
	chatId?: string;
};

/** Undefined means unmanaged. Null disables delivery, including env fallback. */
export type OpsChannelResolver = {
	resolveChannel(
		channel: OpsChannel,
	): Promise<OpsCredential | null | undefined>;
};
