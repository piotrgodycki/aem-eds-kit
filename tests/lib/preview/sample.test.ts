import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	blockComponents,
	type Components,
	previewFile,
	previewNeeds,
	previewVariants,
	sampleBlock,
	withVariant,
} from "../../../src/lib/preview/sample.js";

const none: Components = { definitions: [], models: [], filters: [] };
const text = (name: string, label = name) => ({ component: "text", name, label });
const template = (id: string, t: object) => ({
	id,
	plugins: { xwalk: { page: { template: t } } },
});
/** The cells of each row, to compare structure without the wording. */
const rows = (html: string) =>
	html
		.split("\n")
		.map((r) => (r.replace(/^<div class="[^"]*">/, "").match(/<div>/g) ?? []).length - 1);

describe("sampleBlock", () => {
	it("gives a block with fields one row per field, folding the fields that belong together", () => {
		const html = sampleBlock("hero", {
			...none,
			models: [
				{
					id: "hero",
					fields: [
						{ component: "tab", name: "main" },
						{ component: "reference", name: "image" },
						text("imageAlt"),
						text("title"),
						{ component: "select", name: "titleType", options: [{ value: "h3" }] },
						{ component: "aem-content", name: "link" },
						{ ...text("linkText"), value: "Buy <now>" },
						{ component: "multiselect", name: "classes", options: [{ value: "dark" }] },
					],
				},
			],
		});
		expect(rows(html)).toEqual([1, 1, 1]);
		expect(html).toContain('src="/images/placeholder.svg"');
		expect(html).toContain("<h3>Sample heading</h3>");
		expect(html).toContain('<a href="#">Buy &lt;now&gt;</a>');
	});

	it("puts fields of one group into one cell", () => {
		const html = sampleBlock("teaser", {
			...none,
			models: [{ id: "teaser", fields: [text("content_title"), text("content_text")] }],
		});
		expect(rows(html)).toEqual([1]);
	});

	it("repeats the item of a block made of items, one cell per field", () => {
		const html = sampleBlock("cards", {
			definitions: [template("cards", { filter: "cards" }), template("card", { model: "card" })],
			models: [{ id: "card", fields: [{ component: "reference", name: "image" }, text("text")] }],
			filters: [{ id: "cards", components: ["card"] }],
		});
		expect(rows(html)).toEqual([2, 2, 2]);
	});

	it("names the fields of a key-value block and fills the columns of a columns block", () => {
		const keyValue = sampleBlock("feed", {
			...none,
			definitions: [template("feed", { "key-value": true })],
			models: [{ id: "feed", fields: [text("source")] }],
		});
		expect(keyValue).toContain("<div><div>source</div><div>");
		const columns = { ...none, definitions: [template("columns", { columns: "3" })] };
		expect(rows(sampleBlock("columns", columns))).toEqual([3]);
	});

	it("shows a picture beside a text for a block without a model", () => {
		const html = sampleBlock("article", none);
		expect(html).toMatch(/^<div class="article block"><div><div><picture>/);
		expect(rows(html)).toEqual([2]);
	});
});

describe("previewVariants", () => {
	it("takes the options an author can pick, also grouped ones", () => {
		const fields = [
			{
				component: "multiselect",
				name: "classes",
				options: [
					{ name: "Theme", children: [{ value: "dark" }] },
					{ value: "" },
					{ value: "wide" },
				],
			},
		];
		const c = { ...none, models: [{ id: "hero", fields }] };
		expect(previewVariants("hero", c, ".hero.other{}", "")).toEqual(["dark", "wide"]);
	});

	it("reads the CSS without a model, leaving out states the script sets", () => {
		const css = ".tabs.dark{} .tabs.is-open{}";
		expect(previewVariants("tabs", none, css, "block.classList.add('is-open')")).toEqual(["dark"]);
	});
});

describe("withVariant", () => {
	it("replaces the sample's own style and leaves other blocks' classes alone", () => {
		const html = '<div class="hero dark block"><p class="hero-text">x</p></div>';
		expect(withVariant(html, "hero", "wide")).toBe(
			'<div class="hero wide block"><p class="hero-text">x</p></div>',
		);
	});
});

describe("previewNeeds", () => {
	it("tells the blocks that need the store", () => {
		expect(previewNeeds("commerce-cart", "import x from '@dropins/storefront-cart/api.js'")).toBe(
			"store",
		);
		expect(previewNeeds("commerce-login", "import '../../scripts/initializers/auth.js'")).toBe(
			"store",
		);
		expect(
			previewNeeds("header", "import x from '@dropins/storefront-cart/api.js'"),
		).toBeUndefined();
		expect(previewNeeds("hero", "import { a } from '../../scripts/aem.js'")).toBeUndefined();
	});

	it("doesn't take a block that only imports helpers for one that needs the store", () => {
		expect(previewNeeds("article", "import { h } from '@dropins/tools/preact.js'")).toBeUndefined();
		expect(
			previewNeeds("cards", "import { rootLink } from '../../scripts/commerce.js'"),
		).toBeUndefined();
	});
});

describe("project files", () => {
	let root: string;
	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), "eds-sample-"));
	});
	afterEach(() => rm(root, { recursive: true, force: true }));

	it("reads the built component files when the block has none of its own", async () => {
		const definition = template("hero", { model: "hero" });
		await writeFile(
			path.join(root, "component-definition.json"),
			JSON.stringify({ groups: [{ components: [definition] }] }),
		);
		await writeFile(
			path.join(root, "component-models.json"),
			JSON.stringify([{ id: "hero", fields: [] }]),
		);
		expect(await blockComponents(root, "hero", path.join(root, "blocks/hero"))).toEqual({
			definitions: [definition],
			models: [{ id: "hero", fields: [] }],
			filters: [],
		});
	});

	it("serves scripts.js without its page load, and a placeholder only when the project has none", async () => {
		expect((await previewFile(root, "/images/placeholder.svg"))?.type).toBe("image/svg+xml");
		await mkdir(path.join(root, "images"));
		await writeFile(path.join(root, "images/placeholder.svg"), "<svg/>");
		expect(await previewFile(root, "/images/placeholder.svg")).toBeUndefined();

		await mkdir(path.join(root, "scripts"));
		await writeFile(
			path.join(root, "scripts/scripts.js"),
			"export async function loadPage() {}\nloadPage();\n",
		);
		const served = await previewFile(root, "/scripts/scripts.js");
		expect(served?.body.trim()).toBe("export async function loadPage() {}");
	});
});
