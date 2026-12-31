import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	galleryPreview,
	loadBlockForPreview,
	startBlockFrameServer,
	startFrameServer,
	startPreview,
} from "../../src/commands/block/preview.js";

const stop = vi.hoisted(() => ({ close: async () => {} }));
vi.mock("../../src/lib/session.js", () => ({
	stopHint: () => "",
	waitForStop: async (close: () => Promise<void>) => {
		stop.close = close;
	},
}));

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

describe("the header's preview", () => {
	const realFetch = globalThis.fetch;
	const site = vi.fn(async () => new Response("the site's menu"));

	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), "eds-header-"));
		await mkdir(path.join(root, "blocks/header"), { recursive: true });
		await writeFile(path.join(root, "blocks/header/header.js"), "");
		await writeFile(path.join(root, "blocks/header/header.css"), ".header.dark { color: red; }");
		await writeFile(path.join(root, "fstab.yaml"), "mountpoints:\n");
		await writeFile(path.join(root, "head.html"), "");
		execFileSync("git", ["init", "-q"], { cwd: root });
		execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/shop.git"], {
			cwd: root,
		});
		vi.spyOn(process, "cwd").mockReturnValue(root);
		site.mockClear();
		vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
			String(url).startsWith("https://main--shop--acme.aem.page/") ? site() : realFetch(url, init),
		);
	});
	afterEach(async () => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		await rm(root, { recursive: true, force: true });
	});

	const get = async (url: string, file: string) => (await fetch(new URL(file, url))).text();

	it("has the site's menu, on its own, in the gallery and as a draft", async () => {
		const own = await startPreview("header", { port: "8941", open: false });
		expect(await get(own?.url ?? "", "/nav.plain.html")).toBe("the site's menu");
		await own?.close();

		await galleryPreview({ port: "8951", open: false });
		expect(await get("http://127.0.0.1:8951/", "/nav.plain.html")).toBe("the site's menu");
		await stop.close();

		const dir = path.join(root, "blocks/header");
		const { server } = await startBlockFrameServer(root, "header", dir, 8961);
		expect(await get(server.url, "/nav.plain.html")).toBe("the site's menu");
		await server.close();
	});

	it("has the stand-in menu in the checks of blocks/, which never read the site", async () => {
		const server = await startFrameServer(root, undefined, 8971);
		expect(await get(server.url, "/nav.plain.html")).toContain("Products");
		expect(site).not.toHaveBeenCalled();
		await server.close();
	});

	it("keeps its variants and has no sample text", async () => {
		const server = await startFrameServer(root, undefined, 8981);
		expect(await get(server.url, "/__eds_frame/header/dark")).toContain(
			'class="header dark block"',
		);
		await server.close();
		const block = await loadBlockForPreview(root, "header");
		expect(block?.placeholder).toBe(false);
		expect(block?.sampleContent).toBe('<div class="header block" data-block-name="header"></div>');
	});
});
