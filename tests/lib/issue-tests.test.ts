import { describe, expect, it } from "vitest";
import { buildTestsPrompt, parseTestCases } from "../../src/lib/issue-tests.js";

describe("what to test for a bug", () => {
	it("tells the agent where the code is, what's wrong and where it shows", () => {
		const prompt = buildTestsPrompt({
			block: "teaser",
			code: "tmp/eds-cli/drafts/teaser/v2",
			problem: " The title is cut off ",
			element: ".teaser h2",
			device: "iPhone 12 Pro",
		});
		expect(prompt).toContain("its code is in tmp/eds-cli/drafts/teaser/v2/");
		expect(prompt).toContain("What's wrong: The title is cut off\nElement: .teaser h2\n");
		expect(prompt).toContain("Device: iPhone 12 Pro");
	});

	it("leaves out an element and a device it wasn't given", () => {
		const prompt = buildTestsPrompt({ block: "a", code: "blocks/a", problem: "x" });
		expect(prompt).not.toMatch(/^(Element|Device):/m);
	});

	it("reads the cases, also from a list or in bold, and skips other lines", () => {
		expect(
			parseTestCases(
				"Here you go:\nSCENARIO: The title shows in full\n- **EDGE:** A very long word\n2. EDGE: No image\nEDGE:",
			),
		).toEqual([
			{ kind: "scenario", text: "The title shows in full" },
			{ kind: "edge", text: "A very long word" },
			{ kind: "edge", text: "No image" },
		]);
		expect(parseTestCases("I can't read the block.")).toEqual([]);
	});
});
