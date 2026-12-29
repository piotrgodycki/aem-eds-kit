import { lstatSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";

/** Whether `file` is `dir` or under it, by their names alone. */
function isUnder(dir: string, file: string): boolean {
	const rel = path.relative(dir, file);
	return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const isThere = (file: string) => !!lstatSync(file, { throwIfNoEntry: false });

/** Whether `file` is in the project once links are followed. It doesn't have to exist yet. */
export function isInside(root: string, file: string): boolean {
	const target = path.resolve(root, file);
	if (!isUnder(path.resolve(root), target)) return false;
	let there = target;
	while (!isThere(there)) there = path.dirname(there);
	try {
		return isUnder(realpathSync(root), realpathSync(there));
	} catch {
		return false; // a link to nowhere: writing to it would make a file there
	}
}

/** A block's or draft's folder is named by one plain word, so a name can't be a path. */
export function checkBlockName(name: string): string {
	if (!/^[a-z0-9][\w-]*$/i.test(name))
		throw new Error(`"${name}" isn't a block name. Use letters, digits and dashes, e.g. hero.`);
	return name;
}

/**
 * Links eds has no business with: packages, git's own files, secrets kept
 * elsewhere, and the settings of editors and agents. eds neither reads nor
 * writes through them.
 */
const NOT_OURS =
	/^(node_modules|\.git|\.env.*|\.agents|\.claude|\.codex|\.cursor|\.idea|\.vscode)$/;

/** The folder a link leads to, when it is among the skipped ones and so isn't walked in its own place. */
function skippedTarget(root: string, link: string): string | undefined {
	const target = path.relative(realpathSync(root), realpathSync(path.join(root, link)));
	const isSkipped = target.split(path.sep).some((name) => NOT_OURS.test(name));
	return isSkipped && lstatSync(path.join(root, target)).isDirectory() ? target : undefined;
}

/** The first link anywhere in the project that leads out of it. `walked` stops links that go in a circle. */
function linkOut(root: string, folder = "", walked = new Set<string>()): string | undefined {
	if (walked.has(folder)) return;
	walked.add(folder);
	for (const entry of readdirSync(path.join(root, folder), { withFileTypes: true })) {
		if (NOT_OURS.test(entry.name)) continue;
		const rel = path.join(folder, entry.name);
		if (entry.isSymbolicLink() && !isInside(root, rel)) return rel;
		const next = entry.isSymbolicLink()
			? skippedTarget(root, rel)
			: entry.isDirectory()
				? rel
				: undefined;
		const found = next && linkOut(root, next, walked);
		if (found) return found;
	}
}

/** Stops eds before it reads or writes through a link that leaves the project. */
export function refuseLinksOut(root: string): void {
	const link = linkOut(root);
	if (link)
		throw new Error(
			`${link} is a link that leads outside this project. eds works only inside it: put the files there instead of the link.`,
		);
}
