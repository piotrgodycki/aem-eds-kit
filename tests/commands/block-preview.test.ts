import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadBlockForPreview } from "../../src/commands/block/preview.js";

let root = "";
const widths = async () =>
	(await loadBlockForPreview(root, "hero"))?.breakpoints.map((b) => b.width);

describe("the widths a block is previewed at", () => {
	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), "eds-block-"));
		await mkdir(path.join(root, "blocks/hero"), { recursive: true });
		await writeFile(path.join(root, "blocks/hero/hero.css"), ".hero { color: red; }");
	});
	afterEach(() => rm(root, { recursive: true, force: true }));

	it("are an iPhone, a tablet and Full HD without a design", async () => {
		expect(await widths()).toEqual([390, 768, 1920]);
	});

	it("are the design's own when it has them", async () => {
		const meta = { breakpoints: [{ width: 1440, source: "figma" }] };
		await writeFile(path.join(root, "blocks/hero/.eds-meta.json"), JSON.stringify(meta));
		expect(await widths()).toEqual([1440]);
	});
});
