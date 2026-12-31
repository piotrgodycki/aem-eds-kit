import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { blockVariants } from "../block-table.js";
import { PLACEHOLDER_SVG } from "../scaffold/image-fallback.js";
import { escapeRe } from "../track.js";

/**
 * The content a block is previewed with when it has no `_<name>.preview.html`:
 * sample text for each field of its Universal Editor model, in the rows and
 * cells the site would deliver. Nothing is read from the site and no agent runs.
 */

interface Field {
	component?: string;
	name: string;
	label?: string;
	value?: unknown;
	valueType?: string;
	options?: Option[];
	required?: boolean;
	description?: string;
	/** The fields of a `container`. */
	fields?: Field[];
}

interface Option {
	name?: string;
	value?: string;
	/** A group of options. */
	children?: Option[];
}

interface Definition {
	id: string;
	title?: string;
	plugins?: {
		xwalk?: {
			page?: {
				template?: {
					model?: string;
					filter?: string;
					columns?: string | number;
					"key-value"?: boolean;
				};
			};
		};
	};
}

/** What a project's component JSON says about its blocks. */
export interface Components {
	definitions: Definition[];
	models: Array<{ id: string; fields?: Field[] }>;
	filters: Array<{ id: string; components?: string[] }>;
}

/** Served by the preview itself when the project has no placeholder of its own. */
const PLACEHOLDER_ROUTE = "/images/placeholder.svg";
const PICTURE = `<picture><img src="${PLACEHOLDER_ROUTE}" alt="" width="1600" height="900"></picture>`;
const SENTENCE = "Sample text, two short sentences long. It shows how the block wraps its lines.";

/** How many items a block made of items (cards, tabs) is shown with. */
const ITEMS = 3;

/** Fields the site folds into another one: `imageAlt` into `image`, `linkText` into `link`. */
const FOLDED = /(MimeType|Type|Title|Text|Alt)$/;

/** Text made safe for HTML, inside an attribute too. */
export const esc = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function readJson(file: string): Promise<unknown> {
	if (!existsSync(file)) return null;
	try {
		return JSON.parse(await readFile(file, "utf-8"));
	} catch {
		return null;
	}
}

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []);

/** The block's own `_<name>.json`, else the project's built component files. */
export async function blockComponents(
	projectRoot: string,
	name: string,
	blockDir: string,
): Promise<Components> {
	const own = (await readJson(path.join(blockDir, `_${name}.json`))) as Partial<Components> | null;
	if (own)
		return {
			definitions: list(own.definitions),
			models: list(own.models),
			filters: list(own.filters),
		};
	const root = (file: string) => readJson(path.join(projectRoot, file));
	const built = (await root("component-definition.json")) as {
		groups?: Array<{ components?: Definition[] }>;
	} | null;
	return {
		definitions: list<{ components?: Definition[] }>(built?.groups).flatMap((g) =>
			list<Definition>(g.components),
		),
		models: list(await root("component-models.json")),
		filters: list(await root("component-filters.json")),
	};
}

const isVariantField = (f: Field) => f.name === "classes" || f.name.startsWith("classes_");

function optionValues(options: Option[] | undefined): string[] {
	return list<Option>(options).flatMap((o) => [
		...(o.value ? [o.value] : []),
		...optionValues(o.children),
	]);
}

const templateOf = (c: Components, id: string) =>
	c.definitions.find((d) => d.id === id)?.plugins?.xwalk?.page?.template;

function fieldsOf(c: Components, id: string): Field[] {
	const model = templateOf(c, id)?.model ?? id;
	return list<Field>(c.models.find((m) => m.id === model)?.fields).filter((f) => f.name);
}

/** A field as the block's documentation names it. */
export interface DocField {
	label: string;
	/** What the author puts in, in words: "Picture", "One of: Left, Right". */
	kind: string;
	required: boolean;
	help: string;
	/** What it starts as, when the model says. */
	value: string;
}

/** The fields of the block itself, or of one kind of item in it. */
export interface FieldGroup {
	/** The item's title; none for the block itself. */
	item?: string;
	fields: DocField[];
}

const KINDS: Record<string, string> = {
	text: "Text",
	textarea: "Text",
	richtext: "Formatted text",
	reference: "Picture or file",
	"custom-asset": "Picture or file",
	"custom-asset-namespace:custom-asset": "Picture or file",
	"aem-content": "Link",
	"aem-content-fragment": "Content Fragment",
	"aem-experience-fragment": "Experience Fragment",
	"aem-tag": "Tags",
	boolean: "Yes or no",
	number: "Number",
	date: "Date",
	"date-time": "Date and time",
};

