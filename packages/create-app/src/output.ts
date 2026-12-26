import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { REPO_ROOT } from "./manifest";

// Resolve an existing symlink in any parent, including for a new destination.
function resolveDestination(target: string): string {
	const entry = lstatSync(target, { throwIfNoEntry: false });
	if (entry) return realpathSync(target);
	const parent = path.dirname(target);
	if (parent === target) return target;
	return path.join(resolveDestination(parent), path.basename(target));
}

export function assertSafeOutDir(target: string, template = REPO_ROOT): string {
	const destination = resolveDestination(path.resolve(target));
	const source = realpathSync(template);
	if (
		destination === path.parse(destination).root ||
		destination === realpathSync(homedir()) ||
		source === destination ||
		source.startsWith(destination + path.sep) ||
		destination.startsWith(source + path.sep)
	) {
		throw new Error(
			`output directory must be outside the template and its ancestors: ${destination}`,
		);
	}
	if (existsSync(path.join(destination, ".git"))) {
		throw new Error(`refusing to replace a Git checkout: ${destination}`);
	}
	return destination;
}

function checkDestination(target: string, force: boolean) {
	const stat = lstatSync(target, { throwIfNoEntry: false });
	if (stat && (!stat.isDirectory() || (!force && readdirSync(target).length))) {
		throw new Error(
			`output directory "${target}" must be empty (use --force to replace a directory)`,
		);
	}
	return stat;
}

/** Publish only a complete tree. Keep the previous directory if any build step fails. */
export async function generateInto(
	target: string,
	force: boolean,
	build: (staging: string) => Promise<void>,
): Promise<void> {
	const destination = assertSafeOutDir(target);
	const original = checkDestination(destination, force);
	const parent = path.dirname(destination);
	mkdirSync(parent, { recursive: true });
	const temporary = mkdtempSync(path.join(parent, ".create-app-"));
	const staging = path.join(temporary, "project");
	const previous = path.join(temporary, "previous");
	let keepBackup = false;
	try {
		mkdirSync(staging);
		await build(staging);
		if (assertSafeOutDir(target) !== destination)
			throw new Error(`output path changed during generation: ${target}`);
		const current = checkDestination(destination, force);
		if (current?.dev !== original?.dev || current?.ino !== original?.ino) {
			throw new Error(
				`output directory changed during generation: ${destination}`,
			);
		}
		if (current) renameSync(destination, previous);
		try {
			renameSync(staging, destination);
		} catch (error) {
			if (current) {
				try {
					renameSync(previous, destination);
				} catch {
					keepBackup = true;
					throw new Error(
						`failed to restore output directory; previous project is in ${previous}`,
						{ cause: error },
					);
				}
			}
			throw error;
		}
	} finally {
		if (!keepBackup) rmSync(temporary, { recursive: true, force: true });
	}
}
