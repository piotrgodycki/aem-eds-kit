import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildPrompt,
	buildRefinePrompt,
	PROMPT_VERSION,
} from "../../src/lib/figma/prompt-builder.js";

const FIXTURE_ROOT = path.resolve("tests/fixtures/sample-eds-project");

describe("buildPrompt", () => {
	it("generates a prompt with fileKey and nodeId", async () => {
		const prompt = await buildPrompt({
			figma: { fileKey: "abc123", nodeId: "42:100" },
			blockName: "hero-banner",
			projectRoot: FIXTURE_ROOT,
			withUeModel: false,
		});

		expect(prompt).toContain("hero-banner");
		expect(prompt).toContain("abc123");
		expect(prompt).toContain("42:100");
		expect(prompt).toContain("get_design_context");
		expect(prompt).toContain("get_variable_defs");
		expect(prompt).toContain(PROMPT_VERSION);
		expect(prompt).toContain("decorate(block)");
	});

	it("puts full-width backgrounds on the section, past the boilerplate's 1200px wrapper", async () => {
		const prompt = await buildPrompt({
			figma: { fileKey: "abc123", nodeId: "42:100" },
			blockName: "promo",
			projectRoot: FIXTURE_ROOT,
			withUeModel: false,
		});
		expect(prompt).toContain("Backgrounds go on the section, not the block");
		expect(prompt).toContain("main > .section.promo-container");
		expect(prompt).toContain("margin: 0");
	});

	it("caps the content at its own width in the design, not at the frame's", async () => {
		const prompt = await buildPrompt({
			figma: { fileKey: "abc123" },
			blockName: "card",
			projectRoot: FIXTURE_ROOT,
			withUeModel: false,
		});
		expect(prompt).toContain("Cap the content at the width it has in the design");
	});

	it("includes existing tokens from styles.css", async () => {
		const prompt = await buildPrompt({
			figma: { fileKey: "abc123" },
			blockName: "card",
			projectRoot: FIXTURE_ROOT,
			withUeModel: false,
		});

		expect(prompt).toContain("--color-brand");
		expect(prompt).toContain("--spacing-m");
		expect(prompt).toContain("Existing Project Tokens");
	});

	it("includes UE model section when requested", async () => {
		const prompt = await buildPrompt({
			figma: { fileKey: "abc123", nodeId: "1:2" },
			blockName: "tabs",
			projectRoot: FIXTURE_ROOT,
			withUeModel: true,
		});

		expect(prompt).toContain("Universal Editor");
		expect(prompt).toContain("_tabs.json");
	});

	it("handles missing nodeId gracefully", async () => {
		const prompt = await buildPrompt({
			figma: { fileKey: "abc123" },
			blockName: "footer",
			projectRoot: FIXTURE_ROOT,
			withUeModel: false,
		});

		expect(prompt).toContain("no node selected");
		expect(prompt).not.toContain("nodeId:");
	});
});

describe("the block's README", () => {
	it("asks for what the block is for, and leaves the rest to the CLI", async () => {
		const first = await buildPrompt({
			blockName: "hero",
			figma: { fileKey: "ABC", nodeId: "1:2" },
			withUeModel: true,
			projectRoot: FIXTURE_ROOT,
		});
		expect(first).toMatch(/### `README\.md`\nOnly a `# Title` and one or two plain sentences/);
		const round = buildRefinePrompt({ blockName: "hero", feedback: "Bigger title" });
		expect(round).toMatch(/README\.md.*leave the part between the `eds:docs` markers to the CLI/);
	});
});
