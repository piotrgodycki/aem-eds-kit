/**
 * Drafts: a generated block that hasn't been accepted yet. Each generation or
 * review round is a version under `tmp/eds-cli/drafts/<name>/v<N>/`; nothing
 * reaches `blocks/<name>/` until the draft is accepted. While an agent works on
 * a draft it writes into `blocks/<name>/` as usual, so any block already there
 * is set aside first and put back afterwards.
 */

import { existsSync, renameSync, rmSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DesignProvider } from "./figma/prompt-builder.js";
import { checkBlockName } from "./inside.js";
import { logger } from "./logger.js";
import type { FigmaUrlParts } from "./schemas.js";

interface DraftVersion {
	version: number;
	createdAt: string;
	/** The review comment this round answered (none for v1). */
	feedback?: string;
	/** Whether the generated files passed the checks. */
	ok: boolean;
	files: string[];
	/** The commit on the draft's branch, once pushed (eds draft push). */
	commit?: string;
}

export interface Draft {
	name: string;
	status: "open" | "accepted" | "discarded";
	source: {
		/** The design it came from; none for a draft started from a block in `blocks/`. */
		provider?: DesignProvider;
		designRef?: string;
		figma?: FigmaUrlParts | null;
		agent?: string;
		model?: string;
		/** Started from the block already in `blocks/<name>/`, which is its v1. */
		fromBlock?: boolean;
	};
	versions: DraftVersion[];
	accepted?: { version: number; at: string; commit?: string };
	/** The git branch the versions are committed on, and its aem.page preview. */
	branch?: string;
	preview?: string;
	/** In `eds draft list`: commits on the default branch the draft's branch doesn't have yet. */
	behind?: number;
}

const draftsRoot = (projectRoot: string) => path.join(projectRoot, "tmp", "eds-cli", "drafts");
const draftDir = (projectRoot: string, name: string) =>
	path.join(draftsRoot(projectRoot), checkBlockName(name));
const draftFile = (projectRoot: string, name: string) =>
	path.join(draftDir(projectRoot, name), "draft.json");
export const versionDir = (projectRoot: string, name: string, version: number) =>
	path.join(draftDir(projectRoot, name), `v${version}`);
export const blockDir = (projectRoot: string, name: string) =>
	path.join(projectRoot, "blocks", checkBlockName(name));

export async function readDraft(projectRoot: string, name: string): Promise<Draft | null> {
	const file = draftFile(projectRoot, name);
	if (!existsSync(file)) return null;
	const draft = JSON.parse(await readFile(file, "utf-8")) as Draft;
	// Both name folders eds deletes, and the file may come with a cloned repository.
	if (draft.name !== name || !draft.versions.every((v) => Number.isInteger(v.version)))
		throw new Error(`${path.relative(projectRoot, file)} is damaged. Discard the draft "${name}".`);
	return draft;
}

export async function writeDraft(projectRoot: string, draft: Draft): Promise<void> {
	await mkdir(draftDir(projectRoot, draft.name), { recursive: true });
	await writeFile(draftFile(projectRoot, draft.name), `${JSON.stringify(draft, null, 2)}\n`);
}

