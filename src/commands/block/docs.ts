import { rm } from "node:fs/promises";
import path from "node:path";
import {
	type BlockDocs,
	HLXIGNORE,
	keepReadmesOffSite,
	readBlockDocs,
	writeBlockReadme,
} from "../../lib/block-docs.js";
import { checkOut } from "../../lib/change.js";
import { fail, requireProject } from "../../lib/command.js";
import {
	badBranchName,
	branchTip,
	commitFilesOnBranch,
	type Git,
	gitIn,
	pushBranch,
} from "../../lib/draft-branch.js";
import { events } from "../../lib/events.js";
import { lastLine } from "../../lib/git.js";
import { refuseLinksOut } from "../../lib/inside.js";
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
	const { write, about, branch } = options;
	if (branch) return writeOnBranch(root, blocks, branch, about);
	if (write || about !== undefined) await writeReadmes(root, blocks, about);
	await report(root, blocks);
}

/** Writes the READMEs in `root`; returns the project files that changed. */
async function writeReadmes(root: string, blocks: string[], about?: string): Promise<string[]> {
	const changed: string[] = [];
	for (const block of blocks)
		if (await writeBlockReadme(root, block, undefined, about))
			changed.push(`blocks/${block}/README.md`);
	if (await keepReadmesOffSite(root)) changed.push(HLXIGNORE);
	return changed;
}

/** Works on a copy of the branch's files, so the README says what the code on that branch does. */
async function writeOnBranch(root: string, blocks: string[], branch: string, about?: string) {
	const copy = path.join(root, "tmp", "eds-cli", "docs");
	const index = `${copy}-index`;
	try {
		const git = await gitIn(root);
		if ((await git(["branch", "--show-current"])) === branch)
			return fail(`You are on ${branch}. Use --write, then commit the README yourself.`);
		await checkOut(git, await branchTip(git, branch), copy, index);
		refuseLinksOut(copy);
		const there = new Set(await projectBlocks(copy));
		const known = blocks.filter((b) => there.has(b));
		const missing = blocks.filter((b) => !there.has(b));
		if (!known.length) return fail(`Not on ${branch} yet, commit first: ${missing.join(", ")}`);
		if (missing.length) logger.warn(`Left out, not on ${branch} yet: ${missing.join(", ")}`);
		const changed = await writeReadmes(copy, known, about);
		if (changed.length) {
			const what = known.length === 1 ? known[0] : "blocks";
			const message = `${what}: documentation (eds block docs)`;
			const r = await commitFilesOnBranch(root, branch, changed, message, copy);
			events.emit({ type: "pushed", name: what, version: 0, ...r });
			logger.success(`${r.pushed ? "Pushed to" : "Committed on"} ${r.branch}.`);
		} else if ((await isUnpushed(git, branch)) && (await pushBranch(git, branch))) {
			const commit = await git(["rev-parse", `refs/heads/${branch}`]);
			events.emit({ type: "pushed", name: known[0], version: 0, branch, commit, pushed: true });
			logger.success(`Pushed to ${branch}.`);
		} else logger.info(`Nothing to change on ${branch}.`);
		await report(root, known, copy);
	} catch (err) {
		fail(`Couldn't write it: ${lastLine(err as { stderr?: string; message: string })}`);
	} finally {
		await rm(copy, { recursive: true, force: true });
		await rm(index, { force: true });
	}
}

/** Whether the branch has commits origin lacks, as after a push that failed. */
async function isUnpushed(git: Git, branch: string): Promise<boolean> {
	const range = ["--count", `refs/heads/${branch}`, "--not", "--remotes=origin"];
	return Number(await git(["rev-list", ...range]).catch(() => "0")) > 0;
}

async function report(root: string, blocks: string[], files = root): Promise<void> {
	const docs: BlockDocs[] = [];
	for (const block of blocks) docs.push(await readBlockDocs(root, block, files));
	events.emit({ type: "block-docs", blocks: docs });
	show(docs);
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
