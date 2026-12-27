import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { askAgent } from "../lib/agents/ask.js";
import { detectAgent } from "../lib/agents/detect.js";
import { BLOCK_NAME } from "../lib/agents/invoke.js";
import { isLocalAgent } from "../lib/agents/local.js";
import { loadConfig } from "../lib/config.js";
import { blockDir, readDraft, versionDir } from "../lib/draft.js";
import { events } from "../lib/events.js";
import { buildTestsPrompt, parseTestCases } from "../lib/issue-tests.js";
import { buildIssuePrompt, ISSUE_KINDS, type IssueNotes, parseIssue } from "../lib/issue-write.js";
import { logger } from "../lib/logger.js";
import { findProjectRoot } from "../lib/project.js";
import type { AgentType } from "../types/index.js";

interface AgentOptions {
	agent?: string;
	model?: string;
}

interface IssueOptions extends AgentOptions {
	input?: string;
	kind?: string;
	title?: string;
	notes?: string;
}

interface TestsOptions extends AgentOptions {
	block: string;
	problem: string;
	element?: string;
	device?: string;
}

/** One read-only turn with the chosen agent. Null, with the error logged, when there is no answer. */
async function askOnce(root: string, prompt: string, options: AgentOptions) {
	const config = await loadConfig(root);
	const agent = await detectAgent((options.agent as AgentType) || config.agent);
	if (!agent) {
		logger.error("No AI agent found (claude, codex, or a local Ollama / oMLX server).");
		return null;
	}
	const model = isLocalAgent(agent.type)
		? (options.model ?? agent.model)
		: (options.model ?? config.model);
	return askAgent(agent, prompt, root, model, {
		contextTokens: config.local?.contextTokens,
		apiKey: config.local?.apiKey,
	});
}

/**
 * Attached files the agent may read: relative paths inside the project only, since
 * the agent's file tools can't reach anything else.
 */
function insideProject(paths: unknown[]): string[] {
	return paths
		.filter((p): p is string => typeof p === "string")
		.filter((p) => !path.isAbsolute(p) && !p.split(/[\\/]/).includes(".."))
		.slice(0, 10);
}

/** The notes from `--input` (a JSON file) or the flags. */
async function readNotes(o: IssueOptions): Promise<IssueNotes | null> {
	const raw = o.input ? (JSON.parse(await readFile(o.input, "utf-8")) as Partial<IssueNotes>) : o;
	const kind = ISSUE_KINDS.find((k) => k === raw.kind) ?? null;
	const title = typeof raw.title === "string" ? raw.title.trim() : "";
	if (!kind || !title) return null;
	const notes = typeof (raw as IssueNotes).notes === "string" ? (raw as IssueNotes).notes : "";
	const { block, current, change, attachments, template } = raw as IssueNotes;
	return {
		kind,
		title,
		notes,
		...(typeof template?.sections === "string"
			? {
					template: {
						sections: template.sections.slice(0, 4000),
						...(typeof template.rules === "string" ? { rules: template.rules.slice(0, 2000) } : {}),
					},
				}
			: {}),
		...(block && /^[a-z0-9-]+$/.test(block.name) ? { block } : {}),
		...(current && typeof current.title === "string" && typeof current.body === "string" && change
			? { current, change: String(change).slice(0, 2000) }
			: {}),
		...(Array.isArray(attachments) ? { attachments: insideProject(attachments) } : {}),
	};
}

/** `eds issue write`: an issue's title and body, written by the agent from a person's notes. */
export async function issueWrite(options: IssueOptions): Promise<void> {
	const root = findProjectRoot(process.cwd()) ?? process.cwd();
	const notes = await readNotes(options);
	if (!notes) {
		logger.error(
			'Give a kind and a title: eds issue write --kind epic|feature|bug|task --title "..." --notes "..."',
		);
		process.exitCode = 1;
		return;
	}
	const reply = await askOnce(root, buildIssuePrompt(notes), options);
	if (reply === null) {
		process.exitCode = 1;
		return;
	}
	const issue = parseIssue(reply, notes.title);
	events.emit({ type: "issue-draft", kind: notes.kind, ...issue });
	if (!events.enabled) process.stdout.write(`${issue.title}\n\n${issue.body}\n`);
}

/** Where a block's code is, relative to the project: its latest draft, else `blocks/<name>`. */
async function blockCode(root: string, name: string): Promise<string | null> {
	const draft = await readDraft(root, name);
	const version = draft?.accepted?.version ?? draft?.versions.at(-1)?.version;
	const dirs = [...(version ? [versionDir(root, name, version)] : []), blockDir(root, name)];
	const dir = dirs.find((d) => existsSync(d));
	return dir ? path.relative(root, dir).split(path.sep).join("/") : null;
}

/** `eds issue tests`: scenarios and edge cases for a bug, suggested by the agent. */
export async function issueTests(options: TestsOptions): Promise<void> {
	const root = findProjectRoot(process.cwd()) ?? process.cwd();
	const { block, problem, element, device } = options;
	const code = BLOCK_NAME.test(block) ? await blockCode(root, block) : null;
	if (!code || !problem.trim()) {
		logger.error(code ? "Say what's wrong: --problem" : `There's no block or draft "${block}".`);
		process.exitCode = 1;
		return;
	}
	const reply = await askOnce(
		root,
		buildTestsPrompt({ block, code, problem, element, device }),
		options,
	);
	const cases = reply === null ? [] : parseTestCases(reply);
	if (!cases.length) {
		if (reply !== null) logger.error("The agent suggested nothing to test. Try again.");
		process.exitCode = 1;
		return;
	}
	events.emit({ type: "test-cases", block, cases });
	if (events.enabled) return;
	for (const c of cases)
		process.stdout.write(`${c.kind === "edge" ? "Edge case" : "Scenario"}: ${c.text}\n`);
}
