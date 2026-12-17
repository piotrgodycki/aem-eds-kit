import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildPrompt } from "../../src/lib/figma/prompt-builder.js";
import { STANDARD_BLOCKS } from "../../src/lib/scaffold/blocks.js";
import {
	IMAGE_FALLBACK_JS_PATH,
	writeImageFallback,
} from "../../src/lib/scaffold/image-fallback.js";

const dirs: string[] = [];
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function tmp(): Promise<string> {
	const d = await mkdtemp(path.join(tmpdir(), "eds-img-"));
	dirs.push(d);
	return d;
}

describe("writeImageFallback", () => {
	it("writes the helper and the placeholder image", async () => {
		const root = await tmp();
		expect(await writeImageFallback(root)).toEqual([
			IMAGE_FALLBACK_JS_PATH,
			"images/placeholder.svg",
		]);

		const js = await readFile(path.join(root, IMAGE_FALLBACK_JS_PATH), "utf-8");
		expect(js).toContain("export function placeholderPicture");
		expect(js).toContain("export function withImageFallback");
		expect(js).toContain("/images/placeholder.svg");
		expect(await readFile(path.join(root, "images/placeholder.svg"), "utf-8")).toContain("<svg");
	});

	it("never overwrites a project's own placeholder", async () => {
		const root = await tmp();
		await mkdir(path.join(root, "images"));
		await writeFile(path.join(root, "images/placeholder.svg"), "<svg>mine</svg>");

		expect(await writeImageFallback(root)).toEqual([IMAGE_FALLBACK_JS_PATH]);
		expect(await readFile(path.join(root, "images/placeholder.svg"), "utf-8")).toBe(
			"<svg>mine</svg>",
		);
	});
});

describe("standard image blocks", () => {
	it("hero, cards and columns use the fallback, the others don't import it", () => {
		const imageBlocks = STANDARD_BLOCKS.filter((b) => b.showsImages).map((b) => b.id);
		expect(imageBlocks).toEqual(["hero", "cards", "columns"]);
		for (const block of STANDARD_BLOCKS) {
			expect(block.js.includes(IMAGE_FALLBACK_JS_PATH)).toBe(!!block.showsImages);
		}
	});

	it("hero and cards show the placeholder when no image is authored, columns doesn't", () => {
		const js = (id: string) => STANDARD_BLOCKS.find((b) => b.id === id)?.js ?? "";
		expect(js("hero")).toContain("placeholderPicture()");
		expect(js("cards")).toContain("placeholderPicture()");
		expect(js("columns")).not.toContain("placeholderPicture");
		expect(js("columns")).toContain("withImageFallback(block)");
	});
});

describe("the agent's prompt", () => {
	const prompt = (projectRoot: string) =>
		buildPrompt({
			figma: { fileKey: "abc123" },
			blockName: "promo",
			projectRoot,
			withUeModel: false,
		});

	it("asks for the shared helper when the project has it", async () => {
		const root = await tmp();
		await writeImageFallback(root);
		const text = await prompt(root);
		expect(text).toContain("from '../../scripts/image-fallback.js'");
		expect(text).toContain(`The one exception is \`${IMAGE_FALLBACK_JS_PATH}\``);
	});

	it("keeps the inline placeholder when the project doesn't have it", async () => {
		const text = await prompt(await tmp());
		expect(text).not.toContain("image-fallback.js");
		expect(text).toContain("inline SVG data-URI grey box");
	});
});
