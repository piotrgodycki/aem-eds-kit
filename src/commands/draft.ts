import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { detectAgent } from "../lib/agents/detect.js";
import { invokeAgent, savePromptToFile } from "../lib/agents/invoke.js";
import { isLocalAgent } from "../lib/agents/local.js";
import { loadConfig } from "../lib/config.js";
import {
	acceptDraft,
	acceptMessage,
	blockDir,
	type Draft,
	discardDraft,
	draftFromBlock,
	listDrafts,
	readDraft,
	recordCommit,
	reopenDraft,
	stageBlock,
	undoVersion,
	versionDir,
	writeDraft,
} from "../lib/draft.js";
import { events } from "../lib/events.js";
import { buildRefinePrompt, repairRequest } from "../lib/figma/prompt-builder.js";
import { logger } from "../lib/logger.js";
import { onPath } from "../lib/on-path.js";
import { findProjectRoot } from "../lib/project.js";
import * as ui from "../lib/ui.js";
import type { AgentType } from "../types/index.js";

function projectOrExit(): string | null {
	const root = findProjectRoot();
	if (!root) {
		logger.error("Not inside an EDS project (no EDS project markers found).");
		process.exitCode = 1;
	}
	return root ?? null;
}

async function draftOrExit(root: string, name: string) {
	const draft = await readDraft(root, name);
	if (!draft) {
		logger.error(
			`No draft "${name}". Create one with: eds block from-design <design> --name ${name} --draft`,
		);
		process.exitCode = 1;
	}
	return draft;
}

const parseVersion = (v?: string) => (v ? Number.parseInt(v.replace(/^v/i, ""), 10) : undefined);

/** `eds draft list` */
export async function draftList(): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	const drafts = await listDrafts(root);
	// How far each branch draft is behind, as of the last fetch (no network here).
	const { behindBase } = await import("../lib/draft-branch.js");
	for (const d of drafts) if (d.branch) d.behind = await behindBase(root, d.name);
	events.emit({ type: "drafts", drafts });
	logger.info(ui.heading("Drafts", `${drafts.length} in tmp/eds-cli/drafts/`));
	if (!drafts.length) {
		logger.info(
			chalk.dim("  None. Start one with: eds block from-design <design> --name <block> --draft"),
		);
		return;
	}
	const w = ui.columnWidth(drafts.map((d) => d.name));
	for (const d of drafts) {
		const last = d.versions.at(-1);
		const state =
			d.status === "accepted"
				? `accepted v${d.accepted?.version}`
				: `${d.versions.length} version${d.versions.length === 1 ? "" : "s"}, latest v${last?.version}${last?.ok === false ? " (issues)" : ""}`;
		logger.info(
			ui.accentLine(d.name, `${state}${last?.feedback ? `  · "${last.feedback}"` : ""}`, w),
		);
	}
}