const optionNames = (options: Option[] | undefined): string[] =>
	list<Option>(options).flatMap((o) =>
		o.children ? optionNames(o.children) : [o.name || o.value || ""].filter(Boolean),
	);

function kindOf(f: Field): string {
	const names = optionNames(f.options).join(", ");
	if (names)
		return `${/^(multiselect|checkbox-group)$/.test(f.component ?? "") ? "Any" : "One"} of: ${names}`;
	return KINDS[f.component ?? "text"] ?? f.component ?? "Text";
}

function docFields(fields: Field[], inside = ""): DocField[] {
	return fields
		.filter((f) => f.component !== "tab" && !isVariantField(f))
		.flatMap((f) => {
			const label = inside + (f.label || f.name);
			if (f.component === "container") return docFields(list(f.fields), `${label}: `);
			return {
				label,
				kind: kindOf(f),
				required: f.required === true,
				help: f.description ?? "",
				value: typeof f.value === "string" || typeof f.value === "number" ? String(f.value) : "",
			};
		});
}

const itemsOf = (name: string, c: Components) =>
	list<string>(c.filters.find((f) => f.id === (templateOf(c, name)?.filter ?? name))?.components);

/** What an author fills in: the block's own fields, then each kind of item it can hold. */
export function blockFields(name: string, c: Components): FieldGroup[] {
	const items = itemsOf(name, c).map((id) => ({
		item: c.definitions.find((d) => d.id === id)?.title ?? id,
		fields: docFields(fieldsOf(c, id)),
	}));
	return [{ fields: docFields(fieldsOf(c, name)) }, ...items].filter((g) => g.fields.length);
}

/**
 * The block's variants: the options its `classes` fields offer the author, else the
 * styles in its CSS, without the states its own script sets (`.tabs.is-open`).
 */
export function previewVariants(name: string, c: Components, css: string, js: string): string[] {
	const offered = fieldsOf(c, name)
		.filter(isVariantField)
		.flatMap((f) => optionValues(f.options));
	if (offered.length) return [...new Set(offered)];
	const setByScript = (v: string) =>
		new RegExp(`classList\\.\\w+\\([^)]*['"\`]${escapeRe(v)}['"\`]`).test(js);
	return blockVariants(css, name).filter((v) => !setByScript(v));
}

function sampleText(f: Field): string {
	if (typeof f.value === "string" && f.value) return esc(f.value);
	const label = esc(f.label || f.name);
	if (/title|heading|headline/i.test(f.name)) return "Sample heading";
	if (/text|description|body|copy|content|quote/i.test(f.name)) return SENTENCE;
	return label;
}

/** One field as the site delivers it; `folded` are the fields that belong to it. */
function sampleValue(f: Field, folded: Map<string, Field>): string {
	switch (f.component) {
		case "reference":
		case "custom-asset":
		case "custom-asset-namespace:custom-asset":
			return /video|file|document|pdf/i.test(f.name) ? link(f, folded) : PICTURE;
		case "aem-content":
			return link(f, folded);
		case "richtext":
			return typeof f.value === "string" && f.value ? f.value : `<p>${SENTENCE}</p>`;
		case "select":
		case "radio-group":
			return esc(String(f.value || optionValues(f.options)[0] || ""));
		case "multiselect":
		case "checkbox-group":
			return esc(list<string>(f.value).join(","));
		case "boolean":
			return String(f.value ?? false);
		case "number":
			return String(f.value ?? 1);
		case "date-time":
		case "date":
			return "2026-01-15";
		case "container":
			return "";
	}
	const type = folded.get("Type");
	if (!type) return `<p>${sampleText(f)}</p>`;
	const tag = String(type.value || optionValues(type.options)[0] || "h2");
	return /^h[1-6]$/.test(tag) ? `<${tag}>${sampleText(f)}</${tag}>` : `<p>${sampleText(f)}</p>`;
}

function link(f: Field, folded: Map<string, Field>): string {
	const text = folded.get("Text");
	const label = typeof text?.value === "string" && text.value ? text.value : f.label || "Read more";
	return `<p><a href="#">${esc(label)}</a></p>`;
}

