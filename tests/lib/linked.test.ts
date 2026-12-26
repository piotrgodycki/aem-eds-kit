import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { linkedToolRules, readLinked } from "../../src/lib/agents/linked.js";

const root = mkdtempSync(path.join(tmpdir(), "eds-linked-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("linked repositories", () => {
	it("keeps the folders that are there and says why the others can't be read", () => {
		const odd = path.join(root, "a(b)");
		mkdirSync(odd);
		const { linked, problems } = readLinked([
			{ name: "acme/blocks", path: root, note: " The shared\nblocks " },
			{ name: "acme/gone", path: path.join(root, "gone") },
			{ name: "acme/odd", path: odd },
			{ name: "acme/relative", path: "../blocks" },
		]);
		expect(linked).toEqual([{ name: "acme/blocks", path: root, note: "The shared blocks" }]);
		expect(problems).toHaveLength(3);
		expect(problems[0]).toContain("there is no folder");
	});

	it("is empty when the caller passes none", () => {
		expect(readLinked(undefined)).toEqual({ linked: [], problems: [] });
	});

	it("lets Claude Code read them without their secrets", () => {
		const { allow, deny } = linkedToolRules([{ name: "acme/blocks", path: "/work/blocks" }]);
		expect(allow).toEqual(["Read(//work/blocks/**)"]);
		expect(deny).toContain("Read(//work/blocks/.env*)");
		expect(deny).toContain("Read(//work/blocks/.git/**)");
		expect(linkedToolRules([{ name: "w", path: "C:\\work\\blocks" }]).allow).toEqual([
			"Read(//c/work/blocks/**)",
		]);
	});
});
