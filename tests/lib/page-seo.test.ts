import { describe, expect, it } from "vitest";
import { isNoindex, readTags, seoProblems } from "../../src/lib/page-seo.js";

const good = {
	title: "Coffee",
	description: "Beans and machines.",
	image: "https://site/media_1.jpg",
	canonical: "https://site/coffee",
	robots: "",
	parts: [],
	links: [],
};
const problems = (
	change: Partial<typeof good>,
	canonicalPath: string | null = "/coffee",
	sameTitle = 1,
	blocked = false,
) => seoProblems({ ...good, ...change }, { path: "/coffee", canonicalPath, sameTitle, blocked });

describe("reading a page's tags", () => {
	it("takes attributes in any order and either quotes, and decodes them", () => {
		const tags = readTags(`<html><head>
			<title>Salt &amp; pepper</title>
			<meta content="One > two &quot;three&quot; &#x26; &#38;" name="description">
			<meta property='og:image' content='/default-meta-image.png?width=1200'>
			<link href="https://site/x" rel="canonical">
			<meta name=robots content=noindex>
		</head><body><a class="button" href="/a?b=1&amp;c=2">A</a> <a href='/b'>B</a> <a name="c">C</a></body></html>`);
		expect(tags).toEqual({
			title: "Salt & pepper",
			description: 'One > two "three" & &',
			image: "/default-meta-image.png?width=1200",
			canonical: "https://site/x",
			robots: "noindex",
			parts: [],
			links: ["/a?b=1&c=2", "/b"],
		});
	});

	it("doesn't read what is commented out or inside a script", () => {
		const tags = readTags(
			`<!-- <title>Old</title> <a href="/old">x</a> --><script>const t = '<a href="/js">x</a>';</script><title>New</title>`,
		);
		expect(tags).toMatchObject({ title: "New", links: [] });
	});

	it("takes the first of two tags with the same name", () => {
		const twice = '<meta name="description" content="One"><meta name="description" content="Two">';
		expect(readTags(twice).description).toBe("One");
	});

	it("isn't fooled by a comment or a script put together from pieces", () => {
		const html = `<!--<!-- --><title>A</title><scr<script></script>ipt><a href="/x">x</a>`;
		expect(readTags(html)).toMatchObject({ title: "A", links: ["/x"] });
	});

	it("reads broken HTML quickly", () => {
		for (const piece of ["<a ", '<a "', "<title ", "<!--", "<script>", "<meta a"])
			readTags(piece.repeat(50_000));
		readTags(`<meta ${"a".repeat(300_000)}>`);
	}, 2000);

	it("keeps an entity that was escaped twice as text", () => {
		expect(readTags("<title>&amp;lt;b&amp;gt; &#99999999;</title>").title).toBe(
			"&lt;b&gt; &#99999999;",
		);
	});

	it("names the parts of pages the metadata points to", () => {
		const tags = readTags(
			`<meta name="mini-cart" content="/en/mini-cart"><meta name="theme" content="/dark"><meta name="nav" content="nav">`,
		);
		expect(tags.parts).toEqual(["mini-cart"]);
	});
});

describe("SEO problems", () => {
	it("finds none on a page with every tag", () => {
		expect(problems({})).toEqual([]);
	});

	it("fails what is missing", () => {
		const missing = problems({ title: "", description: "", image: "", canonical: "" });
		expect(missing.map((p) => [p.tag, p.level])).toEqual([
			["title", "fail"],
			["description", "fail"],
			["image", "fail"],
			["canonical", "fail"],
		]);
	});

	it("warns about long texts only past the limit", () => {
		expect(problems({ title: "x".repeat(60), description: "x".repeat(160) })).toEqual([]);
		expect(problems({ title: "x".repeat(61), description: "x".repeat(161) })).toEqual([
			{ tag: "title", level: "warn", detail: "61 characters" },
			{ tag: "description", level: "warn", detail: "161 characters" },
		]);
	});

	it("warns about a shared title, the default picture and noindex", () => {
		expect(
			problems(
				{ image: "https://site/default-meta-image.png?width=1200", robots: "noindex, nofollow" },
				"/coffee",
				4,
			),
		).toEqual([
			{ tag: "title", level: "warn", detail: "On 4 pages" },
			{ tag: "image", level: "warn", detail: "Default" },
			{ tag: "robots", level: "warn", detail: "noindex" },
		]);
	});

	it("fails a noindex that robots.txt keeps search engines from seeing", () => {
		expect(problems({ robots: "noindex" }, "/coffee", 1, true)).toEqual([
			{ tag: "robots", level: "fail", detail: "robots.txt hides its noindex" },
		]);
		expect(problems({}, "/coffee", 1, true)).toEqual([]);
	});

	it("fails a canonical that leads to another page", () => {
		expect(problems({ canonical: "https://site/tea" }, "/tea")).toEqual([
			{ tag: "canonical", level: "fail", detail: "Points to https://site/tea" },
		]);
	});

	it("reads none as noindex, but not a word that only contains it", () => {
		expect(isNoindex("none")).toBe(true);
		expect(isNoindex("NOINDEX")).toBe(true);
		expect(isNoindex("index, follow")).toBe(false);
		expect(isNoindex("index, max-image-preview:none")).toBe(false);
	});
});
