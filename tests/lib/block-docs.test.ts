import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
import { events } from "../../src/lib/events.js";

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
				plugins: { xwalk: { page: { template: { model: "article", filter: "links" } } } },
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
						component: "checkbox-group",
						name: "tags",
						label: "Tags",
						options: [{ name: "New", value: "new" }],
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
		filters: [{ id: "links", components: ["link"] }],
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
		"import { a } from '../../scripts/aem.js';\nexport default function decorate(block) {\n  block.dispatchEvent(new CustomEvent('article_open'));\n  window.dataLayer.push({ event: 'article_click' });\n  window.adobeDataLayer.push({ event: 'article_seen' });\n  block.dispatchEvent(new Event('article_ready'));\n}\n",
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
			events: ["article_click", "article_open", "article_ready", "article_seen"],
			rows: [],
		});
		expect(docs.fields.map((g) => g.item)).toEqual([undefined, "Link item"]);
		expect(docs.fields[0].fields.map((f) => [f.label, f.kind, f.required])).toEqual([
			["Title", "Text", true],
			["Link text", "Text", false],
			["Side", "One of: Left, Right", false],
			["Tags", "Any of: New", false],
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

	it.each([
		["a heading right under it", "# A\n\nOld.\n## Notes\nKEEP\n", "Old."],
		["a list", "# A\n\n- KEEP\n", ""],
		["a fence", "# A\n\n~~~\nKEEP\n~~~\n", ""],
		["a badge", "# A\n\n[![KEEP](b.svg)](ci)\n", ""],
		["a quote", "# A\n\n> KEEP\n", ""],
		["no title", "Old words.\n\nKEEP\n", "Old words."],
	])("changes what the block is for next to %s, and nothing else", async (_what, before, old) => {
		await put(README, before);
		await writeBlockReadme(root, "article", undefined, "New.");
		const readme = await get(README);
		expect(readme).toContain("KEEP");
		if (old) expect(readme).not.toContain(old);
		expect((await readBlockDocs(root, "article")).about).toBe("New.");
	});

	it("doesn't take the marker for the text when no blank line parts them", async () => {
		await writeBlockReadme(root, "article", undefined, "Intro.");
		await writeFile(path.join(root, README), (await get(README)).replace("Intro.\n\n", "Intro.\n"));
		await writeBlockReadme(root, "article", undefined, "New.");
		expect((await get(README)).match(/<!-- eds:docs/g)).toHaveLength(1);
	});

	it("keeps a person's text when the end marker was lost", async () => {
		await writeBlockReadme(root, "article");
		await writeFile(
			path.join(root, README),
			(await get(README)).replace("<!-- /eds:docs -->", "KEEP below"),
		);
		await writeBlockReadme(root, "article");
		await put("blocks/article/_article.json", model("Up to 70"));
		await writeBlockReadme(root, "article");
		expect(await get(README)).toContain("KEEP below");
		expect(await get(README)).toContain("Up to 70");
	});

	it("reads and writes a README with Windows line ends", async () => {
		await writeBlockReadme(root, "article", undefined, "Intro.");
		await writeFile(path.join(root, README), (await get(README)).replace(/\n/g, "\r\n"));
		expect((await readBlockDocs(root, "article")).readme).toBe("current");
		await writeBlockReadme(root, "article", undefined, "New.");
		expect((await get(README)).replace(/\r\n/g, "")).not.toContain("\n");
	});

	it("keeps a backslash and a column end in a help text from breaking the table", async () => {
		await put("blocks/article/_article.json", model("C:\\img | a\\|b"));
		await writeBlockReadme(root, "article");
		expect(await get(README)).toContain("C:\\\\img \\| a\\\\\\|b |");
	});

	it("keeps a help text with a line break and HTML in one cell, as text", async () => {
		await put("blocks/article/_article.json", model("Use <h2>\nor less"));
		await writeBlockReadme(root, "article");
		expect(await get(README)).toContain("Use &lt;h2> or less |");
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

	it("writes every block's README with --write", async () => {
		await put("blocks/quote/quote.js", "");
		await blockDocs(undefined, { write: true });
		expect(existsSync(path.join(root, README))).toBe(true);
		expect(existsSync(path.join(root, "blocks/quote/README.md"))).toBe(true);
		expect(await get(".hlxignore")).toBe("*.md\n");
	});

	it("writes on top of what the branch has, not of the working tree", async () => {
		await blockDocs("article", { about: "First sentence.", branch: "feature/EDS-1" });
		await blockDocs("article", { write: true });
		await put("blocks/article/article.css", ".article.wide { gap: 0; }");
		await blockDocs("article", { branch: "feature/EDS-1" });
		expect(process.exitCode).toBeUndefined();
		const readme = git("show", `feature/EDS-1:${README}`);
		expect(readme).toContain("First sentence.");
		expect(readme).toContain("Layout changes at: 600 px, 900 px");
		await blockDocs("article", { branch: "feature/EDS-2" });
		expect(git("show", `feature/EDS-2:${README}`)).toContain("Layout changes at: 600 px, 900 px");
	});

	it("continues a branch that is only on origin", async () => {
		const main = git("branch", "--show-current");
		git("switch", "-qc", "theirs");
		await put(README, "# Article\n\nTheir words.\n");
		git("add", "-A");
		git("commit", "-qm", "theirs");
		git("update-ref", "refs/remotes/origin/feature/EDS-1", "HEAD");
		git("switch", "-q", main);
		await blockDocs("article", { branch: "feature/EDS-1" });
		expect(git("show", `feature/EDS-1:${README}`)).toContain("Their words.");
		expect(git("log", "-1", "--format=%s", "feature/EDS-1^")).toBe("theirs");
	});

	it("doesn't write through a link on the branch that leads out of the project", async () => {
		const outside = `${root}-outside.md`;
		await writeFile(outside, "Not ours.");
		try {
			const main = git("branch", "--show-current");
			git("switch", "-qc", "feature/EDS-1");
			await symlink(outside, path.join(root, README));
			git("add", "-A");
			git("commit", "-qm", "link");
			git("switch", "-q", main);
			await blockDocs("article", { about: "New.", branch: "feature/EDS-1" });
			expect(process.exitCode).toBe(1);
			expect(await readFile(outside, "utf-8")).toBe("Not ours.");
		} finally {
			await rm(outside, { force: true });
		}
	});

	it("pushes what an earlier push left behind, and nothing when all is pushed", async () => {
		const bare = `${root}-origin.git`;
		git("remote", "add", "origin", "https://github.com/acme/site.git");
		git("config", `url.${bare}.pushInsteadOf`, "https://github.com/acme/site.git");
		const run = async () => {
			const seen: unknown[] = [];
			vi.spyOn(events, "emit").mockImplementation((e) => void seen.push(e));
			await blockDocs("article", { about: "New.", branch: "feature/EDS-1" });
			return seen;
		};
		try {
			await run();
			expect(process.exitCode).toBe(1);
			git("init", "-q", "--bare", bare);
			const commit = git("rev-parse", "feature/EDS-1");
			expect(await run()).toContainEqual(
				expect.objectContaining({ type: "pushed", branch: "feature/EDS-1", commit, pushed: true }),
			);
			expect(git("--git-dir", bare, "rev-parse", "feature/EDS-1")).toBe(commit);
			expect(await run()).not.toContainEqual(expect.objectContaining({ type: "pushed" }));
		} finally {
			await rm(bare, { recursive: true, force: true });
		}
	});

	it("refuses the branch that is checked out", async () => {
		git("switch", "-qc", "feature/EDS-1");
		await blockDocs("article", { branch: "feature/EDS-1" });
		expect(process.exitCode).toBe(1);
		expect(git("status", "--short")).toBe("");
	});

	it("reports the README as it is on the branch", async () => {
		const seen: unknown[] = [];
		vi.spyOn(events, "emit").mockImplementation((e) => void seen.push(e));
		await blockDocs("article", { about: "New.", branch: "feature/EDS-1" });
		expect(seen.at(-1)).toMatchObject({
			type: "block-docs",
			blocks: [{ name: "article", about: "New.", readme: "current" }],
		});
	});

	it("says a block has to be committed before its README goes on a branch", async () => {
		await put("blocks/quote/quote.js", "");
		await blockDocs("quote", { branch: "feature/EDS-1" });
		expect(process.exitCode).toBe(1);
		expect(() => git("rev-parse", "--verify", "--quiet", "feature/EDS-1")).toThrow();
	});

	it("commits on a branch and leaves the working tree as it was", async () => {
		await put(".hlxignore", "test/*\n");
		git("add", ".hlxignore");
		git("commit", "-qm", "ignore");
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
