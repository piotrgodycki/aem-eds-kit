import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import type { ResultPromise } from "execa";
import type { AgentInfo } from "../../types/index.js";
import { events, type PlanLimit, type TokenUsage } from "../events.js";
import { refuseLinksOut } from "../inside.js";
import { logger } from "../logger.js";
import * as ui from "../ui.js";
import { claudeCanConfine, confinedOnly, confinedToProject } from "./confine.js";
import { withoutTokens } from "./env.js";
import {
	chatLocal,
	currentBlockFiles,
	DEFAULT_CONTEXT_TOKENS,
	estimateTokens,
	fileContract,
	isLocalAgent,
	LOCAL_DEFAULT_URLS,
	LOCAL_NAMES,
	type LocalAgentType,
	type LocalImage,
	parseFiles,
	writeBlockFiles,
} from "./local.js";
import { sandboxed } from "./os-sandbox.js";

/**
 * Save a prompt to a temp file and return its path.
 */
export async function savePromptToFile(prompt: string, projectRoot?: string): Promise<string> {
	// Prefer a project-local `tmp/` (gitignored) over the system temp dir, so
	// generated prompts land somewhere visible next to the project.
	const base = projectRoot ? path.join(projectRoot, "tmp") : tmpdir();
	const dir = path.join(base, "eds-cli");
	await mkdir(dir, { recursive: true });
	const filename = `from-design-${Date.now()}.md`;
	const filePath = path.join(dir, filename);
	await writeFile(filePath, prompt, "utf-8");
	return filePath;
}

/**
 * Largest prompt passed to an agent as a command-line argument. Linux caps a
 * single argument at 128 KB (spawn fails with E2BIG past it); stay well under.
 */
export const MAX_ARGV_PROMPT_BYTES = 96 * 1024;

/**
 * The prompt text for Cursor, which only takes it as an argument. A prompt too
 * large for argv is replaced by a short instruction to read the saved prompt
 * file. So is every prompt on Windows, where `cursor` is a batch file and
 * cmd.exe would interpret text that came from a design.
 */
export function argvPrompt(
	prompt: string,
	promptFile: string,
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform !== "win32" && Buffer.byteLength(prompt, "utf-8") <= MAX_ARGV_PROMPT_BYTES)
		return prompt;
	return `Your full task is in the file ${promptFile}. Read that whole file first and follow its instructions exactly - it replaces this message.`;
}

export const BLOCK_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** What Claude Code may never do in an eds run: a shell, the web, read secrets, or configure tools. */
export const NEVER_FOR_CLAUDE = [
	"Bash",
	"WebFetch",
	"WebSearch",
	"Read(./.env*)",
	"Read(./**/.env*)",
	"Read(./**/*.pem)",
	"Read(./**/*.key)",
	"Read(./**/.npmrc)",
	"Read(./.git/**)",
	"Read(~/.ssh/**)",
	"Read(~/.aws/**)",
	"Read(~/.gnupg/**)",
	// A linter would run these as code (see isToolConfig in project-lint.ts).
	"Edit(./**/.*)",
	"Edit(./**/*.config.*)",
	"Edit(./**/package.*)",
];

/** The project folders an agent may write in a generation run. */
function writableDirs(blockName?: string): string[] {
	const block = blockName && BLOCK_NAME.test(blockName) ? `blocks/${blockName}` : "blocks";
	return [block, "tmp/eds-cli/design-cache"];
}

/**
 * Claude Code permission rules for a generation run. The design (a scraped
 * page, Figma data, an SVG) goes into the prompt, so a hostile one could try to
 * steer the agent: it may only write the block's folder and the design cache,
 * read the project, and never read secrets or use a shell or the web. Deny
 * rules win over the user's own allow rules.
 */
export function claudeToolRules(
	mcpServers: string[],
	blockName?: string,
): { allow: string[]; deny: string[] } {
	return {
		allow: [
			...new Set(mcpServers.map((s) => `mcp__${s}`)),
			"Read(./**)",
			// Edit rules cover every file-writing tool (Edit, Write, MultiEdit).
			...writableDirs(blockName).map((dir) => `Edit(./${dir}/**)`),
		],
		deny: NEVER_FOR_CLAUDE,
	};
}

/**
 * Invoke an AI agent with the given prompt file.
 * Returns true if the agent ran successfully.
 */
