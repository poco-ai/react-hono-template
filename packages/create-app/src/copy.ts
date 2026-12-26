import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	globSync,
	lstatSync,
	mkdirSync,
	realpathSync,
} from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "./manifest";

// An unpacked source release has no Git index. Only its declared project inputs ship.
const RELEASE_FILES = [
	"{.dockerignore,.gitignore,.nvmrc,README.md,AGENTS.md,SECURITY.md,biome.json,bun.lock,docker-compose.yml,package.json,tsconfig.base.json,turbo.json}",
	".agents/skills/**/*.md",
	".github/dependabot.yml",
	".github/workflows/*.yml",
	".husky/pre-commit",
	"deploy/Caddyfile",
	"docs/*.md",
	"apps/api/{.dev.vars.example,env.server.example,env.sqlite.example,.gitignore,Dockerfile,README.md,cloudflare.config.ts,drizzle.config.ts,drizzle.config.pg.ts,package.json,r2-cors.json,tsconfig.json,vite.config.ts}",
	"apps/web/{.env.example,index.html,README.md,cloudflare.config.ts,package.json,components.json,turbo.json,tsconfig*.json,vite.config.ts}",
	"packages/{ui,shared}/{package,tsconfig*,components}.json",
	"apps/{api,web}/{src,tests,scripts}/**/*.{ts,tsx,css,svg,json}",
	"packages/{ui,shared}/{src,tests}/**/*.{ts,tsx,css,svg,json}",
	"apps/web/public/**/*.{svg,png,ico,webp,woff,woff2}",
	"apps/web/public/_headers",
	"apps/api/{drizzle,drizzle-pg}/*/{migration.sql,snapshot.json}",
	"apps/api/{drizzle,drizzle-pg}/fts/*.sql",
];

export function copyTemplate(outDir: string, root = REPO_ROOT): number {
	const files = existsSync(path.join(root, ".git"))
		? execFileSync("git", ["ls-files", "-z", "--cached"], {
				cwd: root,
				encoding: "utf8",
			})
				.split("\0")
				.filter(Boolean)
		: globSync(RELEASE_FILES, { cwd: root });
	const realRoot = realpathSync.native(root);
	let count = 0;
	for (const rawRelative of files) {
		const relative = rawRelative.replaceAll("\\", "/");
		if (/^(?:packages\/create-app|presets|audits)(?:\/|$)/.test(relative))
			continue;
		// A developer's local registry configuration can hold credentials.
		if (
			path.basename(relative) === ".npmrc" ||
			(/(?:^|\/)(?:\.env|\.dev\.vars)(?:\.|$)/.test(relative) &&
				!relative.endsWith(".example"))
		)
			continue;
		const input = path.join(root, relative);
		const stat = lstatSync(input, { throwIfNoEntry: false });
		if (!stat) continue; // A tracked file deleted in the working tree.
		if (
			!stat.isFile() ||
			!realpathSync.native(input).startsWith(realRoot + path.sep)
		) {
			throw new Error(
				`template entry must be a regular file in the source tree: ${relative}`,
			);
		}
		const output = path.join(outDir, relative);
		mkdirSync(path.dirname(output), { recursive: true });
		copyFileSync(input, output);
		count++;
	}
	return count;
}
