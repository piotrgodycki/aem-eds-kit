/**
 * `eds issue write`: an agent turns a few notes into an issue a team can act on.
 * It only writes the text. The caller shows it, the person edits and accepts it,
 * and only then does anything open it in GitHub, Jira or Azure DevOps.
 */

export const ISSUE_KINDS = ["epic", "feature", "bug", "task"] as const;

/** A team's own template for a kind of issue, so every issue of that kind reads the same. */
interface IssueTemplate {
	/** Markdown: the headings in order, each with a hint below it saying what belongs there. */
	sections: string;
	/** The team's rules for the agent, in their words. */
	rules?: string;
}

export interface IssueNotes {
	kind: (typeof ISSUE_KINDS)[number];
	/** The person's own title, which the agent may sharpen. */
	title: string;
	notes: string;
	/** The team's template for this kind. Without it the kind's own sections are used. */
	template?: IssueTemplate;
	/** The block it is about, and the pages it is on when known. */
	block?: { name: string; pages: number | null };
	/** The issue written so far, when the person asks for a change to it. */
	current?: { title: string; body: string };
	/** What the person asked to change, in their words. */
	change?: string;
	/** Files the person attached (screenshots, PDFs, text), as paths inside the project. */
	attachments?: string[];
}

const SECTIONS = {
	epic: ["## Goal", "## In scope", "## Out of scope", "## Done when"],
	feature: ["## Goal", "## What to build", "## Acceptance criteria"],
	bug: ["## What happens", "## Expected", "## Steps to reproduce", "## Where"],
	task: ["## What to do", "## Done when"],
};

const KIND_NAME = {
	epic: "epic, a large goal the team splits into smaller issues",
	feature: "feature request",
	bug: "bug report",
	task: "task",
};

const LIST_HINT = {
	epic: "In scope is a short list of what it needs. Done when is a checklist (- [ ] ...).",
	feature: "Acceptance criteria are a checklist (- [ ] ...) a QA person can tick.",
	bug: "Steps are a numbered list. If the notes don't give them, say what QA should try first.",
	task: "Done when is a checklist (- [ ] ...).",
};

/** The body's form: the team's template when it has headings, else the kind's own sections. */
function bodyForm(n: IssueNotes): string[] {
	const sections = n.template?.sections.trim() ?? "";
	const rules = n.template?.rules?.trim();
	if (!/^#{1,6}\s+\S/m.test(sections))
		return [
			"<the body in Markdown, with these headings in this order:>",
			...SECTIONS[n.kind],
			LIST_HINT[n.kind],
		];
	return [
		"<the body in Markdown, written to the team's template below. Keep its headings, in this order, and add none.",
		"The line under a heading is a hint for what belongs there, not text to copy. A list in the template stays a list of that kind.>",
		sections,
		...(rules ? ["", "The team's rules for this kind of issue:", rules] : []),
	];
}

export function buildIssuePrompt(n: IssueNotes): string {
	return [
		"You write an issue for the team building the AEM Edge Delivery Services project in the current folder.",
		"You may read the project's files to be precise; you can't change them.",
		`It is ${n.kind === "epic" ? "an" : "a"} ${KIND_NAME[n.kind]}. Use only what the notes and the project say: never invent numbers, names or behaviour.`,
		"Write plain, short English. No em dashes and no semicolons.",
		"",
		"Answer in exactly this form and nothing else:",
		"TITLE: <one line, at most 80 characters>",
		"",
		...bodyForm(n),
		"",
		"The notes may already use these headings. Keep what the person wrote under each, make it clear, and complete the rest from the notes and the project.",
		"",
		...(n.current && n.change
			? [
					"The issue is already written. Change it as the person asks, keep the rest, and answer with the whole issue in the same form.",
					`The person asks: ${n.change.trim()}`,
					"",
					"The issue so far:",
					`TITLE: ${n.current.title}`,
					"",
					n.current.body,
					"",
				]
			: []),
		`Title from the person: ${n.title}`,
		"Notes from the person:",
		n.notes.trim() || "(none)",
		...(n.attachments?.length
			? [
					"",
					"The person attached these files. Read them (screenshots too) and use what they show:",
					...n.attachments.map((a) => `- ${a}`),
				]
			: []),
		...(n.block
			? [
					"",
					`It is about the block "${n.block.name}" (blocks/${n.block.name}/)${n.block.pages === null ? "" : `, which is on ${n.block.pages} pages of the site`}. Read its code if it helps.`,
				]
			: []),
	].join("\n");
}

/** The title and body from the agent's answer; without a TITLE line, the person's own title. */
export function parseIssue(reply: string, fallbackTitle: string): { title: string; body: string } {
	const text = reply.trim();
	const m = /^TITLE:\s*(.+)$/m.exec(text);
	const title = (m?.[1] ?? fallbackTitle).replace(/\s+/g, " ").trim().slice(0, 120);
	const body = (m ? text.slice((m.index ?? 0) + m[0].length) : text).trim();
	return { title, body };
}
