import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AgentInfo } from "../../types/index.js";
import { events } from "../events.js";
import { refuseLinksOut } from "../inside.js";
import { logger } from "../logger.js";
import { claudeCanConfine, confinedOnly, confinedToProject } from "./confine.js";
import { withoutTokens } from "./env.js";
import { BLOCK_NAME, NEVER_FOR_CLAUDE, renderClaudeStream } from "./invoke.js";
import { type LinkedRepo, linkedToolRules } from "./linked.js";
import { chatLocal, isLocalAgent, LOCAL_DEFAULT_URLS, type LocalAgentType } from "./local.js";
import { sandboxed } from "./os-sandbox.js";

/**
 * `eds ask`: one read-only agent turn about the project. It keeps no state: a
 * caller with a conversation (aem-eds-studio's chat) passes the earlier turns
 * and attachments in, and keeps them itself. The agent may propose one action
 * for the caller to confirm; eds never runs it.
 */

export interface AskInput {
	message: string;
	history?: Array<{ role: "user" | "agent"; text: string }>;
	attachments?: Array<{ title: string; text: string }>;
	/** The action proposed under the last answer, still waiting for the developer's yes. */
	pending?: AskAction;
	/** Actions the caller can run beyond the first ones, so an older caller never gets one it can't. */
	actions?: string[];
	/** Other repositories the project works with. */
	linked?: LinkedRepo[];
}

export type AskAction =
	| { type: "block"; design: string; name: string }
	| { type: "refine"; name: string; feedback: string }
	/** A change to a page's content in DA or AEM, for eds content propose. */
	| { type: "content"; path: string; change: string }
	/** A change to any project files, for eds change propose. */
	| { type: "change"; change: string };

const ACTION_FENCE = /```eds-action\s*\n([\s\S]*?)\n```\s*$/;

/**
 * `changeable` are the open drafts and the blocks in `blocks/`: the only names
 * a `refine` can take. Anything else is a new block, which needs a design link.
 */
export function buildAskPrompt(
	input: AskInput,
	changeable: string[] = [],
	/** The project's pages are in DA, or in AEM the caller can reach, so a change to a page's content can be proposed. */
	contentPages = false,
	/** The caller and the agent can change any project file (eds change propose). */
	anyFile = false,
	/** The agent reads files itself, so it can open the linked repositories too (a local model can't). */
	readsLinked = true,
): string {
	const parts = [
		"You help a developer with the AEM Edge Delivery Services project in the current folder.",
		"Answer the latest message. You may read the project's files; you can't change them.",
		"Be concise and concrete.",
		"",
		"If the developer wants something the studio can do, end your answer with one block like this and nothing after it:",
		"```eds-action",
		'{"type":"block","design":"<design URL>","name":"<block-name>"}',
		"```",
		'to build a block from a design, or {"type":"refine","name":"<block-name>","feedback":"<what to change>"} to change a block or draft that exists.',
		"Only propose it: the developer confirms before anything runs, so never say it is done.",
		changeable.length
			? `Blocks and drafts you may propose to change: ${changeable.join(", ")}. A change needs no design. Never propose "refine" for any other name.`
			: 'There are no blocks or drafts yet, so never propose "refine".',
		...(anyFile
			? [
					'For any other change to the project\'s files, propose {"type":"change","change":"<what to change, complete enough to work from>"}: a new block without a design link (from a description or a script they give), styles, scripts, Universal Editor models, or several blocks at once. An agent makes it on a copy and the developer accepts the diff. Never send them to a terminal or another tool to edit files. Commands (npm, git) don\'t run here, so don\'t offer to run any.',
				]
			: [
					"A new block needs a design link (Figma, Framer, Stitch or any web page). Without one, ask the developer for it instead of proposing anything.",
				]),
		...(contentPages
			? [
					'To change the words, links or blocks on one of the site\'s pages (its content, not the code), propose {"type":"content","path":"/<page path>","change":"<what to change, in the person\'s words>"}. Ask which page if the message doesn\'t say.',
				]
			: []),
	];
	if (input.linked?.length)
		parts.push(
			"",
			"## Repositories this project works with",
			...input.linked.map(
				(l) => `- ${l.name}${readsLinked ? ` in ${l.path}` : ""}${l.note ? `: ${l.note}` : ""}`,
			),
			readsLinked
				? "You may read them; look there when the question reaches beyond this project, and name the repository with every file you mention from it."
				: "You can't read their files. Say so when an answer depends on them.",
			"An action you propose changes only the project in the current folder. When another repository needs a change, say which one and what to change there.",
		);
	if (input.pending)
		parts.push(
			"",
			`Your last answer proposed this, and it waits for the developer's yes: ${JSON.stringify(input.pending)}`,
			'If the latest message just accepts it (yes, ok, do it, go ahead, in any language) and asks for nothing else, end your answer with ```eds-action\n{"type":"accept"}\n``` and nothing after it. If it accepts with a change, propose the changed action instead. Otherwise propose nothing about it.',
		);
	for (const a of input.attachments ?? []) parts.push("", `## Attached: ${a.title}`, a.text);
	if (input.history?.length) {
		parts.push("", "## The conversation so far");
		for (const turn of input.history)
			parts.push(`${turn.role === "user" ? "Developer" : "You"}: ${turn.text}`);
	}
	parts.push("", "## Latest message", input.message);
	return parts.join("\n");
}