export async function invokeAgent(
	agent: AgentInfo,
	promptFile: string,
	cwd: string,
	/**
	 * Model to run with (agent-specific alias or full id). Defaults to a fast
	 * model for codegen: block generation is structured, bounded work, so we
	 * avoid paying Opus-grade latency for it.
	 */
	model?: string,
	/** What a local model needs that a CLI agent reads for itself. */
	local?: LocalRunContext,
): Promise<boolean> {
	const { execa } = await import("execa");
	const prompt = await readFile(promptFile, "utf-8");
	if (confinedOnly() && !(await confinedToProject(agent.type))) {
		logger.error(
			`${agent.type} can read files outside this project, and EDS_CONFINED_ONLY=1 allows only agents that can't. Use Claude Code (a version with --restricted) or a local model.`,
		);
		return false;
	}

	try {
		if (isLocalAgent(agent.type)) return await runLocalAgent(agent, prompt, cwd, model, local);
		switch (agent.type) {
			case "claude": {
				logger.info(`Running Claude Code ${chalk.dim("- live log:")}`);
				// Grant Figma MCP at the server level (`mcp__<server>` allows all of
				// its tools). We grant a *superset*, not just the detected server:
				// a user may have several Figma servers configured where the first
				// one found is stale/disconnected (e.g. a dead `figma-sse` alongside
				// a live plugin). Granting every known variant lets the agent fall
				// through to whichever one actually responds. Granting a server that
				// doesn't exist is harmless.
				const figmaServers = [
					...(agent.figmaMcpServerName ? [agent.figmaMcpServerName] : []),
					"figma-sse",
					"figma-desktop",
					"figma",
					"Figma",
					"plugin_figma_figma", // Claude Code plugin: plugin:figma:figma
				];
				const rules = claudeToolRules(figmaServers, local?.blockName);
				// Stream JSON events so we can render a live, colour-coded log of
				// what the agent is doing (tool calls, Figma MCP reads, file writes)
				// instead of a silent "this may take a minute".
				// Default to the fastest model (Haiku) for block generation: it's
				// structured, bounded codegen, so we don't pay Opus/Sonnet latency.
				// Override per-project via `.edsrc.json` → `"model"`.
				const claudeModel = model ?? "haiku";
				// The prompt goes in on stdin, not argv: a scraped full page embeds a
				// spec well past Linux's 128 KB per-argument limit (spawn E2BIG).
				const sub = execa(
					agent.path,
					[
						"-p",
						"--model",
						claudeModel,
						"--output-format",
						"stream-json",
						"--verbose",
						// Keeps the file tools inside the project, where Claude Code has it.
						...((await claudeCanConfine()) ? ["--restricted"] : []),
						"--allowedTools",
						rules.allow.join(","),
						"--disallowedTools",
						rules.deny.join(","),
					],
					{ cwd, buffer: false, input: prompt, stdio: ["pipe", "pipe", "inherit"] },
				);
				await renderClaudeStream(sub, cwd);
				break;
			}
			case "cursor": {
				logger.info("Running Cursor agent...");
				await execa(agent.path, ["--prompt", argvPrompt(prompt, promptFile)], {
					cwd,
					// With --json, stdout carries the event stream; the agent prints to stderr.
					stdio: events.enabled ? ["inherit", 2, "inherit"] : "inherit",
				});
				break;
			}
			case "codex": {
				logger.info("Running Codex...");
				// `codex exec` runs without a terminal; the prompt goes in on stdin ("-").
				// Codex's own sandbox only limits what it writes, so eds runs it in an
				// OS sandbox that hides the rest of home (see os-sandbox.ts).
				const codexArgs = ["exec", "--sandbox", "workspace-write", "--skip-git-repo-check", "-"];
				const writable = writableDirs(local?.blockName).map((dir) => path.join(cwd, dir));
				// The sandbox can only open up folders that exist.
				for (const dir of writable) await mkdir(dir, { recursive: true });
				const run = sandboxed(agent.path, codexArgs, {
					project: cwd,
					writable,
					agentDirs: [".codex"],
					binary: agent.path,
				}) ?? { file: agent.path, args: codexArgs };
				await execa(run.file, run.args, {
					cwd,
					...withoutTokens(),
					input: prompt,
					// With --json, stdout carries the event stream; the agent prints to stderr.
					stdout: events.enabled ? process.stderr : "inherit",
					stderr: "inherit",
				});
				break;
			}
		}
		return true;
	} catch (err) {
		// execa's message echoes the whole command line - with the prompt as an
		// argument that's the entire prompt. Keep the first line, capped.
		const msg = (err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 300);
		logger.error(`Agent ${agent.type} failed: ${msg}`);
		return false;
	} finally {
		// eds isn't confined as the agent is, so it must not follow a link the agent left.
		refuseLinksOut(cwd);
	}
}

