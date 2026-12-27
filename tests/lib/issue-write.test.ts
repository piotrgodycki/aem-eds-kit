import { describe, expect, it } from "vitest";
import { buildIssuePrompt, parseIssue } from "../../src/lib/issue-write.js";

describe("issue writing", () => {
	it("asks for each kind's own sections and passes the block's pages on", () => {
		const bug = buildIssuePrompt({
			kind: "bug",
			title: "Price missing",
			notes: "On mobile",
			block: { name: "hero", pages: 42 },
		});
		expect(bug).toContain("## Steps to reproduce");
		expect(bug).toContain('the block "hero" (blocks/hero/), which is on 42 pages');
		expect(buildIssuePrompt({ kind: "task", title: "t", notes: "" })).toContain("## Done when");
		expect(buildIssuePrompt({ kind: "feature", title: "t", notes: "" })).toContain(
			"## Acceptance criteria",
		);
	});

	it("writes an epic in its own sections", () => {
		const epic = buildIssuePrompt({ kind: "epic", title: "Checkout", notes: "" });
		expect(epic).toContain("## Out of scope");
		expect(epic).toContain("It is an epic");
	});

	it("writes to the team's template and rules instead of the kind's sections", () => {
		const prompt = buildIssuePrompt({
			kind: "bug",
			title: "Price missing",
			notes: "## Seen\nNo price on phones",
			template: {
				sections: "## Seen\nWhat the visitor sees.\n\n## Wanted",
				rules: "Name the device.",
			},
		});
		expect(prompt).toContain("## Seen\nWhat the visitor sees.\n\n## Wanted");
		expect(prompt).toContain("The team's rules for this kind of issue:\nName the device.");
		expect(prompt).not.toContain("## Steps to reproduce");
		expect(prompt).toContain("Keep what the person wrote under each");
	});

	it("falls back to the kind's sections when the template has no heading", () => {
		const prompt = buildIssuePrompt({
			kind: "task",
			title: "t",
			notes: "",
			template: { sections: "just words" },
		});
		expect(prompt).toContain("## Done when");
	});

	it("changes a written issue as asked, keeping the rest", () => {
		const prompt = buildIssuePrompt({
			kind: "task",
			title: "Tidy hero",
			notes: "",
			current: { title: "Tidy the hero", body: "## What to do\nTidy it" },
			change: "Add a step for tablets",
		});
		expect(prompt).toContain("The person asks: Add a step for tablets");
		expect(prompt).toContain("TITLE: Tidy the hero\n\n## What to do\nTidy it");
	});

	it("asks the agent to read the attached files", () => {
		const prompt = buildIssuePrompt({
			kind: "bug",
			title: "t",
			notes: "",
			attachments: ["tmp/eds-cli/issues/1/phone.png"],
		});
		expect(prompt).toContain("Read them (screenshots too)");
		expect(prompt).toContain("- tmp/eds-cli/issues/1/phone.png");
	});

	it("reads the title line and keeps the rest as the body", () => {
		expect(parseIssue("TITLE: Show the price on mobile\n\n## Goal\nSell more", "x")).toEqual({
			title: "Show the price on mobile",
			body: "## Goal\nSell more",
		});
		expect(parseIssue("## Goal\nNo title line", "Own title")).toEqual({
			title: "Own title",
			body: "## Goal\nNo title line",
		});
	});
});
