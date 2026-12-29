/**
 * A change to any project file, made by an agent on a copy. The copy is the
 * default branch's files in `tmp/eds-cli/changes/<id>/project/`, without git, so
 * the working tree is never touched and nothing the agent writes there can run.
 * Each round is kept as a commit under `refs/eds/changes/<id>`; accepting the
 * change puts it on a branch.
 */

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { refreshReadmes } from "./block-docs.js";
import { builtFiles, rebuild } from "./component-json.js";
import { baseCommit, type Git, gitIn, pushBranch } from "./draft-branch.js";

export interface ChangedFile {
	path: string;
	status: "added" | "changed" | "deleted";
	/** Lines; null for a binary file. */
	added: number | null;
	removed: number | null;
}

export interface Change {
	id: string;
	status: "open" | "accepted";
	/** What the person asked for, one entry per round. */
	requests: string[];
	createdAt: string;
	/** The default branch's commit the copy was made from. */
	base: string;
	/** The commit that holds the latest round. */
	commit: string;
	/** The pull request's title and description, in English. */
	title: string;
	description: string;
	/** What the agent says to the person, in their language. */
	note: string;
	/** Files the agent wrote that eds doesn't take from an agent. */
	skipped: string[];
	/** What a person still has to do by hand. */
	warnings: string[];
	/** The branch it was accepted on. */
	branch?: string;
}

/** What the agent says about its change, at the end of its reply. */
export type ChangeSummary = Pick<Change, "title" | "description" | "note">;

const COMMIT = /^[0-9a-f]{40,64}$/;
const CHANGE_ID = /^[a-z0-9]+-[a-f0-9]+$/;
const changesDir = (root: string) => path.join(root, "tmp", "eds-cli", "changes");
const changeDir = (root: string, id: string) => path.join(changesDir(root), id);
const changeFile = (root: string, id: string) => path.join(changeDir(root, id), "change.json");
const ref = (id: string) => `refs/eds/changes/${id}`;

/**
 * Files an agent may not change, because they run on a developer's machine or in
 * CI, or say what does: anything starting with a dot (hooks, workflows, linter
 * configuration), `*.config.*` and package manifests with their lockfiles.
 */
export const isProtected = (file: string) =>
	file.split("/").some((part) => part.startsWith(".")) ||
	/(^|\/)([^/]*\.config\.[^/]+|package\.[^/]+|package-lock\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock)$/i.test(
		file,
	);

export async function readChange(root: string, id: string): Promise<Change | null> {
	if (!CHANGE_ID.test(id) || !existsSync(changeFile(root, id))) return null;
	const change = JSON.parse(await readFile(changeFile(root, id), "utf-8")) as Change;
	// They go to git as arguments, where a text such as --output=<file> is an option.
	if (change.id !== id || ![change.base, change.commit].every((c) => COMMIT.test(c)))
		throw new Error(`${path.relative(root, changeFile(root, id))} is damaged.`);
	return change;
}

async function writeChange(root: string, change: Change): Promise<void> {
	await mkdir(changeDir(root, change.id), { recursive: true });
	await writeFile(changeFile(root, change.id), `${JSON.stringify(change, null, 2)}\n`);
}

/** A stopped run leaves its copy behind: drop those old enough that no run still uses them. */
async function dropOldCopies(root: string): Promise<void> {
	for (const id of existsSync(changesDir(root)) ? await readdir(changesDir(root)) : []) {
		const copy = path.join(changeDir(root, id), "project");
		const made = await stat(copy).catch(() => null);
		if (made && Date.now() - made.mtimeMs > 24 * 3_600_000)
			await rm(copy, { recursive: true, force: true });
	}
}

/**
 * One round: `run` has the agent work in the copy and returns what it says about
 * it. `files` (images and text files a person attached) are copied in under the
 * same path, for the agent to read.
 */