// Local model servers (Ollama / oMLX / OpenAI-compatible)

interface LocalRunContext {
	blockName: string;
	/** Project-relative path of a local design export (SVG embedded, PNG/JPG attached). */
	designFile?: string;
	/** A refine pass: send the block's current files along. */
	refine?: boolean;
	/** Context to request (Ollama num_ctx). */
	contextTokens?: number;
	apiKey?: string;
}

const IMAGE_MIME: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
};

/**
 * Run a local model: it gets the whole prompt (plus the SVG text or the image,
 * plus the current files on a refine), streams a reply with every file in the
 * `=== FILE: … ===` format, and the CLI writes those files into blocks/<name>/.
 */
async function runLocalAgent(
	agent: AgentInfo,
	prompt: string,
	cwd: string,
	modelOverride: string | undefined,
	ctx: LocalRunContext | undefined,
): Promise<boolean> {
	const type = agent.type as LocalAgentType;
	const blockName = ctx?.blockName;
	if (!blockName) throw new Error("A local model needs the block name to save its files.");
	const model = modelOverride ?? agent.model;
	if (!model)
		throw new Error(`No model chosen for ${LOCAL_NAMES[type]} - set local.model in config.`);

	let full = prompt;
	const images: LocalImage[] = [];
	if (ctx?.designFile) {
		const abs = path.resolve(cwd, ctx.designFile);
		const ext = path.extname(abs).toLowerCase();
		if (ext === ".svg") {
			full += `\n\n## The design (${ctx.designFile})\n\`\`\`svg\n${await readFile(abs, "utf-8")}\n\`\`\``;
		} else if (IMAGE_MIME[ext]) {
			images.push({ data: await readFile(abs), mime: IMAGE_MIME[ext] });
			full += `\n\n## The design\nThe design (${ctx.designFile}) is attached as an image. A model without vision can't see it - use a vision model (e.g. qwen2.5vl, llama3.2-vision).`;
		}
	}
	if (ctx?.refine) {
		full += `\n\n## The block as it is now\nChange these files; reply with every file you change, complete.\n\n${await currentBlockFiles(cwd, blockName)}`;
	}
	full += fileContract(blockName);

	const contextTokens = ctx?.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
	const need = estimateTokens(full) + images.length * 1500 + 6000;
	if (need > contextTokens) {
		logger.warn(
			`The prompt needs about ${need} tokens of context but ${contextTokens} are configured - raise local.contextTokens${type === "ollama" ? "" : " and the server's own context length"}, or use a smaller design.`,
		);
	}

	const ora = (await import("ora")).default;
	const start = Date.now();
	const elapsed = () => `${Math.round((Date.now() - start) / 1000)}s`;
	logger.info(`Running ${LOCAL_NAMES[type]} ${chalk.dim(`${model} · ${agent.baseUrl}`)}`);
	const spinner = ora({
		text: `waiting for the model  ${chalk.dim(elapsed())}`,
		color: "yellow",
	}).start();
	let chars = 0;
	const timer = setInterval(() => {
		spinner.text = `${chars ? `writing · ${chars} chars` : "reading the prompt"}  ${chalk.dim(elapsed())}`;
	}, 300);
	let reply: Awaited<ReturnType<typeof chatLocal>>;
	try {
		reply = await chatLocal({
			type,
			baseUrl: agent.baseUrl ?? LOCAL_DEFAULT_URLS[type],
			model,
			prompt: full,
			images,
			apiKey: ctx?.apiKey,
			contextTokens: Math.max(contextTokens, type === "ollama" ? need : 0),
			onToken: (t) => {
				chars += t.length;
			},
		});
	} finally {
		clearInterval(timer);
		spinner.stop();
	}

	// Keep the raw reply next to the prompt for debugging.
	const replyFile = path.join(cwd, "tmp", "eds-cli", `local-reply-${Date.now()}.md`);
	await mkdir(path.dirname(replyFile), { recursive: true });
	await writeFile(replyFile, reply.text, "utf-8");

	const files = parseFiles(reply.text);
	const { written, rejected } = await writeBlockFiles(cwd, blockName, files);
	const stats = [
		elapsed(),
		reply.outputTokens ? `${reply.outputTokens} tokens out` : `${reply.text.length} chars`,
	].join(" · ");
	for (const f of written) logger.info(`   ${ui.brand.accent("✎")} ${chalk.cyan(f)}`);
	for (const f of rejected) logger.warn(`Ignored a file outside blocks/${blockName}/: ${f}`);
	if (written.length)
		logger.info(
			`${ui.brand.accent("✓")} ${ui.brand.accent("model finished")}  ${chalk.dim(stats)}`,
		);
	else
		logger.warn(
			`The model replied but no files could be read from it (${stats}). Raw reply: ${path.relative(cwd, replyFile)}`,
		);
	return true;
}

