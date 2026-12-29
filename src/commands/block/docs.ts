import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	type BlockDocs,
	HLXIGNORE,
	keepReadmesOffSite,
	readBlockDocs,
	writeBlockReadme,
} from "../../lib/block-docs.js";
import { fail, requireProject } from "../../lib/command.js";
import { badBranchName, commitFilesOnBranch } from "../../lib/draft-branch.js";
import { events } from "../../lib/events.js";
import { lastLine } from "../../lib/git.js";
import { logger } from "../../lib/logger.js";
import { projectBlocks } from "../../lib/site-pages.js";
import * as ui from "../../lib/ui.js";

interface DocsOptions {
	/** Write the README; without it the documentation is only shown. */
	write?: boolean;
	/** What the block is for, as the README's first paragraph. */
	about?: string;
	/** Commit the README on this branch and push it; the working tree stays as it was. */
	branch?: string;
}

const README_STATE: Record<BlockDocs["readme"], string> = {
	missing: "no README yet",
	behind: "README is behind the code",
	current: "README is up to date",
};

/** `eds block docs [name]`: what the code says about a block, shown or kept in its README. */
export async function blockDocs(name: string | undefined, options: DocsOptions): Promise<void> {
	const root = requireProject();
	if (!root) return;
	const all = await projectBlocks(root);
	if (name && !all.includes(name)) return fail(`There is no block "${name}" in blocks/.`);
	if (options.about !== undefined && !name) return fail("--about needs the block's name.");
	if (options.about !== undefined && !options.about.trim())
		return fail("Say what the block is for: --about <text>");
	const bad = options.branch ? badBranchName(options.branch) : null;
	if (bad) return fail(bad);

	const blocks = name ? [name] : all;
	if (options.branch) {
		if (!(await writeOnBranch(root, blocks, options.branch, options.about))) return;
	} else if (options.write || options.about !== undefined)
		await writeReadmes(root, blocks, options.about);

	const docs: BlockDocs[] = [];
	for (const block of blocks) docs.push(await readBlockDocs(root, block));
	events.emit({ type: "block-docs", blocks: docs });
	show(docs);
}

/** Writes the READMEs; returns the project files that changed. */
async function writeReadmes(root: string, blocks: string[], about?: string): Promise<string[]> {
	const changed: string[] = [];
	for (const block of blocks)
		if (await writeBlockReadme(root, block, undefined, about))
			changed.push(`blocks/${block}/README.md`);
	if (await keepReadmesOffSite(root)) changed.push(HLXIGNORE);
	return changed;
}

async function writeOnBranch(root: string, blocks: string[], branch: string, about?: string) {
	const files = [...blocks.map((b) => `blocks/${b}/README.md`), HLXIGNORE];
	const before = new Map<string, string | null>();
	for (const rel of files)
		before.set(rel, await readFile(path.join(root, rel), "utf-8").catch(() => null));
	try {
		const changed = await writeReadmes(root, blocks, about);
		if (!changed.length) return fail("The README already says this.");
		const what = blocks.length === 1 ? blocks[0] : "blocks";
		const r = await commitFilesOnBranch(
			root,
			branch,
			changed,
			`${what}: documentation (eds block docs)`,
		);
		events.emit({ type: "pushed", name: what, version: 0, ...r });
		logger.success(`${r.pushed ? "Pushed to" : "Committed on"} ${r.branch}.`);
		return true;
	} catch (err) {
		return fail(`Couldn't commit it: ${lastLine(err as { stderr?: string; message: string })}`);
	} finally {
		for (const [rel, text] of before) {
			const file = path.join(root, rel);
			if (text === null) await rm(file, { force: true });
			else await writeFile(file, text);
		}
	}
}

function show(docs: BlockDocs[]): void {
	logger.info(ui.heading("Block docs", `${docs.length} ${docs.length === 1 ? "block" : "blocks"}`));
	const w = ui.columnWidth(docs.map((d) => d.name));
	for (const d of docs) {
		const fields = d.fields.reduce((n, g) => n + g.fields.length, 0);
		const parts = [
			README_STATE[d.readme],
			`${fields} fields`,
			d.variants.length ? `styles ${d.variants.join(", ")}` : "",
			d.events.length ? `sends ${d.events.join(", ")}` : "",
		];
		logger.info(ui.accentLine(d.name, parts.filter(Boolean).join(" · "), w));
	}
}