/** The cells a model's fields make: folded fields join theirs, `group_field`s share a cell. */
function cells(fields: Field[]): Array<{ name: string; html: string }> {
	const shown = fields.filter((f) => f.component !== "tab" && !isVariantField(f));
	const names = new Set(shown.map((f) => f.name));
	const base = (f: Field) => {
		const short = f.name.replace(FOLDED, "");
		return short !== f.name && names.has(short) ? short : null;
	};
	const out = new Map<string, string>();
	for (const f of shown) {
		if (base(f)) continue;
		const folded = new Map(
			shown.filter((o) => base(o) === f.name).map((o) => [o.name.slice(f.name.length), o]),
		);
		const cell = f.name.includes("_") ? f.name.split("_")[0] : f.name;
		out.set(cell, (out.get(cell) ?? "") + sampleValue(f, folded));
	}
	return [...out].map(([name, html]) => ({ name, html }));
}

const row = (contents: string[]) => `<div>${contents.map((c) => `<div>${c}</div>`).join("")}</div>`;

const HEADING_TEXT_LINK = `<h2>Sample heading</h2><p>${SENTENCE}</p><p><a href="#">Read more</a></p>`;

/** The rows of a block with columns, items or fields; none when no model describes it. */
function modelRows(name: string, c: Components): string[] {
	const template = templateOf(c, name);
	const columns = Number(template?.columns);
	if (columns > 0)
		return [
			row(Array.from({ length: columns }, (_, i) => (i === 0 ? PICTURE : HEADING_TEXT_LINK))),
		];

	const own = cells(fieldsOf(c, name)).map((cell) =>
		row(template?.["key-value"] ? [esc(cell.name), cell.html] : [cell.html]),
	);
	const kinds = itemsOf(name, c)
		.map((id) => cells(fieldsOf(c, id)).map((cell) => cell.html))
		.filter((item) => item.length);
	const items = kinds.length === 1 ? Array(ITEMS).fill(kinds[0]) : kinds;
	return [...own, ...items.map(row)];
}

/** The whole block, as `<div class="name block">` with sample content in it. */
export function sampleBlock(name: string, c: Components): string {
	// The header and footer load their own content, so an author gives them none.
	if (isPageChrome(name)) return `<div class="${name} block" data-block-name="${name}"></div>`;
	const rows = modelRows(name, c);
	// A block written in documents has no model: a picture beside a text is the usual row.
	if (!rows.length) rows.push(row([PICTURE, HEADING_TEXT_LINK]));
	return `<div class="${name} block">${rows.join("\n")}</div>`;
}

/** The same block in one of its variants, in place of the style its sample has. */
export function withVariant(html: string, name: string, variant: string): string {
	return html.replace(
		new RegExp(`class="${escapeRe(name)}(?=[\\s"])[^"]*"`),
		() => `class="${name} ${esc(variant)} block"`,
	);
}

/** The blocks every page has around its content. The site's /nav and /footer pages hold what they show. */
export const isPageChrome = (name: string) => name === "header" || name === "footer";

/**
 * Why a block can't be shown on its own: it asks the store. The header and footer often
 * do for a cart or a sign-in, and still show their menus without an answer.
 * `@dropins/tools` and scripts/commerce.js hold helpers any block may use, so they don't count.
 */
export type PreviewNeeds = "store";

export function previewNeeds(name: string, js: string): PreviewNeeds | undefined {
	if (isPageChrome(name)) return undefined;
	if (/(?:@dropins|__dropins__)\/(?!tools\/)|\/initializers\//.test(js)) return "store";
	return undefined;
}

/**
 * Project files the preview answers itself: the placeholder when the project has none,
 * and scripts.js without its page load, which would decorate the block a second time
 * when the block imports a helper from there.
 */
export async function previewFile(projectRoot: string, urlPath: string) {
	const file = path.join(projectRoot, urlPath);
	if (urlPath === PLACEHOLDER_ROUTE && !existsSync(file))
		return { body: PLACEHOLDER_SVG, type: "image/svg+xml" };
	if (urlPath === "/scripts/scripts.js" && existsSync(file)) {
		const js = await readFile(file, "utf-8");
		return {
			body: js.replace(/^(?:await )?loadPage\(\);?[ \t]*$/m, ""),
			type: "text/javascript; charset=utf-8",
		};
	}
	return undefined;
}
