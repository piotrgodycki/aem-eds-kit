import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/** A browser that only remembers how each page was opened, so this runs without Chromium. */
const opened: unknown[] = [];
const page = {
	goto: async () => {},
	waitForLoadState: async () => {},
	waitForTimeout: async () => {},
	evaluate: async () => ({ title: "", root: null, nodeCount: 0, truncated: false }),
	screenshot: async () => Buffer.from("png"),
};
const open = async (options: unknown) => {
	opened.push(options);
	return page;
};
const browser = {
	newPage: open,
	newContext: async (options: unknown) => ({ newPage: () => open(options) }),
	close: async () => {},
};
vi.mock("../../src/lib/optional-dep.js", () => ({
	loadOptional: async () => ({ chromium: { launch: async () => browser } }),
}));

import { blockShot } from "../../src/commands/block/shot.js";
import { screenshotTop } from "../../src/lib/preview/visual.js";
import { scrapeWebDesign } from "../../src/lib/scrape/web.js";

describe("Full HD, when no width is given", () => {
	afterEach(() => {
		opened.length = 0;
		vi.restoreAllMocks();
		process.exitCode = undefined;
	});

	it("is what a web page used as a design is read at", async () => {
		const spec = JSON.parse(await scrapeWebDesign({ url: "https://example.com", provider: "web" }));
		expect(spec.viewport).toBe(1920);
		expect(opened).toMatchObject([{ viewport: { width: 1920 } }]);
	});

	it("is what a template's picture shows, saved at 640x400", async () => {
		await screenshotTop("https://example.com");
		expect(opened).toEqual([
			{ viewport: { width: 1920, height: 1200 }, deviceScaleFactor: 640 / 1920 },
		]);
	});

	it("is what an element of a block is shown at", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "eds-width-"));
		await mkdir(path.join(root, "blocks/hero"), { recursive: true });
		await writeFile(path.join(root, "fstab.yaml"), "mountpoints:\n");
		await writeFile(path.join(root, "head.html"), "");
		await writeFile(path.join(root, "blocks/hero/hero.css"), ".hero { color: red; }");
		vi.spyOn(process, "cwd").mockReturnValue(root);
		await blockShot("hero", { element: ".hero", port: "8941" });
		expect(process.exitCode).toBeUndefined();
		expect(opened).toMatchObject([{ viewport: { width: 1920 } }]);
	});
});