// Live stream renderer for Claude Code (`--output-format stream-json`)

interface ToolUseBlock {
	type: "tool_use";
	id?: string;
	name: string;
	input?: Record<string, unknown>;
}
interface TextBlock {
	type: "text";
	text: string;
}
interface ToolResultBlock {
	type: "tool_result";
	tool_use_id?: string;
	is_error?: boolean;
}
type ContentBlock = ToolUseBlock | TextBlock | ToolResultBlock | { type: string };

interface StreamEvent {
	type?: string;
	message?: { content?: ContentBlock[] };
	duration_ms?: number;
	total_cost_usd?: number;
	usage?: {
		input_tokens?: number;
		output_tokens?: number;
		cache_read_input_tokens?: number;
		cache_creation_input_tokens?: number;
	};
	modelUsage?: Record<string, unknown>;
	rate_limit_info?: RateLimitInfo;
	/** The final reply's text, on the `result` event. */
	result?: string;
}

/** A plan window as Claude Code reports it: utilization 0–1, resetsAt in epoch seconds. */
interface RateWindow {
	utilization?: number;
	resetsAt?: number;
	status?: string;
}
interface RateLimitInfo extends RateWindow {
	rateLimitType?: string;
	unifiedWindows?: Record<string, RateWindow | undefined>;
}

/** Tokens from Claude Code's final `result` event. */
export function tokensFromResult(evt: StreamEvent): TokenUsage | undefined {
	const u = evt.usage;
	if (!u) return undefined;
	return {
		input: u.input_tokens ?? 0,
		output: u.output_tokens ?? 0,
		cacheRead: u.cache_read_input_tokens ?? 0,
		cacheWrite: u.cache_creation_input_tokens ?? 0,
	};
}

/** The plan windows in a `rate_limit_event`: every window it lists, else the one it names. */
export function limitsFromRateEvent(info: RateLimitInfo | undefined): PlanLimit[] {
	if (!info) return [];
	const limit = (window: string, w: RateWindow): PlanLimit | undefined =>
		typeof w.utilization === "number"
			? {
					window,
					usedPercent: Math.round(w.utilization * 100),
					...(typeof w.resetsAt === "number"
						? { resetsAt: new Date(w.resetsAt * 1000).toISOString() }
						: {}),
					...(w.status ? { status: w.status } : {}),
				}
			: undefined;
	const windows = Object.entries(info.unifiedWindows ?? {}).flatMap(([k, w]) =>
		w ? [limit(k, w)] : [],
	);
	const all = windows.length ? windows : [limit(info.rateLimitType ?? "plan", info)];
	return all.filter((l): l is PlanLimit => !!l);
}

function shortName(name: string): string {
	return name.includes("figma") ? (name.split("__").pop() ?? name) : name.toLowerCase();
}

/**
 * Read the agent's JSON event stream and render a live, animated log: an `ora`
 * spinner shows the current activity + elapsed time at the bottom while
 * colour-coded lines scroll above it. Each tool is timed from its `tool_use`
 * to its matching `tool_result` and printed with that per-phase duration.
 */
