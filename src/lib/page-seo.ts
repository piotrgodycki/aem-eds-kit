/** What a page's HTML tells search engines and shares, and what is missing or odd in it. */

/** Longer ones are cut in search results. A habit of the trade, not a rule of Google's, so only a warning. */
const TITLE_LENGTH = 60;
const DESCRIPTION_LENGTH = 160;

export interface PageTags {
	title: string;
	description: string;
	/** The picture shown where the page is shared (og:image). */
	image: string;
	canonical: string;
	robots: string;
	/** Parts of pages its metadata names, e.g. mini-cart for mini-cart: /en/mini-cart. */
	parts: string[];
	/** Every `<a href>` in the page, as written. */
	links: string[];
}

type SeoTag = "title" | "description" | "image" | "canonical" | "robots";

export interface SeoProblem {
	tag: SeoTag;
	level: "fail" | "warn";
	detail: string;
}

/** `&amp;` last, so "&amp;lt;" stays the text "&lt;". */
const decode = (s: string) =>
	s
		.replace(/&#x([0-9a-f]{1,6});/gi, (all, hex) => character(Number.parseInt(hex, 16), all))
		.replace(/&#(\d{1,7});/g, (all, n) => character(Number(n), all))
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ")
		.trim();
const character = (code: number, written: string) =>
	code <= 0x10ffff ? String.fromCodePoint(code) : written;

/**
 * A comment or a script is taken whole, so nothing inside it is read as a tag. An attribute's value
 * may hold a ">". What is never closed runs to the end, as in a browser, which also keeps the
 * reading quick on any input.
 */
const TAGS =
	/<!--[\s\S]*?(?:-->|$)|<(script|style|template)\b[\s\S]*?(?:<\/\1\s*>|$)|<title\b[^>]*(?:>([\s\S]*?)(?:<\/title>|$)|$)|<(meta|link|a)\s((?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*)(?:>|$)/gi;

function attributesOf(tag: string): Record<string, string> {
	const attributes: Record<string, string> = {};
	for (const [, key, double, single, bare] of tag.matchAll(
		/(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
	))
		attributes[key.toLowerCase()] ??= decode(double ?? single ?? bare);
	return attributes;
}

/** Metadata that gives a path under its own name says where a part of the page is, as nav and footer do. */
export const namesPart = (key: string, value: unknown) =>
	typeof value === "string" && value.startsWith("/") && value.endsWith(`/${key}`);

export function readTags(html: string): PageTags {
	const meta = new Map<string, string>();
	const links: string[] = [];
	let title = "";
	let canonical = "";
	for (const [, , titleText, name, written] of html.matchAll(TAGS)) {
		if (titleText !== undefined) title ||= decode(titleText);
		if (!name) continue;
		const tag = attributesOf(written);
		if (name.toLowerCase() === "a") {
			if (tag.href) links.push(tag.href);
		} else if (name.toLowerCase() === "link") {
			if (tag.rel?.toLowerCase() === "canonical") canonical ||= tag.href ?? "";
		} else {
			const key = (tag.name ?? tag.property)?.toLowerCase();
			if (key && tag.content && !meta.has(key)) meta.set(key, tag.content);
		}
	}
	return {
		title,
		description: meta.get("description") ?? "",
		image: meta.get("og:image") ?? "",
		canonical,
		robots: meta.get("robots") ?? "",
		parts: [...meta].filter(([key, value]) => namesPart(key, value)).map(([key]) => key),
		links,
	};
}

/** Whole words only: max-image-preview:none is about pictures. */
export const isNoindex = (robots: string) =>
	robots.split(",").some((rule) => /^(noindex|none)$/i.test(rule.trim()));

export interface PageFacts {
	path: string;
	/** Where the canonical link leads, null when that isn't a page of this site. */
	canonicalPath: string | null;
	/** How many pages have this title. */
	sameTitle: number;
	/** Whether robots.txt keeps search engines from the page. */
	blocked: boolean;
}

export function seoProblems(tags: PageTags, page: PageFacts): SeoProblem[] {
	const { path, canonicalPath, sameTitle } = page;
	const problems: SeoProblem[] = [];
	const add = (tag: SeoTag, level: SeoProblem["level"], detail: string) =>
		problems.push({ tag, level, detail });

	if (!tags.title) add("title", "fail", "Missing");
	else if (sameTitle > 1) add("title", "warn", `On ${sameTitle} pages`);
	else if (tags.title.length > TITLE_LENGTH)
		add("title", "warn", `${tags.title.length} characters`);

	if (!tags.description) add("description", "fail", "Missing");
	else if (tags.description.length > DESCRIPTION_LENGTH)
		add("description", "warn", `${tags.description.length} characters`);

	if (!tags.image) add("image", "fail", "Missing");
	// Edge Delivery puts this one on a page that has no picture of its own.
	else if (tags.image.includes("/default-meta-image.")) add("image", "warn", "Default");

	if (!tags.canonical) add("canonical", "fail", "Missing");
	else if (canonicalPath !== path) add("canonical", "fail", `Points to ${tags.canonical}`);

	// A search engine that may not open the page never sees its noindex, and can still list the address.
	if (isNoindex(tags.robots) && page.blocked) add("robots", "fail", "robots.txt hides its noindex");
	else if (isNoindex(tags.robots)) add("robots", "warn", "noindex");
	return problems;
}
