/**
 * The project's own linters on a block the agent wrote. The agent may not run
 * commands, so its CSS and JS can break rules the project's CI enforces (e.g.
 * stylelint's alpha-value-notation). The kit runs the project's stylelint and
 * eslint from node_modules/.bin (no npm or pnpm involved) with --fix first, then
 * again to see what is left. A project without them, or without their config,
 * is skipped.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { withoutTokens } from "./agents/env.js";

export interface LintResult {
	tool: "stylelint" | "eslint" | "linters";
	ok: boolean;
	/** What is wrong: the problems the linter left, or why it did not run. */
	output: string;
}

/**
 * Whether a file in a block's folder configures a tool: `.*rc`, `*.config.*`
 * or a package manifest. Linters load these from next to the file they check and
 * run them as code, so an agent may not write one.
 */
export const isToolConfig = (file: string) =>
	/^\.[\w-]+rc(\.|$)/i.test(file) ||
	/\.config(\.|$)/i.test(file) ||
	/^package\.(json5?|ya?ml)$/i.test(file);

/** Names that are safe as arguments of a `.cmd` file on Windows too. */
const SAFE_NAME = /^[\w.-]+$/;

const bin = (root: string, tool: string) =>
	path.join(root, "node_modules", ".bin", process.platform === "win32" ? `${tool}.cmd` : tool);

/** Signs that the linter had nothing to check against, rather than found problems. */
const NO_CONFIG =
	/No configuration provided|couldn't find a configuration file|No ESLint configuration/i;

async function run(
	root: string,
	tool: "stylelint" | "eslint",
	files: string[],
	fix: boolean,
): Promise<LintResult | null> {
	const { execa } = await import("execa");
	const exe = bin(root, tool);
	if (!files.length || !existsSync(exe)) return null;
	const opts = {
		cwd: root,
		reject: false,
		timeout: 60_000,
		all: true,
		...withoutTokens(),
	} as const;
	if (fix) await execa(exe, ["--fix", ...files], opts);
	const r = await execa(exe, files, opts);
	const output = String(r.all ?? "").trim();
	if (r.exitCode !== 0 && NO_CONFIG.test(output)) return null;
	const problems = output.slice(0, 2000);
	return {
		tool,
		ok: r.exitCode === 0,
		output: r.exitCode === 0 ? "" : fix ? `problems left after --fix:\n${problems}` : problems,
	};
}

/** Lint a block's files with the project's own stylelint and eslint, fixing what they can unless `fix` is false. */
export async function lintBlock(
	root: string,
	blockDir: string,
	files: string[],
	{ fix = true }: { fix?: boolean } = {},
): Promise<LintResult[]> {
	const configs = files.filter(isToolConfig);
	if (configs.length)
		return [
			{
				tool: "linters",
				ok: false,
				output: `not run, because ${configs.join(", ")} in the block's folder would run as code. Delete it`,
			},
		];
	const rel = (f: string) => path.relative(root, path.join(blockDir, f));
	const safe = files.filter((f) => SAFE_NAME.test(f));
	const css = safe.filter((f) => f.endsWith(".css")).map(rel);
	const js = safe.filter((f) => /\.(m?js|json)$/.test(f)).map(rel);
	const results = await Promise.all([
		run(root, "stylelint", css, fix),
		run(root, "eslint", js, fix),
	]);
	return results.filter((r): r is LintResult => r !== null);
}