export async function renderClaudeStream(
	sub: ResultPromise,
	cwd: string,
): Promise<string | undefined> {
	const ora = (await import("ora")).default;
	const start = Date.now();
	const elapsed = () => `${Math.round((Date.now() - start) / 1000)}s`;
	const spinner = ora({ text: `thinking  ${chalk.dim(elapsed())}`, color: "yellow" }).start();
	let activity = "thinking";
	const timer = setInterval(() => {
		spinner.text = `${activity}  ${chalk.dim(elapsed())}`;
	}, 300);

	// Pending tool calls keyed by id, so we can print each with its own timing
	// once its result arrives.
	const pending = new Map<string, { tool: string; label: string; start: number }>();
	const emit = (line: string) => {
		spinner.stop();
		logger.info(`   ${line}`);
		spinner.start();
	};

	let result: string | undefined;
	let answer: string | undefined;
	let limits: PlanLimit[] = [];
	try {
		if (sub.stdout) {
			const rl = readline.createInterface({ input: sub.stdout });
			for await (const line of rl) {
				const trimmed = line.trim();
				if (!trimmed) continue;
				let evt: StreamEvent;
				try {
					evt = JSON.parse(trimmed) as StreamEvent;
				} catch {
					continue;
				}
				const content = Array.isArray(evt.message?.content) ? evt.message.content : [];

				if (evt.type === "assistant") {
					for (const block of content) {
						if (block.type === "text" && "text" in block) {
							const first = block.text.trim().split("\n")[0].slice(0, 100);
							if (first) emit(chalk.dim(first));
						} else if (block.type === "tool_use" && "name" in block) {
							const id = "id" in block && block.id ? block.id : `${Math.random()}`;
							pending.set(id, {
								tool: block.name,
								label: toolLabel(block.name, block.input, cwd),
								start: Date.now(),
							});
							activity = shortName(block.name);
						}
					}
				} else if (evt.type === "user") {
					for (const block of content) {
						if (block.type === "tool_result" && "tool_use_id" in block && block.tool_use_id) {
							const p = pending.get(block.tool_use_id);
							if (p) {
								const dur = `${((Date.now() - p.start) / 1000).toFixed(1)}s`;
								const failed =
									"is_error" in block && block.is_error ? ` ${chalk.red("failed")}` : "";
								emit(`${p.label}  ${chalk.dim(dur)}${failed}`);
								events.emit({
									type: "agent",
									tool: p.tool,
									label: stripVTControlCharacters(p.label),
									durationMs: Date.now() - p.start,
									...(failed ? { failed: true } : {}),
								});
								pending.delete(block.tool_use_id);
							}
						}
					}
				} else if (evt.type === "rate_limit_event") {
					const latest = limitsFromRateEvent(evt.rate_limit_info);
					if (latest.length) limits = latest;
				} else if (evt.type === "result") {
					const dur =
						typeof evt.duration_ms === "number" ? `${(evt.duration_ms / 1000).toFixed(1)}s` : "";
					const cost =
						typeof evt.total_cost_usd === "number" ? `$${evt.total_cost_usd.toFixed(3)}` : "";
					result = [dur, cost].filter(Boolean).join(" · ") || "done";
					answer = evt.result;
					const tokens = tokensFromResult(evt);
					const models = Object.keys(evt.modelUsage ?? {});
					events.emit({
						type: "agent-result",
						agent: "claude",
						...(typeof evt.duration_ms === "number" ? { durationMs: evt.duration_ms } : {}),
						...(typeof evt.total_cost_usd === "number" ? { costUsd: evt.total_cost_usd } : {}),
						...(models.length ? { models } : {}),
						...(tokens ? { tokens } : {}),
						...(limits.length ? { limits } : {}),
					});
				}
			}
		}
		// Flush any tool that never reported a result.
		for (const p of pending.values()) emit(`${p.label}  ${chalk.dim("…")}`);
		clearInterval(timer);
		if (result) spinner.succeed(`${ui.brand.accent("agent finished")}  ${chalk.dim(result)}`);
		else spinner.stop();
	} catch (err) {
		clearInterval(timer);
		spinner.stop();
		throw err;
	}
	await sub; // propagate a non-zero exit as a throw
	return answer;
}

function toolLabel(name: string, input: Record<string, unknown> | undefined, cwd: string): string {
	const rel = (key: string): string => {
		const p = input?.[key];
		if (typeof p !== "string") return "";
		return p.startsWith(cwd) ? path.relative(cwd, p) : path.basename(p);
	};
	if (name.includes("figma")) {
		const short = name.split("__").pop() ?? name;
		return `${ui.icon.figma} ${chalk.bold(short)}  ${chalk.dim("Figma MCP")}`;
	}
	switch (name) {
		case "Write":
		case "Edit":
		case "NotebookEdit":
			return `${ui.brand.accent("✎")} ${chalk.cyan(rel("file_path"))}`;
		case "Read":
			return chalk.dim(`· read ${rel("file_path")}`);
		case "Bash": {
			const cmd =
				typeof input?.command === "string" ? input.command.split("\n")[0].slice(0, 70) : "";
			return chalk.dim(`$ ${cmd}`);
		}
		default:
			return `${ui.brand.blue("→")} ${name}`;
	}
}
