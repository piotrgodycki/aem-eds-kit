/**
 * A block's documentation, read from its code with no agent: the fields an author
 * fills in, its styles, files, breakpoints, events and changes. It is kept in
 * `blocks/<name>/README.md`, between two markers. What stands above and below them
 * is written by a person (or by the agent that built the block) and is never changed.
 */

import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { blockTable, IMAGE_TEXT } from "./block-table.js";
import { git } from "./git.js";
import { codeEvents } from "./inventory.js";
import {
	blockComponents,
	blockFields,
	type DocField,
	type FieldGroup,
	previewVariants,
} from "./preview/sample.js";
import { choiceEvents, savedChoice } from "./track.js";

interface BlockFacts {
	/** The block's own fields, then those of each item it can hold. */
	fields: FieldGroup[];
	/** Without fields, the rows an author writes in a document, from the block's sample content. */
	rows: string[][];
	variants: string[];
	files: string[];
	/** The modules its script imports. */
	imports: string[];
	/** The widths in its media queries, in px. */
	breakpoints: number[];
	events: string[];
}

export interface BlockDocs extends BlockFacts {
	name: string;
	/** What the block is for: the README's first paragraph, or null without one. */
	about: string | null;
	/** Whether the README says what the code says now. */
	readme: "missing" | "behind" | "current";
	/** The block's last commits, the newest first. */
	changes: Array<{ date: string; text: string }>;
}

const README = "README.md";
const START = "<!-- eds:docs (written by `eds block docs` from the code, edit the text above) -->";
const END = "<!-- /eds:docs -->";
// Stops at another start, so a lost end marker never takes a person's text with it.
const GENERATED = /<!-- eds:docs\b(?:(?!<!-- eds:docs\b)[\s\S])*?<!-- \/eds:docs -->/;
const MAX_CHANGES = 10;

const unique = <T>(values: T[]) => [...new Set(values)];

const unixLines = (text: string) => text.replace(/\r\n/g, "\n");

const readText = (file: string) => readFile(file, "utf-8").catch(() => "");

function sampleRows(fragment: string): string[][] {
	const table = blockTable(fragment, { imageText: IMAGE_TEXT });
	return table ? table.text.split("\n").map((row) => row.split("\t")) : [];
}

function breakpointsIn(css: string): number[] {
	const queries = [...css.matchAll(/@media([^{]*)\{/g)].map((m) => m[1]);
	const widths = queries.flatMap((q) =>
		[...q.matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1])),
	);
	return unique(widths).sort((a, b) => a - b);
}