/** The action as eds accepts it from an agent or a caller, or undefined when it isn't one. */
export function validAction(raw: unknown): AskAction | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const a = raw as Record<string, unknown>;
	if (a.type === "change")
		return typeof a.change === "string" && a.change.trim()
			? { type: "change", change: a.change.trim().slice(0, 8000) }
			: undefined;
	if (a.type === "content")
		return typeof a.path === "string" &&
			/^\/[a-z0-9/_-]*$/i.test(a.path) &&
			!a.path.includes("..") &&
			typeof a.change === "string" &&
			a.change.trim()
			? { type: "content", path: a.path, change: a.change.trim().slice(0, 2000) }
			: undefined;
	const name = typeof a.name === "string" && BLOCK_NAME.test(a.name) ? a.name : undefined;
	if (!name) return undefined;
	if (a.type === "block" && typeof a.design === "string" && /^https?:\/\//.test(a.design))
		return { type: "block", design: a.design, name };
	if (a.type === "refine" && typeof a.feedback === "string" && a.feedback.trim())
		return { type: "refine", name, feedback: a.feedback.trim() };
	return undefined;
}

/**
 * The answer without its action block, and the action when it is a valid one.
 * Given what can be changed, a `refine` naming anything else is dropped, and so
 * is a `change` the caller can't run.
 * `accepts` is set only when an action was pending and the agent said the
 * message accepts it: the caller then runs that action, never a new one.
 */
export function splitAction(
	reply: string,
	changeable?: string[],
	pending?: AskAction,
	anyFile = false,
): { text: string; action?: AskAction; accepts?: true } {
	const m = reply.trimEnd().match(ACTION_FENCE);
	if (!m) return { text: reply.trim() };
	let action: AskAction | undefined;
	try {
		const raw = JSON.parse(m[1]) as { type?: unknown };
		if (raw?.type === "accept")
			return pending
				? { text: reply.trimEnd().slice(0, m.index).trim(), accepts: true }
				: { text: reply.trimEnd().slice(0, m.index).trim() };
		action = validAction(raw);
		if (action?.type === "refine" && changeable && !changeable.includes(action.name))
			action = undefined;
		if (action?.type === "change" && !anyFile) action = undefined;
	} catch {
		// Not JSON: shown as text, nothing proposed.
	}
	return action
		? { text: reply.trimEnd().slice(0, m.index).trim(), action }
		: { text: reply.trim() };
}

