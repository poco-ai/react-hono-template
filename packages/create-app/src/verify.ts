import path from "node:path";
import { runOrThrow } from "./db-baseline";
import { log } from "./log";

type VerifyStep = {
	label: string;
	cwd: string;
	command: string;
	args: string[];
};

export type VerifyOptions = {
	skipInstall?: boolean;
	skipViteBuild?: boolean;
};

export function verifyOutput(
	outDir: string,
	options: VerifyOptions = {},
): void {
	const steps: VerifyStep[] = [
		...(options.skipInstall
			? []
			: [
					{
						label: "bun install",
						cwd: outDir,
						command: "bun",
						args: ["install"],
					},
				]),
		{
			label: "bun run check",
			cwd: outDir,
			command: "bun",
			args: ["run", "check"],
		},
		{
			label: "bun run typecheck",
			cwd: outDir,
			command: "bun",
			args: ["run", "typecheck"],
		},
		...(options.skipViteBuild
			? [
					{
						label: "check built web CSS",
						cwd: path.join(outDir, "apps/web"),
						command: "bun",
						args: ["scripts/check-built-css.ts"],
					},
				]
			: [
					{
						label: "bun run build",
						cwd: outDir,
						command: "bun",
						args: ["run", "build"],
					},
				]),
		{
			label: "bun run test",
			cwd: outDir,
			command: "bun",
			args: ["run", "test"],
		},
	];

	for (const step of steps) {
		log.step(`verify: ${step.label}`);
		const started = Date.now();
		const result = runOrThrow(
			step.command,
			step.args,
			step.cwd,
			`verify step "${step.label}"`,
		);
		const seconds = ((Date.now() - started) / 1000).toFixed(1);
		log.info(`${step.label} passed in ${seconds}s`);
		if (result.stdout.trim()) {
			const tail = result.stdout.trim().split("\n").slice(-3).join("\n");
			log.info(tail);
		}
	}
}