export async function changeRound(
	root: string,
	request: string,
	files: string[],
	run: (copy: string) => Promise<ChangeSummary | null>,
	previous?: Change,
): Promise<Change | null> {
	const git = await gitIn(root);
	if (await git(["rev-parse", "--show-prefix"]))
		throw new Error("The project has to be at the root of its git repository.");
	await dropOldCopies(root);
	const id = previous?.id ?? `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
	const base = previous?.base ?? (await baseCommit(git));
	const from = previous?.commit ?? base;
	const copy = path.join(changeDir(root, id), "project");
	const index = path.join(changeDir(root, id), "index");
	try {
		await checkOut(git, from, copy, index);
		const built = await builtFiles(copy);
		for (const file of files)
			await cp(path.join(root, file), path.join(copy, file), { recursive: true });

		const summary = await run(copy);
		if (!summary) return null;

		const work = await gitIn(copy);
		const env = {
			GIT_DIR: await git(["rev-parse", "--absolute-git-dir"]),
			GIT_WORK_TREE: copy,
			GIT_INDEX_FILE: index,
		};
		await work(["add", "-A", "."], env);
		const skipped = await dropProtected(git, from, index);
		const tree = await git(["write-tree"], { GIT_INDEX_FILE: index });
		// Again from git, so only files eds took are read from here on.
		await checkOut(git, tree, copy, index);
		const changed = (await changedFiles(git, base, tree)).map((f) => f.path);
		const warnings = await rebuild(copy, built, changed);
		await refreshReadmes(copy, changed);
		await work(["add", "-A", "."], env);

		const commit = await git([
			"commit-tree",
			await git(["write-tree"], { GIT_INDEX_FILE: index }),
			"-p",
			base,
			"-m",
			`${summary.title}\n\n${summary.description}`,
		]);
		await git(["update-ref", ref(id), commit]);
		const change: Change = {
			id,
			status: "open",
			requests: [...(previous?.requests ?? []), request],
			createdAt: previous?.createdAt ?? new Date().toISOString(),
			base,
			commit,
			...summary,
			skipped,
			warnings,
		};
		await writeChange(root, change);
		return change;
	} finally {
		await rm(copy, { recursive: true, force: true });
		await rm(index, { force: true });
		if (!existsSync(changeFile(root, id)))
			await rm(changeDir(root, id), { recursive: true, force: true });
	}
}

/** The files of a commit or tree, written to an empty folder. */
export async function checkOut(git: Git, tree: string, copy: string, index: string): Promise<void> {
	await rm(copy, { recursive: true, force: true });
	await mkdir(copy, { recursive: true });
	const env = { GIT_INDEX_FILE: index };
	await git(["read-tree", tree], env);
	await git(["checkout-index", "--all", "--force", `--prefix=${copy}${path.sep}`], env);
}

/** Put back what an agent may not change, and links, which could lead out of the project. */
async function dropProtected(git: Git, from: string, index: string): Promise<string[]> {
	const env = { GIT_INDEX_FILE: index };
	const raw = await git(["diff-index", "--cached", "--no-renames", "--raw", "-z", from], env);
	const fields = raw.split("\0");
	const skipped: string[] = [];
	for (let i = 0; i + 1 < fields.length; i += 2) {
		const [oldMode, mode, oldBlob] = fields[i].replace(/^:/, "").split(" ");
		const file = fields[i + 1];
		// eds puts the attached files under tmp/ itself: they aren't part of the change.
		const attached = file.startsWith("tmp/eds-cli/");
		if (!attached && !isProtected(file) && /^(100644|100755|000000)$/.test(mode)) continue;
		if (oldMode === "000000") await git(["update-index", "--force-remove", "--", file], env);
		else
			await git(
				["update-index", "--add", "--replace", "--cacheinfo", `${oldMode},${oldBlob},${file}`],
				env,
			);
		if (!attached) skipped.push(file);
	}
	return skipped;
}

async function changedFiles(git: Git, base: string, to: string): Promise<ChangedFile[]> {
	const diff = ["diff", "--no-renames", "-z", base, to];
	const names = (await git([...diff, "--name-status"])).split("\0");
	const counts = (await git([...diff, "--numstat"])).split("\0");
	const lines = (n: string) => (n === "-" ? null : Number(n));
	const status = { A: "added", D: "deleted" } as Record<string, ChangedFile["status"]>;
	const files: ChangedFile[] = [];
	for (let i = 0; i + 1 < names.length; i += 2) {
		const [added, removed] = counts[i / 2].split("\t");
		files.push({
			path: names[i + 1],
			status: status[names[i]] ?? "changed",
			added: lines(added),
			removed: lines(removed),
		});
	}
	return files;
}

/** What the change does to the project, against the commit it started from. */
export async function changeDiff(
	root: string,
	change: Change,
): Promise<{ files: ChangedFile[]; diff: string }> {
	const git = await gitIn(root);
	return {
		files: await changedFiles(git, change.base, change.commit),
		diff: await git([
			"-c",
			"core.quotePath=off",
			"diff",
			"--no-color",
			"--no-ext-diff",
			"--no-textconv",
			"--no-renames",
			change.base,
			change.commit,
		]),
	};
}

/**
 * Put the change on a branch of its own and push it. A branch that is already
 * there is refused, unless it holds this very change: then only the push is
 * tried again.
 */
export async function acceptChange(
	root: string,
	change: Change,
	branch: string,
): Promise<{ branch: string; commit: string; preview?: string; pushed: boolean }> {
	const git = await gitIn(root);
	if (!(await changedFiles(git, change.base, change.commit)).length)
		throw new Error("This change has no files to accept.");
	const tip = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(
		() => "",
	);
	if (tip && tip !== change.commit)
		throw new Error(`The branch ${branch} exists already. Name another one.`);
	if (!tip) await git(["update-ref", `refs/heads/${branch}`, change.commit, ""]);
	const preview = await pushBranch(git, branch);
	await writeChange(root, { ...change, status: "accepted", branch });
	return {
		branch,
		commit: change.commit,
		...(preview ? { preview } : {}),
		pushed: !!preview,
	};
}

/** Drop the change; a branch it was accepted on stays. */
export async function discardChange(root: string, change: Change): Promise<void> {
	await (await gitIn(root))(["update-ref", "-d", ref(change.id)]);
	await rm(changeDir(root, change.id), { recursive: true, force: true });
}
