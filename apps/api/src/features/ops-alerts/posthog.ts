import { z } from "zod";
import { sha256Hex } from "../../core/lib/crypto";

// Consume only the PostHog Alerts v2 envelope. Do not trust titles, URLs,
// free-form message text, or include PostHog payloads in logs/audit records.
const key = z.string().trim().min(1).max(160);
const payload = z.object({
	version: z.literal(2),
	event: z.enum(["firing", "error", "updated"]),
	config: z.object({ id: key }),
	incidents: z
		.array(
			z.object({
				fingerprint: key,
				grouping_key: z.string().max(200).nullable().optional(),
			}),
		)
		.max(24),
});

export async function parseSignal(body: unknown, allowed: string[]) {
	const parsed = payload.safeParse(body);
	if (!parsed.success || !allowed.includes(parsed.data.config.id)) return null;
	const { incidents, config, event } = parsed.data;
	const identities = incidents.length
		? incidents.map((item) => [item.grouping_key, item.fingerprint])
		: [[event]];
	return Promise.all(
		identities.map(async (identity) => ({
			key: await sha256Hex(
				JSON.stringify([config.id, event === "error", identity]),
			),
			event,
			configId: config.id,
		})),
	);
}
