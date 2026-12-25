import { describe, expect, it } from "vitest";
import { buildChangePrompt, splitChangeAnswer } from "../../src/lib/agents/change.js";

describe("buildChangePrompt", () => {
	it("carries the conversation, the attached files and the earlier rounds", () => {
		const prompt = buildChangePrompt(
			{
				request: "Add the block",
				history: [{ role: "user", text: "the script is attached" }],
				files: ["tmp/eds-cli/chat/t1/add.mjs"],
			},
			["Make it blue"],
		);
		for (const part of [
			"Add the block",
			"Person: the script is attached",
			"add.mjs",
			"- Make it blue",
		])
			expect(prompt).toContain(part);
	});
});

describe("splitChangeAnswer", () => {
	it("reads the summary block", () => {
		const reply = `Done.\n\n\`\`\`eds-change\n${JSON.stringify({ title: "feat: promo", description: "A block.", note: "Dodane." })}\n\`\`\``;
		expect(splitChangeAnswer(reply)).toEqual({
			title: "feat: promo",
			description: "A block.",
			note: "Dodane.",
		});
	});
	it("keeps what the agent said when there is no readable block", () => {
		expect(splitChangeAnswer("I changed the title.")).toMatchObject({
			title: "chore: change project files",
			note: "I changed the title.",
		});
		expect(splitChangeAnswer("Done.\n```eds-change\nnot json\n```").note).toBe("Done.");
	});
});
