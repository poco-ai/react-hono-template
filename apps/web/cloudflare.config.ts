import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "react-hono-web",
		compatibilityDate: "2026-09-26",
		assets: {
			notFoundHandling: "single-page-application",
		},
	},
});
