import path from "node:path";
import { type CliOptions, packageVersion, parseCli } from "./cli";
import { generate } from "./generate";
import { log } from "./log";
import { resolveSelection, type SelectionInput } from "./manifest";
import { assertSafeOutDir } from "./output";
import {
	buildSummary,
	clackUi,
	collectMissingInput,
	type PromptUi,
} from "./prompt";
import {
	DEFAULT_RUNTIME,
	type RuntimeProfile,
	runtimeNextSteps,
} from "./runtime";

/** Interactive when the flags left something unanswered and stdin is a TTY. */
function isInteractive(options: CliOptions): boolean {
	if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
		return false;
	}
	const hasDir = options.dir !== undefined || options.out !== undefined;
	return (
		!hasDir || (options.preset === undefined && options.features === undefined)
	);
}

/** `[dir]` and `--out` are alternative spellings; only one may be given. */
function resolveOutDir(
	dir: string | undefined,
	out: string | undefined,
): string {
	if (dir !== undefined && out !== undefined) {
		if (path.resolve(dir) !== path.resolve(out)) {
			throw new Error(
				`conflicting output directories: "${dir}" (positional) and "${out}" (--out) — pass only one`,
			);
		}
	}
	const target = out ?? dir;
	if (target === undefined) {
		throw new Error(
			"no output directory given — pass a positional [dir] or --out <dir>, or run create-app in a TTY to be prompted",
		);
	}
	return path.resolve(target);
}

/** `--preset` and `--features` are mutually exclusive selection inputs. */
function resolveSelectionInput(options: CliOptions): SelectionInput {
	if (options.preset !== undefined && options.features !== undefined) {
		throw new Error(
			"--preset and --features are mutually exclusive — pass exactly one",
		);
	}
	if (options.preset !== undefined) return { preset: options.preset };
	if (options.features !== undefined) return { features: options.features };
	throw new Error(
		"no selection given — pass --preset <name> or --features <ids>, or run create-app in a TTY to be prompted",
	);
}

function outroMessage(outDir: string, runtime: RuntimeProfile): string {
	const relOut = path.relative(process.cwd(), outDir) || ".";
	const shown = relOut.startsWith("..") ? outDir : relOut;
	const steps = runtimeNextSteps(runtime, shown).map((step) => `  ${step}`);
	return [
		`Project ready in ${shown}`,
		"",
		"Next steps:",
		...steps,
		"",
		"Selection saved to .create-app.json — see the docs/ directory.",
	].join("\n");
}

async function runInteractive(
	options: CliOptions,
	ui: PromptUi,
): Promise<void> {
	ui.intro(`create-react-hono-app v${packageVersion()}`);

	const collected = await collectMissingInput(
		{
			// `--out` satisfies the directory just like the positional does.
			dir: options.dir ?? options.out,
			preset: options.preset,
			features: options.features,
			runtime: options.runtime,
		},
		ui,
	);
	if (collected.status === "cancelled") {
		ui.cancel("Generation cancelled — nothing was written.");
		return;
	}

	const outDir = resolveOutDir(collected.dir, options.out);
	const selection = resolveSelection(collected.selection);
	assertSafeOutDir(outDir);

	ui.note(
		buildSummary(
			collected.requestedFeatures,
			selection,
			outDir,
			collected.runtime,
		),
		"Ready to generate",
	);
	const confirmed = await ui.confirm({ message: "Generate the project?" });
	if (ui.isCancel(confirmed) || !confirmed) {
		ui.cancel("Generation cancelled — nothing was written.");
		return;
	}

	await generate({
		outDir,
		selection,
		runtime: collected.runtime,
		force: options.force,
		verify: options.verify,
	});
	ui.outro(outroMessage(outDir, collected.runtime));
}

function runHeadless(options: CliOptions): Promise<void> {
	const selection = resolveSelection(resolveSelectionInput(options));
	const outDir = resolveOutDir(options.dir, options.out);
	assertSafeOutDir(outDir);
	return generate({
		outDir,
		selection,
		runtime: options.runtime ?? DEFAULT_RUNTIME,
		force: options.force,
		verify: options.verify,
	});
}

async function main(): Promise<void> {
	const options = parseCli(process.argv);
	if (!options) return; // --help / --version: cac already printed the output.
	if (isInteractive(options)) {
		await runInteractive(options, clackUi);
	} else {
		await runHeadless(options);
	}
}

try {
	await main();
} catch (error) {
	log.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
