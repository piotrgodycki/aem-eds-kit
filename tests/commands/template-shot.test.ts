import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const screenshotTop = vi.fn();
vi.mock("../../src/lib/preview/visual.js", () => ({ screenshotTop }));

import { templateShot } from "../../src/commands/template-preview.js";

async function projectWithSpec() {
	const root = await mkdtemp(path.join(os.tmpdir(), "eds-shot-"));
	await writeFile(path.join(root, "fstab.yaml"), "mountpoints:\n");
	await writeFile(path.join(root, "head.html"), "");
	const spec = path.join(root, "landing.json");
	const sections = [{ blocks: [{ name: "hero", fields: { title: "Hello" } }] }];
	await writeFile(spec, JSON.stringify({ name: "landing", title: "Landing", sections }));
	vi.spyOn(process, "cwd").mockReturnValue(root);
	return { root, spec };
}

describe("eds template shot", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		process.exitCode = undefined;
	});

	it("saves the picture of the template's page next to the spec", async () => {
		const { root, spec } = await projectWithSpec();
		let page = "";
		screenshotTop.mockImplementation(async (url: string) => {
			page = await (await fetch(url)).text();
			return Buffer.from("png");
		});
		await templateShot(spec, { port: "8931", site: "http://127.0.0.1:1" });
		expect(page).toContain("Hello");
		expect(page).not.toContain("EventSource");
		expect(await readFile(path.join(root, "landing.png"), "utf-8")).toBe("png");
	});

	it("fails when the picture can't be taken", async () => {
		const { spec } = await projectWithSpec();
		screenshotTop.mockRejectedValue(new Error("No Chromium"));
		await templateShot(spec, { port: "8932", site: "http://127.0.0.1:1" });
		expect(process.exitCode).toBe(1);
	});
});