/** `eds draft preview <name> [version]` */
export async function draftPreview(
	name: string,
	options: { version?: string; port?: string; widths?: string; open?: boolean },
): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	const draft = await draftOrExit(root, name);
	if (!draft) return;
	const v = parseVersion(options.version) ?? draft.versions.at(-1)?.version;
	if (!v || !existsSync(versionDir(root, name, v))) {
		logger.error(`Draft "${name}" has no version ${options.version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	logger.info(chalk.dim(`  Draft "${name}" v${v} (not in blocks/ until accepted)`));
	const { previewBlock } = await import("./block/preview.js");
	await previewBlock(name, { ...options, blockDir: versionDir(root, name, v), version: v });
}

/** `eds draft refine <name> "<feedback>"`: one more agent pass on the latest version. */
export async function draftRefine(
	name: string,
	feedback: string,
	options: { agent?: string; model?: string; version?: string; push?: boolean; branch?: string },
): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	if (!feedback?.trim()) {
		logger.error('Say what to change: eds draft refine <name> "<what to change>"');
		process.exitCode = 1;
		return;
	}
	const { badBranchName } = await import("../lib/draft-branch.js");
	const bad = options.branch ? badBranchName(options.branch) : null;
	if (bad) {
		logger.error(bad);
		process.exitCode = 1;
		return;
	}
	// A block already in blocks/ can be changed without a design: it becomes the draft's v1.
	const draft =
		!(await readDraft(root, name)) && existsSync(blockDir(root, name))
			? await draftFromBlock(root, name, options.branch)
			: await draftOrExit(root, name);
	if (!draft) return;
	const from = parseVersion(options.version) ?? draft.versions.at(-1)?.version;
	if (!from || !draft.versions.some((x) => x.version === from)) {
		logger.error(`Draft "${name}" has no version ${options.version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	const config = await loadConfig(root);
	const agent = await detectAgent(
		(options.agent as AgentType) || (draft.source.agent as AgentType) || config.agent,
	);
	if (!agent) {
		logger.error("No AI agent found (claude, cursor, codex, or a local Ollama / oMLX server).");
		process.exitCode = 1;
		return;
	}
	const model = isLocalAgent(agent.type)
		? (options.model ?? agent.model)
		: (options.model ?? draft.source.model ?? config.model);

	const round = async (request: string) =>
		invokeAgent(
			agent,
			await savePromptToFile(
				buildRefinePrompt({
					blockName: name,
					feedback: request,
					provider: draft.source.provider,
					figma: draft.source.figma ?? null,
					designRef: draft.source.designRef,
				}),
				root,
			),
			root,
			model,
			{
				blockName: name,
				refine: true,
				contextTokens: config.local?.contextTokens,
				apiKey: config.local?.apiKey,
			},
		);
	logger.info(
		`  ${chalk.dim("→")} Round on v${from} with ${chalk.cyan(agent.type)}: ${chalk.dim(feedback.trim())}`,
	);

	const { generateDraft, verifyGeneratedBlock, writeBlockMeta } = await import(
		"./block/from-design.js"
	);
	await generateDraft({
		projectRoot: root,
		blockName: name,
		from,
		feedback: feedback.trim(),
		push: options.push,
		branch: options.branch,
		source: { ...draft.source, agent: agent.type, model },
		run: () => round(feedback.trim()),
		repair: (problems) => round(repairRequest(problems)),
		verify: (dir) => verifyGeneratedBlock(dir, name, true, "document"),
		writeMeta: (dir) =>
			writeBlockMeta(dir, {
				provider: draft.source.provider,
				designRef: draft.source.designRef,
				figma: draft.source.figma ?? null,
				agentType: agent.type,
			}),
	});
}

/** `eds draft accept <name> [version] [--commit] [--branch <b>]` */
export async function draftAccept(
	name: string,
	options: { version?: string; commit?: boolean; branch?: string; onBranch?: boolean },
): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	if (!(await draftOrExit(root, name))) return;
	if (options.onBranch) return acceptOnBranch(root, name, parseVersion(options.version));
	let accepted: Awaited<ReturnType<typeof acceptDraft>>;
	try {
		accepted = await acceptDraft(root, name, parseVersion(options.version));
	} catch (err) {
		logger.error((err as Error).message);
		process.exitCode = 1;
		return;
	}
	logger.success(`Accepted "${name}" v${accepted.version} → blocks/${name}/`);
	if (!options.commit && !options.branch) {
		events.emit({ type: "accepted", name, version: accepted.version });
		logger.info(
			chalk.dim("  Not committed. Commit it yourself, or re-run with --commit [--branch <name>]."),
		);
		return;
	}
	try {
		const { execa } = await import("execa");
		const git = (args: string[]) => execa(onPath("git"), args, { cwd: root });
		if (options.branch) {
			const exists = await git([
				"rev-parse",
				"--verify",
				"--quiet",
				`refs/heads/${options.branch}`,
			]).then(
				() => true,
				() => false,
			);
			await git(exists ? ["switch", options.branch] : ["switch", "-c", options.branch]);
		}
		await git(["add", "--", path.join("blocks", name)]);
		await git([
			"commit",
			"-m",
			acceptMessage(accepted.draft, accepted.version),
			"--",
			path.join("blocks", name),
		]);
		const sha = (await git(["rev-parse", "--short", "HEAD"])).stdout.trim();
		await recordCommit(root, name, sha);
		events.emit({
			type: "accepted",
			name,
			version: accepted.version,
			commit: sha,
			...(options.branch ? { branch: options.branch } : {}),
		});
		logger.success(`Committed ${sha}${options.branch ? ` on ${options.branch}` : ""}.`);
	} catch (err) {
		const e = err as { stderr?: string; message: string };
		logger.error(`Commit failed: ${(e.stderr || e.message).trim().split("\n").pop()}`);
		logger.info(chalk.dim(`  The files are in blocks/${name}/; commit them yourself.`));
		process.exitCode = 1;
	}
}

/**
 * Accept a draft on its branch: the branch's tip becomes the chosen version
 * (a new commit when an earlier one is picked) and is pushed. The working
 * tree's blocks/ stays as it is; the caller opens the pull request.
 */
async function acceptOnBranch(root: string, name: string, version?: number): Promise<void> {
	const draft = await readDraft(root, name);
	const v = version ?? draft?.versions.at(-1)?.version;
	const chosen = draft?.versions.find((x) => x.version === v);
	if (!draft || !v || !chosen) {
		logger.error(`Draft "${name}" has no version ${version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	const { acceptOnBranch: accept } = await import("../lib/draft-branch.js");
	try {
		const r = await accept(root, name, v);
		const accepted = (await readDraft(root, name)) as Draft;
		accepted.status = "accepted";
		accepted.accepted = { version: v, at: new Date().toISOString(), commit: r.commit.slice(0, 7) };
		await writeDraft(root, accepted);
		events.emit({
			type: "accepted",
			name,
			version: v,
			commit: r.commit.slice(0, 7),
			branch: r.branch,
			...(r.preview ? { preview: r.preview } : {}),
			title: `feat(blocks): ${accepted.source.fromBlock ? "update " : ""}${name}`,
			body: acceptMessage(accepted, v),
		});
		logger.success(`Accepted "${name}" v${v} on ${r.branch}. Open a pull request from it.`);
	} catch (err) {
		const e = err as { stderr?: string; message: string };
		logger.error(`Accept failed: ${(e.stderr || e.message).trim().split("\n").pop()}`);
		process.exitCode = 1;
	}
}

/**
 * Commit a draft version on draft/<name> and push it; on failure (no git
 * identity, no access to origin) the draft itself is fine and stays local.
 */
export async function pushDraft(root: string, name: string, version: number): Promise<boolean> {
	const { pushVersion } = await import("../lib/draft-branch.js");
	try {
		const r = await pushVersion(root, name, version);
		events.emit({ type: "pushed", name, version, ...r });
		logger.success(
			r.pushed
				? `Pushed v${version} to ${r.branch}${r.preview ? `: ${r.preview}` : ""}`
				: `Committed v${version} on ${r.branch} (origin isn't on GitHub, so it wasn't pushed).`,
		);
		return true;
	} catch (err) {
		const e = err as { stderr?: string; message: string };
		logger.error(`Couldn't push v${version}: ${(e.stderr || e.message).trim().split("\n").pop()}`);
		process.exitCode = 1;
		return false;
	}
}

/**
 * `eds draft content <name> [version]`: the version's sample content as the
 * table an author pastes into a document (e.g. in da.live), with relative
 * URLs made absolute on the draft's aem.page preview.
 */
export async function draftContent(
	name: string,
	options: { version?: string; agent?: string; model?: string; variant?: string },
): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	const draft = await draftOrExit(root, name);
	if (!draft) return;
	const v =
		parseVersion(options.version) ?? draft.accepted?.version ?? draft.versions.at(-1)?.version;
	if (!v) {
		logger.error(`Draft "${name}" has no version ${options.version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	const dir = versionDir(root, name, v);
	const file = path.join(dir, `_${name}.preview.html`);
	const css = path.join(dir, `${name}.css`);
	const { blockTable, blockVariants } = await import("../lib/block-table.js");
	const variants = existsSync(css) ? blockVariants(await readFile(css, "utf-8"), name) : [];
	// A draft made from a block already in blocks/ may have no sample content: the agent
	// writes it from the block's code, and it stays with the draft (its preview shows it too).
	const wrote = !existsSync(file) && (await writeSample(root, draft, v, file, options));
	const sample = existsSync(file);
	const table = blockTable(
		sample ? await readFile(file, "utf-8") : `<div class="${name}"><div><div></div></div></div>`,
		{
			base: draft.preview,
			imageText: "[Add your image here]",
			// --variant "" copies the block with no style; without the flag, the sample's own.
			variants:
				options.variant === undefined
					? undefined
					: options.variant
							.split(",")
							.map((s) => s.trim())
							.filter(Boolean),
		},
	);
	if (!table) {
		logger.error(`The sample content of "${name}" v${v} has no block in it.`);
		process.exitCode = 1;
		return;
	}
	events.emit({ type: "content", name, version: v, sample, wrote, variants, ...table });
	logger.info(table.html);
}

/** The agent writes a version's missing sample content; false when it can't. */
async function writeSample(
	root: string,
	draft: Draft,
	version: number,
	file: string,
	options: { agent?: string; model?: string },
): Promise<boolean> {
	const config = await loadConfig(root);
	const agent = await detectAgent(
		(options.agent as AgentType) || (draft.source.agent as AgentType) || config.agent,
	);
	if (!agent) return false;
	const { askAgent } = await import("../lib/agents/ask.js");
	const { buildSamplePrompt, sampleFrom } = await import("../lib/agents/sample.js");
	const model = isLocalAgent(agent.type)
		? (options.model ?? agent.model)
		: (options.model ?? draft.source.model ?? config.model);
	logger.info(`  ${chalk.dim("→")} No sample content yet: ${agent.type} writes it from the code`);
	const reply = await askAgent(
		agent,
		buildSamplePrompt(draft.name, path.relative(root, versionDir(root, draft.name, version))),
		root,
		model,
		{ contextTokens: config.local?.contextTokens, apiKey: config.local?.apiKey },
	);
	const html = reply ? sampleFrom(reply, draft.name) : null;
	if (!html) {
		logger.warn(
			"The agent didn't write sample content: the table is the block's name over an empty row.",
		);
		return false;
	}
	await writeFile(file, `${html}\n`);
	return true;
}

/**
 * `eds draft shot <name> [version] [--push]`: screenshot the version at each
 * breakpoint with headless Chromium, into its __snapshots__/ folder (where
 * `eds block test` keeps its baselines). With --push they go on the draft's
 * branch too, for its pull request.
 */
export async function draftShot(
	name: string,
	options: { version?: string; push?: boolean; port?: string; element?: string; width?: string },
): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	const draft = await draftOrExit(root, name);
	if (!draft) return;
	const v =
		parseVersion(options.version) ?? draft.accepted?.version ?? draft.versions.at(-1)?.version;
	if (!v || !draft.versions.some((x) => x.version === v)) {
		logger.error(`Draft "${name}" has no version ${options.version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	const dir = versionDir(root, name, v);
	const { element, width } = options;
	if (element) {
		const { shootElement } = await import("./block/shot.js");
		return shootElement(root, name, { dir, version: v }, { element, width, port: options.port });
	}
	const { startBlockFrameServer } = await import("./block/preview.js");
	const { screenshotRoute } = await import("../lib/preview/visual.js");
	const port = Number.parseInt(options.port ?? "8789", 10);
	const files: string[] = [];
	const widths: number[] = [];
	try {
		const { server, frame, block } = await startBlockFrameServer(
			root,
			name,
			dir,
			Number.isFinite(port) ? port : 8789,
		);
		try {
			await mkdir(path.join(dir, "__snapshots__"), { recursive: true });
			for (const bp of block.breakpoints) {
				const shot = await screenshotRoute(
					`${server.url}${frame.slice(1)}`,
					bp.width,
					`.${name}-wrapper > .${name}`,
				);
				const rel = `__snapshots__/${name}-${bp.width}.png`;
				await writeFile(path.join(dir, rel), shot);
				files.push(rel);
				widths.push(bp.width);
				logger.success(`v${v} at ${bp.width}px → ${rel}`);
			}
		} finally {
			await server.close();
		}
	} catch (err) {
		logger.error((err as Error).message);
		process.exitCode = 1;
		return;
	}
	events.emit({ type: "shots", name, version: v, files, widths });
	if (options.push) {
		const { pushVersion } = await import("../lib/draft-branch.js");
		try {
			const r = await pushVersion(root, name, v, `${name}: screenshots of v${v}`);
			events.emit({ type: "pushed", name, version: v, ...r });
			logger.success(`Pushed the screenshots to ${r.branch}.`);
		} catch (err) {
			const e = err as { stderr?: string; message: string };
			logger.error(`Couldn't push: ${(e.stderr || e.message).trim().split("\n").pop()}`);
			process.exitCode = 1;
		}
	}
}

/**
 * `eds draft check <name> [version]`: what a developer asks before merging.
 * The content, link and accessibility check of `eds block check`, then the
 * project's own linters. It reports and changes nothing. The linters see the
 * files at blocks/<name>/, where the project's rules and ignore files expect them.
 */
export async function draftCheck(
	name: string,
	options: { version?: string; port?: string },
): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	const draft = await draftOrExit(root, name);
	if (!draft) return;
	const v =
		parseVersion(options.version) ?? draft.accepted?.version ?? draft.versions.at(-1)?.version;
	if (!v || !draft.versions.some((x) => x.version === v)) {
		logger.error(`Draft "${name}" has no version ${options.version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	const { checkBlockIn } = await import("./block/check.js");
	const { lintBlock } = await import("../lib/project-lint.js");
	const port = Number.parseInt(options.port ?? "8789", 10) || 8789;
	try {
		const findings = await checkBlockIn(root, name, versionDir(root, name, v), port);
		const restore = await stageBlock(root, name, v);
		let lint: Awaited<ReturnType<typeof lintBlock>>;
		try {
			const dir = blockDir(root, name);
			lint = await lintBlock(root, dir, await readdir(dir), { fix: false });
		} finally {
			restore();
		}
		if (!lint.length)
			logger.info(ui.statusLine("warn", "linters", "no stylelint or eslint set up in the project"));
		for (const r of lint)
			logger.info(
				ui.statusLine(
					r.ok ? "pass" : "fail",
					r.tool,
					r.ok ? "passes the project's rules" : r.output,
				),
			);
		events.emit({ type: "draft-check", name, version: v, findings, lint });
		if (findings.some((f) => f.level === "error") || lint.some((r) => !r.ok)) process.exitCode = 1;
	} catch (err) {
		logger.error((err as Error).message);
		process.exitCode = 1;
	}
}

/**
 * `eds draft describe <name> [version]`: the agent writes the pull request's
 * title and description in English, from the version's files and the review
 * rounds (`description` event).
 */
export async function draftDescribe(
	name: string,
	options: { version?: string; agent?: string; model?: string },
): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	const draft = await draftOrExit(root, name);
	if (!draft) return;
	const v =
		parseVersion(options.version) ?? draft.accepted?.version ?? draft.versions.at(-1)?.version;
	if (!v || !draft.versions.some((x) => x.version === v)) {
		logger.error(`Draft "${name}" has no version ${options.version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	const config = await loadConfig(root);
	const agent = await detectAgent(
		(options.agent as AgentType) || (draft.source.agent as AgentType) || config.agent,
	);
	if (!agent) {
		logger.error("No AI agent found (claude, codex, or a local Ollama / oMLX server).");
		process.exitCode = 1;
		return;
	}
	const { askAgent } = await import("../lib/agents/ask.js");
	const { buildDescribePrompt, splitDescription } = await import("../lib/agents/describe.js");
	const model = isLocalAgent(agent.type)
		? (options.model ?? agent.model)
		: (options.model ?? draft.source.model ?? config.model);
	const dir = path.relative(root, versionDir(root, name, v));
	const reply = await askAgent(agent, buildDescribePrompt(draft, v, dir), root, model, {
		contextTokens: config.local?.contextTokens,
		apiKey: config.local?.apiKey,
	});
	const described = reply ? splitDescription(reply) : null;
	if (!described) {
		logger.error("The agent didn't write a pull request description.");
		process.exitCode = 1;
		return;
	}
	events.emit({ type: "description", name, version: v, ...described });
	if (!events.enabled) process.stdout.write(`${described.title}\n\n${described.body}\n`);
}

/** `eds draft reopen <name>`: an accepted draft goes back into review, with its versions and branch. */
export async function draftReopen(name: string): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	if (!(await draftOrExit(root, name))) return;
	const draft = await reopenDraft(root, name);
	events.emit({ type: "reopened", name, version: draft.versions.at(-1)?.version ?? 1 });
	logger.success(`Reopened "${name}": back in review${draft.branch ? ` on ${draft.branch}` : ""}.`);
}

/** `eds draft undo <name>`: take back the latest change, so the draft is as it was before it. */
export async function draftUndo(name: string): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	if (!(await draftOrExit(root, name))) return;
	try {
		const draft = await undoVersion(root, name);
		const version = draft.versions.at(-1)?.version ?? 1;
		events.emit({ type: "undone", name, version });
		logger.success(`Undid the latest change to "${name}": it's back to v${version}.`);
	} catch (err) {
		logger.error((err as Error).message);
		process.exitCode = 1;
	}
}

/**
 * `eds draft update <name>`: merge the default branch's newer commits into
 * draft/<name> and push it; on a conflict the branch stays as it was.
 */
export async function draftUpdate(name: string): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	if (!(await draftOrExit(root, name))) return;
	const { updateFromBase } = await import("../lib/draft-branch.js");
	try {
		const r = await updateFromBase(root, name);
		events.emit({ type: "updated", name, ...r });
		logger.success(
			r.merged
				? `Merged ${r.merged} newer commit${r.merged === 1 ? "" : "s"} into ${r.branch}${r.pushed ? " and pushed it" : ""}.`
				: `${r.branch} is up to date.`,
		);
	} catch (err) {
		const e = err as { stderr?: string; message: string };
		logger.error((e.stderr || e.message).trim().split("\n").pop() ?? e.message);
		process.exitCode = 1;
	}
}

/** `eds draft push <name> [version]` */
export async function draftPushCommand(name: string, options: { version?: string }): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	const draft = await draftOrExit(root, name);
	if (!draft) return;
	const v = parseVersion(options.version) ?? draft.versions.at(-1)?.version;
	if (!v || !draft.versions.some((x) => x.version === v)) {
		logger.error(`Draft "${name}" has no version ${options.version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	await pushDraft(root, name, v);
}

/** `eds draft discard <name>` */
export async function draftDiscard(name: string): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	if (await discardDraft(root, name)) {
		events.emit({ type: "discarded", name });
		logger.success(`Discarded draft "${name}". blocks/ is unchanged.`);
	} else {
		logger.error(`No draft "${name}".`);
		process.exitCode = 1;
	}
}

/** One measurement of a draft version against its design, saved as images under tmp/eds-cli/fidelity/. */
interface Measured {
	percent: number;
	design: { width: number; height: number };
	render: { width: number; height: number };
	/** Design, render and diff images, project-relative. */
	files: [string, string, string];
}

async function measureVersion(
	root: string,
	name: string,
	version: number,
	design: Buffer,
	scale: number,
	port: number,
): Promise<Measured> {
	const { compareToDesign, pngSize } = await import("../lib/fidelity.js");
	const { startBlockFrameServer } = await import("./block/preview.js");
	const { screenshotRoute } = await import("../lib/preview/visual.js");
	const size = await pngSize(design);
	const { server, frame } = await startBlockFrameServer(
		root,
		name,
		versionDir(root, name, version),
		port,
	);
	let render: Buffer;
	try {
		render = await screenshotRoute(
			`${server.url}${frame.slice(1)}`,
			Math.round(size.width / scale),
			`.${name}-wrapper > .${name}`,
			Math.max(900, Math.round(size.height / scale)),
			undefined,
			scale,
		);
	} finally {
		await server.close();
	}
	const result = await compareToDesign(design, render);
	const dir = path.join(root, "tmp", "eds-cli", "fidelity");
	await mkdir(dir, { recursive: true });
	const base = path.join(dir, `${name}-v${version}`);
	const files = [`${base}-design.png`, `${base}-render.png`, `${base}-diff.png`] as const;
	await writeFile(files[0], design);
	await writeFile(files[1], render);
	await writeFile(files[2], result.diffPng);
	return {
		percent: Math.round(result.ratio * 1000) / 10,
		design: result.design,
		render: result.render,
		files: files.map((f) => path.relative(root, f)) as [string, string, string],
	};
}

/** What the agent is asked in a round towards the design: the numbers and where to look. */
function fidelityRequest(m: Measured, target: number, width: number): string {
	const [design, render, diff] = m.files;
	return [
		`Make the block match its design more closely: ${m.percent}% of its content differs from the design, the goal is ${target}% or less.`,
		`Compare the design image ${design} with the block as rendered at ${width}px, ${render}. ${diff} marks every pixel that differs in red.`,
		m.design.height !== m.render.height
			? `The design is ${m.design.height}px tall and the block ${m.render.height}px: fix the spacing and sizes that make the difference.`
			: "",
		"Fix what makes the biggest red areas first: layout, spacing, sizes, font sizes and weights, line heights, colours and images. Keep the block's structure, content model and behaviour as they are.",
	]
		.filter(Boolean)
		.join("\n");
}

/**
 * `eds draft fidelity <name>`: how far a draft version is from its design, as
 * the share of its content that differs from the design's image, rendered at the
 * design's width and scale. With --fix, rounds of the agent work it towards the
 * target, each a new version measured again, until it gets there or the rounds run out.
 */
export async function draftFidelity(
	name: string,
	options: {
		version?: string;
		design?: string;
		scale?: string;
		target?: string;
		port?: string;
		fix?: boolean;
		rounds?: string;
		agent?: string;
		model?: string;
	},
): Promise<void> {
	const root = projectOrExit();
	if (!root) return;
	const draft = await draftOrExit(root, name);
	if (!draft) return;
	let v =
		parseVersion(options.version) ?? draft.accepted?.version ?? draft.versions.at(-1)?.version;
	if (!v || !draft.versions.some((x) => x.version === v)) {
		logger.error(`Draft "${name}" has no version ${options.version ?? ""}.`.trim());
		process.exitCode = 1;
		return;
	}
	const { designImageFor, pngSize } = await import("../lib/fidelity.js");
	const designFile = options.design ? path.resolve(options.design) : designImageFor(root, draft);
	if (!designFile || !existsSync(designFile)) {
		logger.error(
			"No design image for this draft. Give one: --design <exported frame.png> (Figma: Export, PNG).",
		);
		process.exitCode = 1;
		return;
	}
	const scale = Math.min(4, Math.max(1, Number.parseFloat(options.scale ?? "1") || 1));
	const target = Math.max(0, Number.parseFloat(options.target ?? "3") || 3);
	const rounds = options.fix
		? Math.min(5, Math.max(1, Number.parseInt(options.rounds ?? "3", 10) || 3))
		: 0;
	const port = Number.parseInt(options.port ?? "8789", 10) || 8789;
	try {
		let design: Buffer = await readFile(designFile);
		if (/\.svg$/i.test(designFile)) {
			// An SVG export is drawn at its own size, so it compares like a PNG.
			const { screenshotRoute } = await import("../lib/preview/visual.js");
			design = await screenshotRoute(`file://${designFile}`, 1440, "svg", 900, undefined, scale);
		}
		const width = Math.round((await pngSize(design)).width / scale);
		const report = (m: Measured, version: number) => {
			events.emit({
				type: "fidelity",
				name,
				version,
				percent: m.percent,
				target,
				width,
				scale,
				design: { file: path.relative(root, designFile), ...m.design },
				render: m.render,
				files: [...m.files],
			});
			logger.info(
				(m.percent <= target ? chalk.green : chalk.yellow)(
					`  v${version}: ${m.percent}% of the content differs from the design (target ${target}% or less)`,
				),
			);
		};
		logger.info(ui.heading(`${name} against its design`, `${width}px at ${scale}x`));
		let m = await measureVersion(root, name, v, design, scale, port);
		report(m, v);
		let best = { version: v, percent: m.percent };
		for (let round = 1; round <= rounds && m.percent > target; round++) {
			logger.info(chalk.dim(`  Round ${round} of ${rounds} towards the design`));
			await draftRefine(name, fidelityRequest(m, target, width), {
				version: String(v),
				agent: options.agent,
				model: options.model,
			});
			const next = (await readDraft(root, name))?.versions.at(-1)?.version;
			if (!next || next === v) {
				logger.warn("The round made no new version; stopping.");
				break;
			}
			v = next;
			m = await measureVersion(root, name, v, design, scale, port);
			report(m, v);
			if (m.percent < best.percent) best = { version: v, percent: m.percent };
		}
		// A round can make it worse: name the closest version, so it can be the one accepted.
		if (rounds && best.version !== v)
			logger.info(
				chalk.yellow(
					`  The closest is v${best.version} at ${best.percent}%: eds draft accept ${name} ${best.version}`,
				),
			);
		if (m.design.height !== m.render.height)
			logger.info(
				chalk.dim(
					`  The design is ${m.design.height}px tall, the block ${m.render.height}px: the gap counts as different.`,
				),
			);
		logger.info(chalk.dim(`  Design, render and diff: ${m.files.join(", ")}`));
	} catch (err) {
		logger.error((err as Error).message);
		process.exitCode = 1;
	}
}
