const growth = {
	title: "Growth",
	dashboard: "Open PostHog",
	check: "Test connection",
	captureOn: "Capture enabled",
	captureOff: "Capture off",
	updated: "Last read {{date}}",
	range: "{{from}} – {{to}} · UTC",
	probe: "{{result}} · {{ms}} ms",
	days: "{{count}} days",
	activation: "Activation rate",
	retention: "Week 2 retention",
	signups: "Signups",
	joined: "Entered an organization",
	activated: "First issue created",
	sources: "Source breakdown",
	source: "Source",
	noData: "No complete cohorts yet",
	channels: {
		all: "All sources",
		email: "Email signup",
		oauth: "OAuth signup",
		blog: "Blog",
		organic: "Organic",
		paid: "Paid",
		referral: "Referral",
		unknown: "Unknown",
	},
	status: {
		ready: "Connection verified",
		stale: "PostHog is unavailable. Showing the last successful report.",
		unconfigured: "PostHog report not configured",
		invalid:
			"Check your region, numeric project ID and dedicated read credential.",
		denied: "Access denied. Check the project and endpoint:read scope.",
		missing: "The project or ops_growth_v1 endpoint was not found.",
		limited: "Please wait before testing again.",
		offline: "Cannot reach PostHog. Check the region and network.",
		malformed:
			"The response did not match the growth report schema. Check the endpoint query.",
	},
};

export default growth;