/** What the code in `dir` says about the block; `dir` is its folder, or a draft's version of it. */
async function readBlockFacts(
	root: string,
	name: string,
	dir = path.join(root, "blocks", name),
): Promise<BlockFacts> {
	const js = await readText(path.join(dir, `${name}.js`));
	const css = await readText(path.join(dir, `${name}.css`));
	const components = await blockComponents(root, name, dir);
	const fields = blockFields(name, components);
	const files = await readdir(dir, { withFileTypes: true });
	const choice = savedChoice(js);
	return {
		fields,
		rows: fields.length ? [] : sampleRows(await readText(path.join(dir, `_${name}.preview.html`))),
		variants: previewVariants(name, components, css, js),
		files: files
			.filter((f) => f.isFile() && !f.name.startsWith(".") && f.name !== README)
			.map((f) => f.name)
			.sort(),
		imports: unique(
			[...js.matchAll(/^\s*import\s(?:[^'"]*?from\s*)?['"]([^'"]+)['"]/gm)].map((m) => m[1]),
		),
		breakpoints: breakpointsIn(css),
		events: unique([...(choice ? choiceEvents(choice) : []), ...codeEvents(js)]).sort(),
	};
}

/** Text for one table cell: no line breaks, no column ends, no HTML. */
const cell = (text: string) =>
	text.replace(/\s+/g, " ").trim().replace(/</g, "&lt;").replace(/[\\|]/g, "\\$&");

function table(head: string[], rows: string[][]): string[] {
	const line = (cells: string[]) =>
		`| ${head.map((_, i) => cell(cells[i] ?? "") || " ").join(" | ")} |`;
	return [line(head), `|${head.map(() => " --- |").join("")}`, ...rows.map(line), ""];
}

const fieldRow = (f: DocField) => [
	f.required ? `${f.label} (required)` : f.label,
	f.kind,
	f.help || (f.value ? `Starts as "${f.value}"` : ""),
];

const codeList = (values: string[]) => values.map((v) => `\`${v}\``).join(", ");

/** The part of the README that eds writes, with its markers. */
function generated(facts: BlockFacts): string {
	const out = [START, "", "## For authors", ""];
	for (const group of facts.fields) {
		if (group.item) out.push(`Each ${cell(group.item)}:`, "");
		out.push(...table(["Field", "What goes in", "Help"], group.fields.map(fieldRow)));
	}
	if (facts.rows.length) {
		const width = Math.max(...facts.rows.map((r) => r.length));
		const [head, ...rows] = facts.rows;
		out.push(...table([...head, ...Array(width - head.length).fill("")], rows));
	}
	out.push(`Styles: ${["default", ...facts.variants.map((v) => `\`${v}\``)].join(", ")}`, "");
	out.push("## For developers", "", `- Files: ${codeList(facts.files)}`);
	if (facts.imports.length) out.push(`- Loads: ${codeList(facts.imports)}`);
	if (facts.breakpoints.length)
		out.push(`- Layout changes at: ${facts.breakpoints.map((b) => `${b} px`).join(", ")}`);
	if (facts.events.length) out.push(`- Sends: ${codeList(facts.events)}`);
	return [...out, "", END].join("\n");
}

const titleOf = (name: string) =>
	name
		.split("-")
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
		.join(" ");

/** A line that starts something other than plain text: a heading, list, quote, table, picture or HTML. */
const NOT_PLAIN = /^\s*(#|>|\||<|```|~~~|\[?!\[|[-*+]\s|\d+[.)]\s)/;

/** The README around its first paragraph, which says what the block is for. */
function parts(readme: string): { title: string; about: string; rest: string } {
	const lines = readme.trimStart().split("\n");
	const title = lines[0].startsWith("# ") ? (lines.shift() ?? "") : "";
	while (lines.length && !lines[0].trim()) lines.shift();
	const end = lines.findIndex((line) => !line.trim() || NOT_PLAIN.test(line));
	const about = lines.splice(0, end === -1 ? lines.length : end);
	return { title, about: about.join(" ").trim(), rest: lines.join("\n").trim() };
}

/** The README with `about` as its first paragraph; everything else stays. */
function withAbout(readme: string, name: string, about: string): string {
	const { title, rest } = parts(readme);
	const text = about.replace(/\s+/g, " ").trim();
	return `${[title || `# ${titleOf(name)}`, text, rest].filter(Boolean).join("\n\n")}\n`;
}

/** The README with its generated part written again from `facts`. */
function withFacts(readme: string, name: string, facts: BlockFacts): string {
	const part = generated(facts);
	// A function, so "$&" in a help text isn't read as a replacement pattern.
	if (GENERATED.test(readme)) return readme.replace(GENERATED, () => part);
	const above = readme.trim() || `# ${titleOf(name)}`;
	return `${above}\n\n${part}\n`;
}

/** Writes the block's README from the code in `dir`; false when it already says the same. */
export async function writeBlockReadme(
	root: string,
	name: string,
	dir = path.join(root, "blocks", name),
	about?: string,
): Promise<boolean> {
	const file = path.join(dir, README);
	const saved = await readText(file);
	const before = unixLines(saved);
	const text = about ? withAbout(before, name, about) : before;
	const after = withFacts(text, name, await readBlockFacts(root, name, dir));
	if (after === before) return false;
	await writeFile(file, saved.includes("\r\n") ? after.replace(/\n/g, "\r\n") : after);
	return true;
}

/** Brings the READMEs eds wrote up to date for the blocks among `files`; one without is left alone. */
export async function refreshReadmes(root: string, files: string[]): Promise<void> {
	const blocks = unique(files.map((f) => /^blocks\/([^/]+)\//.exec(f)?.[1] ?? "").filter(Boolean));
	for (const name of blocks) {
		if (GENERATED.test(await readText(path.join(root, "blocks", name, README))))
			await writeBlockReadme(root, name);
	}
}

/** The block's documentation. `files` holds the project's files when they aren't the working tree. */
export async function readBlockDocs(root: string, name: string, files = root): Promise<BlockDocs> {
	const facts = await readBlockFacts(files, name);
	const readme = unixLines(await readText(path.join(files, "blocks", name, README)));
	const log = await git(root, [
		"log",
		`-${MAX_CHANGES}`,
		"--no-merges",
		"--format=%cI%x09%s",
		"--",
		`blocks/${name}`,
	]);
	return {
		name,
		about: parts(readme).about || null,
		readme: !GENERATED.test(readme)
			? "missing"
			: withFacts(readme, name, facts) === readme
				? "current"
				: "behind",
		...facts,
		changes: (log?.split("\n") ?? []).map((line) => {
			const [date, ...text] = line.split("\t");
			return { date, text: text.join("\t") };
		}),
	};
}

export const HLXIGNORE = ".hlxignore";

/**
 * `.hlxignore` with Markdown files left out of the site, or null when it already
 * leaves them out. Edge Delivery serves every other file in the repository.
 */
export function ignoringMarkdown(ignore: string): string | null {
	if (ignore.split(/\r?\n/).some((line) => line.trim() === "*.md")) return null;
	return `${ignore && !ignore.endsWith("\n") ? `${ignore}\n` : ignore}*.md\n`;
}

/** Keeps the READMEs off the site; true when `.hlxignore` had to change. */
export async function keepReadmesOffSite(root: string): Promise<boolean> {
	const file = path.join(root, HLXIGNORE);
	const next = ignoringMarkdown(existsSync(file) ? await readFile(file, "utf-8") : "");
	if (next) await writeFile(file, next);
	return next !== null;
}
