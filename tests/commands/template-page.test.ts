import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { templatePageNew } from "../../src/commands/template-page.js";
import { events } from "../../src/lib/events.js";
import { logger } from "../../src/lib/logger.js";

const SOURCE = "https://admin.da.live/source/acme/store/campaigns/summer.html";
const page = { path: "/campaigns/summer", title: "Summer <sale>" };
let root: string;
let spec: string;
/** What DA answers when asked for the page. */
let found: number;
let written: Array<{ url: string; html: string }>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "eds-page-"));
	await writeFile(
		path.join(root, "fstab.yaml"),
		"mountpoints:\n  /: https://content.da.live/acme/store/\n",
	);
	await mkdir(path.join(root, "blocks", "cards"), { recursive: true });
	await writeFile(
		path.join(root, "blocks", "cards", "_cards.preview.html"),
		'<div class="cards"><div><div><picture><img src="./boots.png"></picture></div><div>Boots</div></div></div>',
	);
	spec = path.join(root, "campaign.json");
	await writeFile(
		spec,
		JSON.stringify({
			name: "campaign",
			sections: [
				{ blocks: [{ name: "hero", variant: ["dark"], fields: { title: "Headline" } }] },
				{ style: ["highlight", "wide"], blocks: [{ name: "cards" }] },
			],
		}),
	);
	found = 404;
	written = [];
	vi.spyOn(process, "cwd").mockReturnValue(root);
	error = vi.spyOn(logger, "error").mockImplementation(() => {});
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		if (init?.method !== "POST") return new Response("", { status: found });
		const data = (init.body as FormData).get("data") as Blob;
		written.push({ url, html: await data.text() });
		return new Response("", { status: 201 });
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	process.exitCode = undefined;
});

describe("eds template page", () => {
	it("writes the template as a new page's document", async () => {
		const emit = vi.spyOn(events, "emit");
		await templatePageNew(spec, { ...page, description: "Hot offers" });
		expect(written).toHaveLength(1);
		expect(written[0].url).toBe(SOURCE);
		const { html } = written[0];
		expect(html).toContain('<div class="hero dark"><div><div>Headline</div></div></div>');
		expect(html).toContain("<div><p>[Add your image here]</p></div><div>Boots</div>");
		expect(html).not.toContain("<img");
		expect(html).toContain(
			'<div class="section-metadata"><div><div>Style</div><div>highlight, wide</div></div></div>',
		);
		expect(html).toContain("<div>Title</div><div>Summer &lt;sale&gt;</div>");
		expect(html).toContain("<div>Description</div><div>Hot offers</div>");
		expect(emit).toHaveBeenCalledWith({
			type: "page-created",
			path: "/campaigns/summer",
			editor: "https://da.live/edit#/acme/store/campaigns/summer",
			preview: null,
		});
	});

	it("never writes over a page", async () => {
		found = 200;
		await templatePageNew(spec, page);
		expect(written).toEqual([]);
		expect(error).toHaveBeenCalledWith(expect.stringContaining("already"));
		expect(process.exitCode).toBe(1);
	});

	it("writes nothing when DA doesn't say whether the page exists", async () => {
		found = 401;
		await expect(templatePageNew(spec, page)).rejects.toThrow("DA_TOKEN");
		expect(written).toEqual([]);
	});

	it.each(["/campaigns/", "/", "campaigns/summer", "/Summer", "/a/../b"])(
		"refuses %s as an address",
		async (address) => {
			await templatePageNew(spec, { ...page, path: address });
			expect(written).toEqual([]);
			expect(process.exitCode).toBe(1);
		},
	);

	it("says that pages in AEM aren't supported yet", async () => {
		await writeFile(
			path.join(root, "fstab.yaml"),
			"mountpoints:\n  /: https://author-p1-e2.adobeaemcloud.com/content/site\n",
		);
		await templatePageNew(spec, page);
		expect(written).toEqual([]);
		expect(error).toHaveBeenCalledWith(expect.stringContaining("in AEM"));
	});
});
