import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflare } from "@cloudflare/vite-plugin";
import { bindings } from "cf/config";
import { defineConfig } from "vite";

// Miniflare only resolves declared secrets. Register local variable names during
// development and let the plugin load the values, keeping builds free of them.
export default defineConfig(({ command, mode, isPreview }) => ({
	plugins: [
		cloudflare({
			config(config) {
				if (command !== "serve" || isPreview) return config;
				const file = [`.dev.vars.${mode}`, ".dev.vars"].find(existsSync);
				if (!file) return config;
				const env = { ...config.worker.env };
				for (const key of Object.keys(parseEnv(readFileSync(file, "utf8")))) {
					if (!env[key] || env[key].type === "text")
						env[key] = bindings.secret();
				}
				return { ...config, worker: { ...config.worker, env } };
			},
		}),
	],
	server: { port: 8787, strictPort: true },
}));
