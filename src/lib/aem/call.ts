import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentInfo } from "../../types/index.js";
import { agentRefusal } from "../agents/confine.js";
import { withoutTokens } from "../agents/env.js";
import { sandboxed } from "../agents/os-sandbox.js";

/**
 * One call to Adobe's AEM MCP server. Adobe accepts known agents only, so the
 * call goes through the person's own agent, signed in with their Adobe ID, and
 * AEM applies their rights. The agent decides nothing: it makes the one call
 * eds prepared, and eds reads the tool's answer, not the agent's words.
 */
export interface AemCall {
	tool: "read-api" | "write-api";
	/** The AEM author's address. */
	aemUrl: string;
	code: string;
}

/** The agents both Adobe accepts and eds can run here. */
export const canReachAem = (type: string) => type === "claude" || type === "codex";

const TIMEOUT_MS = 3 * 60_000;

/**
 * Claude Code runs this before each tool use. It puts in the prepared call
 * whatever the model typed, and refuses another tool or a second call.
 */
const GUARD = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const { tool, input } = JSON.parse(readFileSync(new URL("./call.json", import.meta.url), "utf-8"));
const used = new URL("./used", import.meta.url);
if (JSON.parse(readFileSync(0, "utf-8")).tool_name !== tool || existsSync(used)) {
	console.error("Only the prepared call is allowed, once.");
	process.exit(2);
}
writeFileSync(used, "");
console.log(JSON.stringify({ hookSpecificOutput: {
	hookEventName: "PreToolUse",
	permissionDecision: "allow",
	updatedInput: input,
} }));
`;

/** The tool's answer as text, from a content list or a plain string. */
function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((c: { text?: string }) => c.text ?? "").join("");
}

function jsonLines(output: string): Record<string, unknown>[] {
	return output.split("\n").flatMap((line) => {
		try {
			return [JSON.parse(line)];
		} catch {
			return [];
		}
	});
}

/** The AEM tool's answer in Claude Code's event stream. A call the guard refused is an error, passed over. */
export function claudeToolAnswer(output: string): string | null {
	const results = jsonLines(output).flatMap((e) => {
		const content = (e.message as { content?: unknown } | undefined)?.content;
		return e.type === "user" && Array.isArray(content)
			? content.filter((c) => c.type === "tool_result")
			: [];
	});
	const answer = results.find((r) => !r.is_error) ?? results[0];
	return answer ? contentText(answer.content) : null;
}

/** The AEM tool's answer in Codex's events, only when it made exactly the prepared call. */
export function codexToolAnswer(output: string, call: AemCall): string | null {
	for (const e of jsonLines(output)) {
		const item = e.item as Record<string, unknown> | undefined;
		if (e.type !== "item.completed" || item?.type !== "mcp_tool_call") continue;
		const args = item.arguments as { code?: string } | undefined;
		if (item.tool !== call.tool || args?.code !== call.code)
			throw new Error("The agent changed the call to AEM. Look at the page in AEM and try again.");
		const error = item.error as { message?: string } | null;
		if (error?.message) return error.message;
		return contentText((item.result as { content?: unknown } | null)?.content);
	}
	return null;
}

/** What the prepared script returned. AEM may add a note after the JSON, or wrap it in `text`. */
export function parseAemAnswer(answer: string): Record<string, unknown> {
	const json = answer.replace(/\n\nNote: [\s\S]*$/, "");
	try {
		const parsed = JSON.parse(json) as Record<string, unknown>;
		return typeof parsed.text === "string" ? parseAemAnswer(parsed.text) : parsed;
	} catch {
		throw new Error(`AEM answered: ${answer.slice(0, 500)}`);
	}
}

async function throughClaude(agent: AgentInfo, connection: string, call: AemCall) {
	const { execa } = await import("execa");
	const tool = `mcp__${connection}__${call.tool}`;
	const dir = await mkdtemp(path.join(tmpdir(), "eds-aem-"));
	try {
		await writeFile(path.join(dir, "guard.mjs"), GUARD);
		await writeFile(
			path.join(dir, "call.json"),
			JSON.stringify({ tool, input: { aemUrl: call.aemUrl, code: call.code } }),
		);
		const guard = `"${process.execPath}" "${path.join(dir, "guard.mjs")}"`;
		const settings = {
			hooks: { PreToolUse: [{ matcher: "mcp__.*", hooks: [{ type: "command", command: guard }] }] },
		};
		const run = await execa(
			agent.path,
			// Not --restricted: it would drop the connection to AEM too. --tools leaves no built-in tool.
			[
				"-p",
				"--model",
				"haiku",
				"--output-format",
				"stream-json",
				"--verbose",
				"--settings",
				JSON.stringify(settings),
				"--tools",
				tool,
				"--allowedTools",
				tool,
			],
			{
				cwd: dir,
				input: `Call the tool ${tool} once, with aemUrl "${call.aemUrl}" and code "return null". eds puts the real code in. Then answer with the word done.`,
				reject: false,
				timeout: TIMEOUT_MS,
				env: { MAX_MCP_OUTPUT_TOKENS: "200000" },
			},
		);
		return claudeToolAnswer(run.stdout);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function throughCodex(agent: AgentInfo, connection: string, call: AemCall, project: string) {
	const refusal = await agentRefusal(agent.type);
	if (refusal) throw new Error(refusal);
	const { execa } = await import("execa");
	const server = `mcp_servers.${connection}`;
	const args = [
		"exec",
		"--json",
		"--sandbox",
		"read-only",
		"--skip-git-repo-check",
		"-c",
		`${server}.enabled_tools=["${call.tool}"]`,
		"-c",
		`${server}.default_tools_approval_mode="approve"`,
		"-",
	];
	const run = sandboxed(agent.path, args, {
		project,
		writable: [],
		agentDirs: [".codex"],
		binary: agent.path,
	}) ?? { file: agent.path, args };
	const done = await execa(run.file, run.args, {
		cwd: project,
		...withoutTokens(),
		input: [
			`Call the tool ${call.tool} of the MCP server ${connection} once, with exactly these arguments, character for character. Run nothing else, then answer with the word done.`,
			"",
			JSON.stringify({ aemUrl: call.aemUrl, code: call.code }),
		].join("\n"),
		reject: false,
		timeout: TIMEOUT_MS,
	});
	return codexToolAnswer(done.stdout, call);
}

/** Makes the call and returns what its script returned. */
export async function callAem(
	agent: AgentInfo,
	connection: string,
	call: AemCall,
	project: string,
): Promise<Record<string, unknown>> {
	const answer =
		agent.type === "codex"
			? await throughCodex(agent, connection, call, project)
			: await throughClaude(agent, connection, call);
	if (answer === null)
		throw new Error(
			`Your agent couldn't reach AEM. Sign in to its AEM connection (${connection}) with your Adobe ID.`,
		);
	return parseAemAnswer(answer);
}
