import { describe, expect, it } from "vitest";
import { argvPrompt, MAX_ARGV_PROMPT_BYTES } from "../../src/lib/agents/invoke.js";

describe("argvPrompt", () => {
	it("passes a normal prompt through unchanged", () => {
		expect(argvPrompt("Build the hero block.", "/p/tmp/eds-cli/from-design-1.md", "linux")).toBe(
			"Build the hero block.",
		);
	});

	it("never puts the prompt on a Windows command line", () => {
		const out = argvPrompt("Title: a & calc.exe", "C:\\site\\tmp\\p.md", "win32");
		expect(out).not.toContain("calc.exe");
		expect(out).toContain("C:\\site\\tmp\\p.md");
	});

	it("points a prompt too large for argv at its saved file", () => {
		const big = "x".repeat(MAX_ARGV_PROMPT_BYTES + 1);
		const out = argvPrompt(big, "/p/tmp/eds-cli/from-design-1.md");
		expect(out).toContain("/p/tmp/eds-cli/from-design-1.md");
		expect(Buffer.byteLength(out)).toBeLessThan(1024);
	});

	it("counts bytes, not characters (multi-byte text)", () => {
		const big = "ż".repeat(MAX_ARGV_PROMPT_BYTES / 2 + 1); // 2 bytes each
		expect(argvPrompt(big, "/f.md")).toContain("/f.md");
	});
});