export async function listDrafts(projectRoot: string): Promise<Draft[]> {
	const root = draftsRoot(projectRoot);
	if (!existsSync(root)) return [];
	const drafts: Draft[] = [];
	for (const e of await readdir(root, { withFileTypes: true })) {
		if (!e.isDirectory()) continue;
		try {
			const d = await readDraft(projectRoot, e.name);
			if (d) drafts.push(d);
		} catch (err) {
			logger.warn((err as Error).message);
		}
	}
	return drafts.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Start a draft from the block already in `blocks/<name>/`, so it can be
 * changed without a design: v1 is the block as it is. The design it came
 * from, if `.eds-meta.json` names one, stays the draft's source.
 */
export async function draftFromBlock(
	projectRoot: string,
	name: string,
	branch?: string,
): Promise<Draft> {
	await recoverStash(projectRoot, name);
	const meta = await readMeta(path.join(blockDir(projectRoot, name), ".eds-meta.json"));
	await captureVersion(projectRoot, name, {
		source: {
			...(meta.provider ? { provider: meta.provider } : {}),
			...(meta.designRef ? { designRef: meta.designRef } : {}),
			...(meta.figmaFileKey
				? { figma: { fileKey: meta.figmaFileKey, nodeId: meta.figmaNodeId ?? undefined } }
				: {}),
			fromBlock: true,
		},
		ok: true,
		branch,
	});
	return (await readDraft(projectRoot, name)) as Draft;
}

interface BlockMeta {
	provider?: DesignProvider;
	designRef?: string;
	figmaFileKey?: string | null;
	figmaNodeId?: string | null;
}

async function readMeta(file: string): Promise<BlockMeta> {
	try {
		return JSON.parse(await readFile(file, "utf-8")) as BlockMeta;
	} catch {
		return {};
	}
}

const stashDir = (projectRoot: string, name: string) =>
	path.join(draftDir(projectRoot, name), ".stash");

/**
 * Put back a block that a killed run left set aside. What is in `blocks/<name>/`
 * by then may be the agent's half-written files or the person's own work since,
 * so it is moved to `tmp/eds-cli/interrupted/`, never deleted.
 */
async function recoverStash(projectRoot: string, name: string): Promise<void> {
	const stash = stashDir(projectRoot, name);
	if (!existsSync(stash)) return;
	const live = blockDir(projectRoot, name);
	let note = "";
	if (existsSync(live)) {
		const kept = path.join(projectRoot, "tmp", "eds-cli", "interrupted", `${name}-${Date.now()}`);
		await mkdir(path.dirname(kept), { recursive: true });
		await rename(live, kept);
		note = ` The files that were there are in ${path.relative(projectRoot, kept)}.`;
	}
	await mkdir(path.dirname(live), { recursive: true });
	await rename(stash, live);
	logger.warn(`An earlier run was interrupted, so blocks/${name}/ was put back.${note}`);
}

const STOP_SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/**
 * Set aside whatever is in `blocks/<name>/` (the accepted block, if any) so an
 * agent can write a draft there, optionally starting from a draft version.
 * Returns the function that puts the original back; call it in a `finally`.
 * A stop signal skips `finally`, so it puts the original back itself.
 */
export async function stageBlock(
	projectRoot: string,
	name: string,
	from?: number,
): Promise<() => void> {
	await recoverStash(projectRoot, name);
	const live = blockDir(projectRoot, name);
	const stash = stashDir(projectRoot, name);
	const hadLive = existsSync(live);

	const restore = () => {
		for (const signal of Object.keys(STOP_SIGNALS)) process.off(signal, onStop);
		rmSync(live, { recursive: true, force: true });
		if (hadLive) renameSync(stash, live);
	};
	const onStop = (signal: keyof typeof STOP_SIGNALS) => {
		try {
			restore();
		} finally {
			process.exit(STOP_SIGNALS[signal]);
		}
	};

	if (hadLive) {
		await mkdir(path.dirname(stash), { recursive: true });
		await rename(live, stash);
	}
	for (const signal of Object.keys(STOP_SIGNALS)) process.on(signal, onStop);
	if (from !== undefined) {
		await cp(versionDir(projectRoot, name, from), live, { recursive: true });
	}
	return restore;
}

/**
 * Move what the agent wrote to `blocks/<name>/` into the next draft version.
 * Call before restoring the stage. Returns the new version number.
 */
export async function captureVersion(
	projectRoot: string,
	name: string,
	info: { source: Draft["source"]; feedback?: string; ok: boolean; branch?: string },
): Promise<number> {
	const draft: Draft = (await readDraft(projectRoot, name)) ?? {
		name,
		status: "open",
		source: info.source,
		versions: [],
	};
	// The branch is chosen when the draft starts (e.g. feature/EDS-1) and never renamed.
	if (info.branch && !draft.branch) draft.branch = info.branch;
	const version = (draft.versions.at(-1)?.version ?? 0) + 1;
	const target = versionDir(projectRoot, name, version);
	await rm(target, { recursive: true, force: true });
	await mkdir(path.dirname(target), { recursive: true });
	await cp(blockDir(projectRoot, name), target, { recursive: true });
	const { useSiteContent } = await import("./site-sample.js");
	await useSiteContent(projectRoot, name, target);
	const files = (await readdir(target)).sort();
	draft.status = "open";
	draft.versions.push({
		version,
		createdAt: new Date().toISOString(),
		...(info.feedback ? { feedback: info.feedback } : {}),
		ok: info.ok,
		files,
	});
	await writeDraft(projectRoot, draft);
	return version;
}

/** Copy a draft version into `blocks/<name>/` (replacing what's there) and mark it accepted. */
export async function acceptDraft(
	projectRoot: string,
	name: string,
	version?: number,
): Promise<{ draft: Draft; version: number }> {
	const draft = await readDraft(projectRoot, name);
	if (!draft) throw new Error(`No draft "${name}".`);
	const v = version ?? draft.versions.at(-1)?.version;
	if (!v || !draft.versions.some((x) => x.version === v)) {
		throw new Error(`Draft "${name}" has no version ${version ?? ""}.`.trim());
	}
	const live = blockDir(projectRoot, name);
	// Else the next round would put the old block back over the accepted one.
	await recoverStash(projectRoot, name);
	await rm(live, { recursive: true, force: true });
	await cp(versionDir(projectRoot, name, v), live, { recursive: true });
	draft.status = "accepted";
	draft.accepted = { version: v, at: new Date().toISOString() };
	await writeDraft(projectRoot, draft);
	return { draft, version: v };
}

/** Record the commit an accepted draft went into. */
export async function recordCommit(
	projectRoot: string,
	name: string,
	commit: string,
): Promise<void> {
	const draft = await readDraft(projectRoot, name);
	if (!draft?.accepted) return;
	draft.accepted.commit = commit;
	await writeDraft(projectRoot, draft);
}

/** Take an accepted draft back into review: its versions and branch stay, the acceptance goes. */
export async function reopenDraft(projectRoot: string, name: string): Promise<Draft> {
	const draft = await readDraft(projectRoot, name);
	if (!draft) throw new Error(`No draft "${name}".`);
	draft.status = "open";
	draft.accepted = undefined;
	await writeDraft(projectRoot, draft);
	return draft;
}

/**
 * Take back the latest change: its version goes, so the one before is the draft
 * again. An accepted draft, or one with a single version, has nothing to undo.
 */
export async function undoVersion(projectRoot: string, name: string): Promise<Draft> {
	const draft = await readDraft(projectRoot, name);
	if (!draft) throw new Error(`No draft "${name}".`);
	if (draft.status === "accepted") throw new Error(`"${name}" is accepted: reopen it first.`);
	const last = draft.versions.at(-1);
	if (!last || draft.versions.length < 2) throw new Error(`"${name}" has no change to undo.`);
	await rm(versionDir(projectRoot, name, last.version), { recursive: true, force: true });
	draft.versions.pop();
	await writeDraft(projectRoot, draft);
	return draft;
}

/** Drop a draft and all its versions; `blocks/` is untouched. */
export async function discardDraft(projectRoot: string, name: string): Promise<boolean> {
	const dir = draftDir(projectRoot, name);
	if (!existsSync(dir)) return false;
	await recoverStash(projectRoot, name);
	await rm(dir, { recursive: true, force: true });
	return true;
}

/** The commit message for an accepted draft: the design and every review round. */
export function acceptMessage(draft: Draft, version: number): string {
	const fromBlock = draft.source.fromBlock;
	const from = !fromBlock && draft.source.designRef ? ` from ${draft.source.designRef}` : "";
	// Only English the kit writes itself: the reviewers' notes, in whatever language, stay in draft.json.
	const count = draft.versions.filter((v) => v.version <= version).length;
	return `feat(blocks): ${fromBlock ? "update " : ""}${draft.name}${from}\n\nAccepted draft v${version} after ${count === 1 ? "one version" : `${count} versions`}.\n`;
}
