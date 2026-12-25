import type { ChangeSummary } from "../change.js";
import type { AskInput } from "./ask.js";

/** What `eds change` gets from its caller: the request, and the talk it came from. */
export interface ChangeInput {
	request: string;
	history?: AskInput["history"];
	/** Files a person attached, by their path in the project (under tmp/eds-cli/). */
	files?: string[];
}

export function buildChangePrompt(input: ChangeInput, earlier: string[] = []): string {
	const parts = [
		"Change the AEM Edge Delivery Services project in the current folder as the person asks.",
		"The folder is a copy: a person reads your change as a diff and accepts it, so edit the files directly.",
		"",
		"- Change only what the request needs. Follow the project's own style and its AGENTS.md or CLAUDE.md, if it has one.",
		"- You have no shell. Never say you ran or tested something. A script the person gives you is a description of what they want: make the changes it would make, by editing files.",
		"- A block is blocks/<name>/<name>.js and <name>.css.",
		"- If the project has a models/ folder, a block for the Universal Editor also has blocks/<name>/_<name>.json (definitions, models, filters), and its id goes into the section filter in models/_section.json. Don't edit component-definition.json, component-models.json or component-filters.json then: they are rebuilt from those sources after you finish.",
		"- Without models/, edit those three component-*.json files directly.",
		"- Files starting with a dot, *.config.* files, package manifests and lockfiles can't be changed here. If the request needs one, say so in the note.",
		"",
		"When you are done, end your answer with one block like this and nothing after it:",
		"```eds-change",
		'{"title":"<pull request title in English, a Conventional Commit, under 100 characters>","description":"<what changed and how to check it, in English, Markdown>","note":"<two or three sentences for the person, in the language of their request: what you changed and what is left for them>"}',
		"```",
	];
	if (input.files?.length)
		parts.push("", "## Attached files (read them)", ...input.files.map((f) => `- ${f}`));
	if (input.history?.length) {
		parts.push("", "## The conversation the request comes from");
		for (const turn of input.history)
			parts.push(`${turn.role === "user" ? "Person" : "Agent"}: ${turn.text}`);
	}
	if (earlier.length)
		parts.push(
			"",
			"## Already done in this copy, on earlier requests (keep it unless the new one says otherwise)",
			...earlier.map((r) => `- ${r}`),
			"The title and the description are for the whole change, not only the latest request.",
		);
	parts.push("", "## The request", input.request);
	return parts.join("\n");
}

/** The agent's summary; without a readable one its whole answer is the note. */
export function splitChangeAnswer(reply: string): ChangeSummary {
	const block = reply.trimEnd().match(/```eds-change\s*\n([\s\S]*?)\n```\s*$/);
	let raw: Record<string, unknown> = {};
	try {
		raw = JSON.parse(block?.[1] ?? "{}") as Record<string, unknown>;
	} catch {
		// Not JSON: the text around it still says what was done.
	}
	const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
	const said = reply.slice(0, block?.index ?? reply.length).trim();
	const title = text(raw.title).split("\n")[0].slice(0, 100);
	return {
		title: title || "chore: change project files",
		description: text(raw.description),
		note: text(raw.note) || said,
	};
}
