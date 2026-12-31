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

/** The attributes of every `<name …>` tag. A value may hold a ">". */
function tagsNamed(html: string, name: string): Array<Record<string, string>> {
	const tags = html.matchAll(new RegExp(`<${name}\\s((?:[^>"']|"[^"]*"|'[^']*')*)>`, "gi"));
	return [...tags].map((tag) => {
		const attributes: Record<string, string> = {};
		for (const [, key, double, single, bare] of tag[1].matchAll(
			/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
		))
			attributes[key.toLowerCase()] ??= decode(double ?? single ?? bare);
		return attributes;
	});
}

/** Metadata that gives a path under its own name says where a part of the page is, as nav and footer do. */
export const namesPart = (key: string, value: unknown) =>
	typeof value === "string" && value.startsWith("/") && value.endsWith(`/${key}`);

export function readTags(page: string): PageTags {
	const html = page.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, "");
	const meta = new Map<string, string>();
	for (const tag of tagsNamed(html, "meta")) {
		const key = (tag.name ?? tag.property)?.toLowerCase();
		if (key && tag.content && !meta.has(key)) meta.set(key, tag.content);
	}
	const canonical = tagsNamed(html, "link").find((l) => l.rel?.toLowerCase() === "canonical");
	return {
		title: decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ""),
		description: meta.get("description") ?? "",
		image: meta.get("og:image") ?? "",
		canonical: canonical?.href ?? "",
		robots: meta.get("robots") ?? "",
		parts: [...meta].filter(([key, value]) => namesPart(key, value)).map(([key]) => key),
		links: tagsNamed(html, "a").flatMap((a) => (a.href ? [a.href] : [])),
	};
}

/** Whole words only: max-image-preview:none is about pictures. */
export const isNoindex = (robots: string) =>
	robots.split(",").some((rule) => /^(noindex|none)$/i.test(rule.trim()));

/** `canonicalPath` is where the canonical link leads, null when it isn't an address. `sameTitle` counts the pages with this title. */
export function seoProblems(
	path: string,
	tags: PageTags,
	canonicalPath: string | null,
	sameTitle: number,
): SeoProblem[] {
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

	if (isNoindex(tags.robots)) add("robots", "warn", "noindex");
	return problems;
}
