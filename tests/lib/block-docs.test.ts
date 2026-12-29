import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockDocs } from "../../src/commands/block/docs.js";
import {
	ignoringMarkdown,
	readBlockDocs,
	refreshReadmes,
	writeBlockReadme,
} from "../../src/lib/block-docs.js";

let root = "";
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, encoding: "utf-8" }).trim();
const put = async (file: string, text: string) => {
	await mkdir(path.dirname(path.join(root, file)), { recursive: true });
	await writeFile(path.join(root, file), text);
};
const get = (file: string) => readFile(path.join(root, file), "utf-8");
const README = "blocks/article/README.md";

const model = (help = "Up to 60 characters") =>
	JSON.stringify({
		definitions: [
			{
				id: "article",
				plugins: { xwalk: { page: { template: { model: "article", filter: "article" } } } },
			},
			{
				id: "link",
				title: "Link item",
				plugins: { xwalk: { page: { template: { model: "link" } } } },
			},
		],
		models: [
			{
				id: "article",
				fields: [
					{ component: "tab", name: "main", label: "Main" },
					{ component: "text", name: "title", label: "Title", required: true, description: help },
					{ component: "text", name: "more", label: "Link text", value: "Read | more" },
					{
						component: "select",
						name: "side",
						label: "Side",
						options: [
							{ name: "Left", value: "l" },
							{ name: "Right", value: "r" },
						],
					},
					{
						component: "container",
						name: "cta",
						label: "Button",
						fields: [{ component: "aem-content", name: "url", label: "Page" }],
					},
					{
						component: "multiselect",
						name: "classes",
						options: [{ name: "Featured", value: "featured" }],
					},
				],
			},
			{ id: "link", fields: [{ component: "aem-content", name: "href", label: "Address" }] },
		],
		filters: [{ id: "article", components: ["link"] }],
	});

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "eds-docs-"));
	git("init", "-q");
	git("config", "user.name", "Test");
	git("config", "user.email", "test@example.com");
	await put("fstab.yaml", "mountpoints:\n");
	await put("blocks/article/_article.json", model());
	await put(
		"blocks/article/article.js",
		"import { a } from '../../scripts/aem.js';\nexport default function decorate(block) {\n  block.dispatchEvent(new CustomEvent('article_open'));\n  window.dataLayer.push({ event: 'article_click' });\n}\n",
	);
	await put(
		"blocks/article/article.css",
		"@media (width >= 900px) { .article { gap: 40px; } }\n@media (min-width: 600px) { .article { gap: 20px; } }\n",
	);
	git("add", "-A");
	git("commit", "-qm", "Add the article block");
	vi.spyOn(process, "cwd").mockReturnValue(root);
});
afterEach(async () => {
	vi.restoreAllMocks();
	process.exitCode = undefined;
	await rm(root, { recursive: true, force: true });
});

describe("block documentation", () => {
	it("reads fields, items, styles, files, imports, breakpoints, events and changes", async () => {
		const docs = await readBlockDocs(root, "article");
		expect(docs).toMatchObject({
			about: null,
			readme: "missing",
			variants: ["featured"],
			files: ["_article.json", "article.css", "article.js"],
			imports: ["../../scripts/aem.js"],
			breakpoints: [600, 900],
			events: ["article_click", "article_open"],
			rows: [],
		});
		expect(docs.fields.map((g) => g.item)).toEqual([undefined, "Link item"]);
		expect(docs.fields[0].fields.map((f) => [f.label, f.kind, f.required])).toEqual([
			["Title", "Text", true],
			["Link text", "Text", false],
			["Side", "One of: Left, Right", false],
			["Button: Page", "Link", false],
		]);
		expect(docs.changes.map((c) => c.text)).toEqual(["Add the article block"]);
	});

	it("shows the sample content's rows for a block without fields", async () => {
		await put("blocks/quote/quote.js", "");
		await put(
			"blocks/quote/_quote.preview.html",
			'<div class="quote block"><div><div>Good bread</div><div>Anna</div></div></div>',
		);
		expect((await readBlockDocs(root, "quote")).rows).toEqual([["Quote"], ["Good bread", "Anna"]]);
		await writeBlockReadme(root, "quote");
		expect(await get("blocks/quote/README.md")).toContain("| Good bread | Anna |");
	});

	it("writes the README once and says when the code has moved on", async () => {
		expect(await writeBlockReadme(root, "article")).toBe(true);
		expect(await get(README)).toContain("| Title (required) | Text | Up to 60 characters |");
		expect(await get(README)).toContain('Starts as "Read \\| more"');
		expect(await writeBlockReadme(root, "article")).toBe(false);
		expect((await readBlockDocs(root, "article")).readme).toBe("current");

		await put("blocks/article/_article.json", model("Costs $& up to 70"));
		expect((await readBlockDocs(root, "article")).readme).toBe("behind");
		await refreshReadmes(root, ["blocks/article/_article.json", "styles/styles.css"]);
		expect(await get(README)).toContain("Costs $& up to 70");
		expect((await readBlockDocs(root, "article")).readme).toBe("current");
	});

	it("keeps what a person wrote above and below, and changes only the first paragraph", async () => {
		await put(README, "# News article\nOld words.\n\n![Look](look.png)\n");
		await writeBlockReadme(root, "article");
		await writeFile(path.join(root, README), `${await get(README)}\n## Notes\n\nAsk Anna.\n`);
		await writeBlockReadme(root, "article", undefined, "For the\nfront page.");
		const readme = await get(README);
		expect(readme).toMatch(
			/^# News article\n\nFor the front page\.\n\n!\[Look\]\(look\.png\)\n\n<!-- eds:docs/,
		);
		expect(readme).not.toContain("Old words");
		expect(readme.trimEnd().endsWith("## Notes\n\nAsk Anna.")).toBe(true);
		expect((await readBlockDocs(root, "article")).about).toBe("For the front page.");
	});

	it("leaves a README it never wrote alone when a change touches the block", async () => {
		await put(README, "# By hand\n");
		await refreshReadmes(root, ["blocks/article/article.js"]);
		expect(await get(README)).toBe("# By hand\n");
	});

	it("leaves Markdown out of the site once", () => {
		expect(ignoringMarkdown("")).toBe("*.md\n");
		expect(ignoringMarkdown("test/*")).toBe("test/*\n*.md\n");
		expect(ignoringMarkdown(".*\r\n*.md\r\n")).toBeNull();
	});
});

describe("eds block docs", () => {
	it("only reads without --write", async () => {
		await blockDocs("article", {});
		expect(git("status", "--short")).toBe("");
	});

	it("commits on a branch and leaves the working tree as it was", async () => {
		await put(".hlxignore", "test/*\n");
		await blockDocs("article", { about: "An article teaser.", branch: "feature/EDS-1" });
		expect(git("show", `feature/EDS-1:${README}`)).toContain("An article teaser.");
		expect(git("show", "feature/EDS-1:.hlxignore")).toBe("test/*\n*.md");
		expect(existsSync(path.join(root, README))).toBe(false);
		expect(await get(".hlxignore")).toBe("test/*\n");
	});

	it("refuses an unknown block, --about without a name, and main", async () => {
		for (const [name, options] of [
			["nope", {}],
			[undefined, { about: "x" }],
			["article", { branch: "main" }],
		] as const) {
			process.exitCode = undefined;
			await blockDocs(name, options);
			expect(process.exitCode).toBe(1);
		}
		expect(git("status", "--short")).toBe("");
	});
});
