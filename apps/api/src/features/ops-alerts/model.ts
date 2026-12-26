export const rules = ["security", "posthog", "delivery", "digest"] as const;
export {
	OPS_CHANNELS as channels,
	type OpsChannel as Channel,
} from "../../core/lib/ports/ops";
export const alertActions = ["claim", "silence", "verify", "resolve"] as const;
export const alertStates = [
	"open",
	"claimed",
	"verifying",
	"resolved",
] as const;
export const messageKinds = [
	"initial",
	"escalation",
	"recovery",
	"test",
] as const;
export const deliveryStates = [
	"pending",
	"sending",
	"accepted",
	"retry",
	"failed",
	"unknown",
	"canceled",
] as const;

export type Rule = (typeof rules)[number];
export type AlertAction = (typeof alertActions)[number];

export type AlertState = (typeof alertStates)[number];
export type Digest = { day: string; users: number; orgs: number; open: number };
