import type { AgentType } from "../../types/index.js";
import { onPath } from "../on-path.js";
import { canSandbox } from "./os-sandbox.js";

/**
 * Keeping an agent to the project folder. Claude Code's `--restricted` mode
 * (newer versions) confines its file tools to the working directory and drops
 * its shell. A local model never touches files: it sees what eds sends and eds
 * writes its answer. Codex has no such mode, so eds runs it in an OS sandbox
 * (macOS, Linux; see os-sandbox.ts). Cursor's `cursor` command hands the prompt to
 * the running Cursor app, outside any sandbox eds could set up.
 */

let claudeRestricted: Promise<boolean> | undefined;

/** Whether the installed Claude Code has `--restricted` (checked once per run). */
export function claudeCanConfine(): Promise<boolean> {
	claudeRestricted ??= import("execa")
		.then(({ execa }) => execa(onPath("claude"), ["--help"]))
		.then((r) => /--restricted\b/.test(r.stdout))
		.catch(() => false);
	return claudeRestricted;
}

/** Whether runs with this agent stay inside the project folder. */
export async function confinedToProject(
	type: AgentType,
	canConfineClaude: () => Promise<boolean> = claudeCanConfine,
	sandbox: () => boolean = canSandbox,
): Promise<boolean> {
	if (type === "claude") return canConfineClaude();
	if (type === "codex") return sandbox();
	return type !== "cursor";
}

/** `EDS_CONFINED_ONLY=1`, which the studio sets: `--allow-outside` doesn't count. */
export function confinedOnly(): boolean {
	return process.env.EDS_CONFINED_ONLY === "1";
}

let outsideAllowed = false;

/** `--allow-outside`: only a flag, so a project's own config can't turn it on. */
export function allowOutside(allowed: boolean): void {
	outsideAllowed = allowed;
}

/** Why eds won't run this agent here, or undefined when it may. */
export async function agentRefusal(type: AgentType): Promise<string | undefined> {
	if (await confinedToProject(type)) return undefined;
	if (outsideAllowed && !confinedOnly()) return undefined;
	const instead = "Use Claude Code (a version with --restricted) or a local model";
	return confinedOnly()
		? `${type} can read files outside this project, and EDS_CONFINED_ONLY=1 allows only agents that can't. ${instead}.`
		: `${type} can read and write files outside this project, so eds doesn't run it. ${instead}, or add --allow-outside to run it anyway.`;
}
