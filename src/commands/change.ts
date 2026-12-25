import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { askAgent } from "../lib/agents/ask.js";
import { buildChangePrompt, type ChangeInput, splitChangeAnswer } from "../lib/agents/change.js";
import { detectAgent } from "../lib/agents/detect.js";
import {
	acceptChange,
	type Change,
	changeDiff,
	changeRound,
	discardChange,
	readChange,
} from "../lib/change.js";
import { loadConfig } from "../lib/config.js";
import { badBranchName } from "../lib/draft-branch.js";
import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { findProjectRoot } from "../lib/project.js";
import type { AgentType } from "../types/index.js";

interface RoundOptions {
	agent?: string;
	model?: string;
	input?: string;
}

/** How much of a diff goes in one event; the files and their line counts are always complete. */
const DIFF_LIMIT = 400_000;

function fail(message: string): void {
	logger.error(message);
	process.exitCode = 1;
}

function projectRoot(): string | null {
	const root = findProjectRoot();
	if (!root) fail("Not inside an EDS project (no EDS project markers found).");
	return root ?? null;
}

async function open(id: string): Promise<{ root: string; change: Change } | null> {
	const root = projectRoot();
	if (!root) return null;
	const change = await readChange(root, id);
	if (change) return { root, change };
	fail(`No change "${id}". Make one with: eds change propose "<what to change>"`);
	return null;
}

/** The request from the argument, or with the conversation it came from in `--input`. */
async function readInput(root: string, request: string | undefined, file?: string) {
	const raw = file ? (JSON.parse(await readFile(file, "utf-8")) as Partial<ChangeInput>) : {};
	const input: ChangeInput = {
		request: String(raw.request ?? request ?? "").trim(),
		history: raw.history?.filter(
			(t) => (t?.role === "user" || t?.role === "agent") && typeof t.text === "string",
		),
		files: raw.files?.filter((f) => {
			const inside = path.relative(path.join(root, "tmp", "eds-cli"), path.resolve(root, f));
			return !inside.startsWith("..") && !path.isAbsolute(inside) && existsSync(path.join(root, f));
		}),
	};
	return input;
}

async function show(root: string, change: Change): Promise<void> {
	const { files, diff } = await changeDiff(root, change);
	const { id, status, note, title, skipped, warnings, branch } = change;
	events.emit({
		type: "change",
		id,
		status,
		title,
		note,
		files,
		diff: diff.slice(0, DIFF_LIMIT),
		...(diff.length > DIFF_LIMIT ? { cut: true } : {}),
		skipped,
		warnings,
		...(branch ? { branch } : {}),
	});
	if (events.enabled) return;
	process.stdout.write(`${diff}\n`);
	if (note) logger.info(`\n${note}`);
	for (const f of skipped) logger.warn(`Left out, an agent may not change it: ${f}`);
	for (const w of warnings) logger.warn(w);
	if (!files.length) logger.info("The agent changed no files.");
	else if (status === "open")
		logger.info(
			chalk.dim(
				`\n  Your files are untouched. eds change accept ${id} --branch feature/EDS-1, eds change refine ${id} "…" or eds change discard ${id}`,
			),
		);
}

async function round(
	root: string,
	request: string | undefined,
	options: RoundOptions,
	previous?: Change,
): Promise<void> {
	const input = await readInput(root, request, options.input);
	if (!input.request) return fail('Say what to change: eds change propose "<what to change>"');
	const config = await loadConfig(root);
	const agent = await detectAgent((options.agent as AgentType) || config.agent);
	if (!agent) return fail("No AI agent found (claude or codex).");
	if (!canChangeFiles(agent.type))
		return fail(
			`${agent.type} can't change project files here. Use Claude Code or Codex: --agent claude.`,
		);
	const change = await changeRound(
		root,
		input.request,
		input.files ?? [],
		async (copy) => {
			const reply = await askAgent(
				agent,
				buildChangePrompt(input, previous?.requests),
				copy,
				options.model ?? config.model,
				{ write: true },
			);
			return reply === null ? null : splitChangeAnswer(reply);
		},
		previous,
	);
	if (!change) return fail("The agent didn't finish the change. Nothing was kept.");
	await show(root, change);
}

/** Only agents that eds can keep inside a copy, and that edit files themselves. */
export const canChangeFiles = (agent: AgentType) => agent === "claude" || agent === "codex";

/** `eds change propose "<request>"`: the agent makes the change on a copy, shown as a diff. */
export async function changePropose(
	request: string | undefined,
	options: RoundOptions,
): Promise<void> {
	const root = projectRoot();
	if (root) await round(root, request, options);
}

/** `eds change refine <id> "<request>"`: one more round on the same copy. */
export async function changeRefine(
	id: string,
	request: string | undefined,
	options: RoundOptions,
): Promise<void> {
	const found = await open(id);
	if (!found) return;
	if (found.change.status === "accepted")
		return fail(`This change is on ${found.change.branch} already. Propose a new one.`);
	await round(found.root, request, options, found.change);
}

/** `eds change show <id>` */
export async function changeShow(id: string): Promise<void> {
	const found = await open(id);
	if (found) await show(found.root, found.change);
}

/** `eds change accept <id>`: commit it on a branch and push it. */
export async function changeAccept(id: string, options: { branch?: string }): Promise<void> {
	const branch = options.branch ?? `change/${id}`;
	const bad = badBranchName(branch);
	if (bad) return fail(bad);
	const found = await open(id);
	if (!found) return;
	const { root, change } = found;
	try {
		const r = await acceptChange(root, change, branch);
		events.emit({
			type: "change-accepted",
			id,
			...r,
			title: change.title,
			body: change.description,
		});
		logger.success(
			r.pushed
				? `Pushed to ${branch}. Open a pull request from it.`
				: `Committed on ${branch} (origin isn't on GitHub, so it wasn't pushed).`,
		);
	} catch (err) {
		const e = err as { stderr?: string; message: string };
		fail(`Accept failed: ${(e.stderr || e.message).trim().split("\n").pop()}`);
	}
}

/** `eds change discard <id>` */
export async function changeDiscard(id: string): Promise<void> {
	const found = await open(id);
	if (!found) return;
	await discardChange(found.root, found.change);
	events.emit({ type: "discarded", name: id });
	logger.success(`Discarded ${id}. Your files stay as they were.`);
}
