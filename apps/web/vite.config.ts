import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
	plugins: [
		tanstackRouter({ target: "react", autoCodeSplitting: true }),
		react(),
		tailwindcss(),
	],
	resolve: {
		alias: {
			"@": path.resolve(import.meta.dirname, "./src"),
		},
	},
	build: {
		rolldownOptions: {
			output: {
				codeSplitting: {
					groups: [
						{
							name: "vendor-react",
							test: /\/node_modules\/(?:react|react-dom|scheduler)\//,
						},
						{
							name: "vendor-tanstack",
							test: /\/node_modules\/@tanstack\//,
						},
						{
							name: "vendor-base-ui",
							test: /\/node_modules\/@base-ui\//,
						},
						{
							name: "vendor-auth",
							test: /\/node_modules\/(?:better-auth|@better-auth-ui)\//,
						},
						{
							name: "vendor-i18n",
							test: /\/node_modules\/(?:i18next|react-i18next)\//,
						},
						{
							name: "vendor-zod",
							test: /\/node_modules\/zod\//,
						},
						{
							name: "vendor-ai",
							test: /\/node_modules\/(?:ai|@ai-sdk)\//,
						},
						{
							name: "vendor-dnd",
							test: /\/node_modules\/@dnd-kit\//,
						},
						{
							name: "vendor-icons",
							test: /\/node_modules\/lucide-react\//,
						},
					],
				},
			},
		},
	},
	server: {
		proxy: {
			// Exact "/api/" prefix only, so SPA routes like /api-docs are not proxied.
			"/api/": "http://localhost:8787",
		},
	},
});