/**
 * Run one turn and return the agent's reply, or null when it couldn't answer.
 * Read-only, unless `write` is set: then `cwd` is a copy the agent may edit
 * (Claude Code and Codex only, see eds change).
 */
export async function askAgent(
	agent: AgentInfo,
	prompt: string,
	cwd: string,
	model: string | undefined,
	options: {
		contextTokens?: number;
		apiKey?: string;
		write?: boolean;
		linked?: LinkedRepo[];
	} = {},
): Promise<string | null> {
	const { execa } = await import("execa");
	if (confinedOnly() && !(await confinedToProject(agent.type))) {
		logger.error(
			`${agent.type} can read files outside this project, and EDS_CONFINED_ONLY=1 allows only agents that can't. Use Claude Code (a version with --restricted) or a local model.`,
		);
		return null;
	}

	if (isLocalAgent(agent.type)) {
		const type = agent.type as LocalAgentType;
		const name = model ?? agent.model;
		if (!name) throw new Error("No model chosen for the local server - set local.model in config.");
		const reply = await chatLocal({
			type,
			baseUrl: agent.baseUrl ?? LOCAL_DEFAULT_URLS[type],
			model: name,
			prompt,
			apiKey: options.apiKey,
			contextTokens: options.contextTokens,
		});
		events.emit({
			type: "agent-result",
			agent: type,
			models: [name],
			...(reply.promptTokens || reply.outputTokens
				? {
						tokens: {
							input: reply.promptTokens ?? 0,
							output: reply.outputTokens ?? 0,
							cacheRead: 0,
							cacheWrite: 0,
						},
					}
				: {}),
		});
		return reply.text;
	}

	const linked = options.linked ?? [];
	switch (agent.type) {
		case "claude": {
			const rules = linkedToolRules(linked);
			const sub = execa(
				agent.path,
				[
					"-p",
					"--model",
					model ?? "sonnet",
					"--output-format",
					"stream-json",
					"--verbose",
					...((await claudeCanConfine()) ? ["--restricted"] : []),
					...(linked.length ? ["--add-dir", ...linked.map((l) => l.path)] : []),
					"--allowedTools",
					[
						"Read(./**)",
						...rules.allow,
						"Glob",
						"Grep",
						...(options.write ? ["Edit(./**)"] : []),
					].join(","),
					"--disallowedTools",
					[
						...NEVER_FOR_CLAUDE,
						...rules.deny,
						...(options.write ? [] : ["Edit", "Write", "NotebookEdit"]),
					].join(","),
				],
				{ cwd, buffer: false, input: prompt, stdio: ["pipe", "pipe", "inherit"] },
			);
			return (await renderClaudeStream(sub, cwd)) ?? null;
		}
		case "codex": {
			// Codex prints its work as it goes; the last message, the answer, goes to a file.
			const out = path.join(cwd, "tmp", "eds-cli", `ask-${Date.now()}.md`);
			await mkdir(path.dirname(out), { recursive: true });
			const args = [
				"exec",
				"--sandbox",
				options.write ? "workspace-write" : "read-only",
				"--skip-git-repo-check",
				"--output-last-message",
				out,
				...(model ? ["--model", model] : []),
				"-",
			];
			const run = sandboxed(agent.path, args, {
				project: cwd,
				linked: linked.map((l) => l.path),
				writable: [options.write ? cwd : path.dirname(out)],
				agentDirs: [".codex"],
				binary: agent.path,
			}) ?? { file: agent.path, args };
			await execa(run.file, run.args, {
				cwd,
				...withoutTokens(),
				input: prompt,
				stdout: process.stderr,
				stderr: "inherit",
			});
			// The answer's file is the agent's own: it may be a link by now.
			refuseLinksOut(cwd);
			events.emit({ type: "agent-result", agent: "codex" });
			return await readFile(out, "utf-8");
		}
		default:
			logger.error(
				"Cursor can't answer here: its command hands the prompt to the Cursor app, and eds can't read the reply back. Use Claude Code, Codex or a local model.",
			);
			return null;
	}
}
