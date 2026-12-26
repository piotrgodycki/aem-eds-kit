import { statSync } from "node:fs";
import path from "node:path";
import { NEVER_FOR_CLAUDE } from "./invoke.js";

/**
 * Other repositories a project works with (a shared block library, a service it
 * calls), as folders on this computer. The agent may read them in `eds ask`,
 * and writes to none of them.
 */
export interface LinkedRepo {
	/** How people call it, e.g. acme/blocks. */
	name: string;
	/** Absolute path of its folder. */
	path: string;
	/** What it is for, so the agent knows when to look there. */
	note?: string;
}

/** These have a meaning in Claude Code's permission rules, so a path with one could widen a rule. */
const RULE_SYNTAX = /[()[\]{}*?!,]/;

/**
 * The linked repositories a caller passed in, split into the ones the agent can
 * read and the reasons the others can't be.
 */
export function readLinked(raw: unknown): { linked: LinkedRepo[]; problems: string[] } {
	const linked: LinkedRepo[] = [];
	const problems: string[] = [];
	for (const entry of Array.isArray(raw) ? raw : []) {
		const { name, path: dir, note } = (entry ?? {}) as Record<string, unknown>;
		if (typeof name !== "string" || typeof dir !== "string" || !path.isAbsolute(dir)) {
			problems.push("A linked repository needs a name and the full path of its folder.");
			continue;
		}
		if (RULE_SYNTAX.test(dir)) {
			problems.push(`${name} can't be read: its path has a bracket, a comma or a wildcard in it.`);
			continue;
		}
		if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
			problems.push(`${name} can't be read: there is no folder at ${dir}.`);
			continue;
		}
		linked.push({
			name: oneLine(name),
			path: path.resolve(dir),
			...(typeof note === "string" && note.trim() ? { note: oneLine(note) } : {}),
		});
	}
	return { linked, problems };
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 300);

/** An absolute path as Claude Code's rules write it: `//Users/me/site`, on Windows `//c/Users/me/site`. */
const ruleRoot = (dir: string) =>
	`//${dir
		.replace(/\\/g, "/")
		.replace(/^([A-Za-z]):/, (_, drive: string) => drive.toLowerCase())
		.replace(/^\/+/, "")}`;

/** Claude Code's rules for reading these folders, with the same files kept away as in the project. */
export function linkedToolRules(linked: LinkedRepo[]): { allow: string[]; deny: string[] } {
	const roots = linked.map((l) => ruleRoot(l.path));
	const keptAway = NEVER_FOR_CLAUDE.filter((rule) => rule.startsWith("Read(./"));
	return {
		allow: roots.map((root) => `Read(${root}/**)`),
		deny: roots.flatMap((root) => keptAway.map((rule) => rule.replace("Read(./", `Read(${root}/`))),
	};
}
