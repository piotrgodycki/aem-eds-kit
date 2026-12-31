import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { changeSitemap, destinations, lostNames } from "../../src/lib/sitemap.js";

const nothing = { exclude: [], include: [] };
const QUERY = `version: 1
# Our pages
indices:
  pages:
    include:
      - /**
    exclude:
      - /drafts/**
    target: /query-index
    properties:
      title: # used by the cards block
        select: head > title
        value: textContent(el)
`;
const SITEMAP = `sitemaps:
  main:
    source: /query-index.json
    destination: /sitemap.xml
    lastmod: YYYY-MM-DD
`;
const LANGUAGES = `sitemaps:
  all:
    languages:
      en:
        source: /en/query-index.json
        destination: /sitemap-en.xml
        hreflang: en
      fr:
        source: /fr/query-index.json
        destination: /sitemap-fr.xml
        hreflang: fr
      de:
        source: https://old.example.com/sitemap-de.xml
        destination: /sitemap-de.xml
`;

describe("the sitemap's settings", () => {
	it("are written from nothing, with the robots property that leaves noindex pages out", () => {
		const { query, sitemap } = changeSitemap(
			{ query: null, sitemap: null },
			{
				exclude: ["/mini-cart"],
				include: ["/products"],
				domain: "www.example.com",
				index: true,
			},
		);
		expect(parse(query)).toEqual({
			version: 1,
			indices: {
				default: {
					include: ["/**"],
					exclude: ["/nav", "/footer", "/fragments/**", "/mini-cart"],
					target: "/query-index.json",
					properties: {
						lastModified: {
							select: "none",
							value: 'parseTimestamp(headers["last-modified"], "ddd, DD MMM YYYY hh:mm:ss GMT")',
						},
						robots: { select: 'head > meta[name="robots"]', value: 'attribute(el, "content")' },
					},
				},
			},
		});
		expect(parse(sitemap)).toEqual({
			version: 1,
			sitemaps: {
				default: {
					source: "/query-index.json",
					destination: "/sitemap.xml",
					lastmod: "YYYY-MM-DD",
					origin: "https://www.example.com",
				},
			},
			index: ["/sitemap.xml"],
		});
	});

	it("keep what is there, comments included, and add only what is missing", () => {
		const { query, sitemap } = changeSitemap(
			{ query: QUERY, sitemap: SITEMAP },
			{ exclude: ["/nav", "/drafts/a"], include: ["/products"] },
		);
		expect(query).toContain("# Our pages");
		expect(query).toContain("# used by the cards block");
		const { pages } = parse(query).indices;
		expect(pages.exclude).toEqual(["/drafts/**", "/nav", "/footer", "/fragments/**"]);
		expect(pages.include).toEqual(["/**"]);
		expect(Object.keys(pages.properties)).toEqual(["title", "lastModified", "robots"]);
		expect(Object.keys(parse(query).indices)).toEqual(["pages"]);
		expect(sitemap).toBe(SITEMAP);
	});

	it("change nothing the second time", () => {
		const changes = { exclude: ["/nav"], include: ["/x"], domain: "a.com", index: true };
		const once = changeSitemap({ query: QUERY, sitemap: SITEMAP }, changes);
		expect(changeSitemap(once, changes)).toEqual(once);
	});

	it("make the sitemap from the index that holds every page", () => {
		const query = "indices:\n  all:\n    target: /all.json\n";
		const next = changeSitemap({ query, sitemap: null }, { exclude: ["/nav"], include: ["/x"] });
		expect(parse(next.sitemap).sitemaps.default.source).toBe("/all.json");
		expect(parse(next.query).indices.all.exclude).toEqual(["/nav", "/footer", "/fragments/**"]);
		// Without an include it holds every page, and adding one would narrow it.
		expect(parse(next.query).indices.all).not.toHaveProperty("include");
	});

	it("add an index of every page when the site only indexes a part", () => {
		const query = "indices:\n  blog:\n    include: /blog/**\n    target: /blog/index.json\n";
		const next = changeSitemap({ query, sitemap: null }, nothing);
		expect(parse(next.sitemap).sitemaps.default.source).toBe("/query-index.json");
		expect(parse(next.query).indices).toMatchObject({
			blog: { include: "/blog/**" },
			default: { include: ["/**"], target: "/query-index.json" },
		});
	});

	it("leave out a path under any pattern that could bring it in", () => {
		const excluded = (include: string, path: string) =>
			parse(
				changeSitemap(
					{
						query: `indices:\n  a:\n    include: ["${include}"]\n    target: /query-index.json\n`,
						sitemap: null,
					},
					{ exclude: [path], include: [] },
				).query,
			).indices.a.exclude;
		expect(excluded("/blog/*", "/blog/x")).toEqual(["/blog/x"]);
		expect(excluded("/internal/a", "/internal/**")).toEqual(["/internal/**"]);
		expect(excluded("/en/a", "/fr/x")).toBeUndefined();
		expect(excluded("/en/**", "/fr/x")).toEqual(["/en/nav", "/en/footer", "/en/fragments/**"]);
	});

	it("leave out a whole folder even when a part of it already is", () => {
		const query =
			"indices:\n  a:\n    exclude: [/fragments/*, /nav*]\n    target: /query-index.json\n";
		const next = parse(changeSitemap({ query, sitemap: null }, nothing).query).indices.a.exclude;
		expect(next).toEqual(["/fragments/*", "/nav*", "/footer", "/fragments/**"]);
	});

	it("keep an empty value that isn't theirs, and refuse to change shared ones", () => {
		const own = "note: ~ # ours\n";
		expect(changeSitemap({ query: own, sitemap: null }, nothing).query).toContain("note: ~ # ours");
		const shared = "indices:\n  a: &a\n    target: /a.json\n  b:\n    <<: *a\n";
		expect(() => changeSitemap({ query: shared, sitemap: null }, nothing)).toThrow("*a");
	});

	it("name the pages that still can't be in it", () => {
		const include = ["/drafts/a", "/drafts-of-beer", "/b"];
		const next = changeSitemap({ query: QUERY, sitemap: SITEMAP }, { exclude: [], include });
		expect(next.leftOut).toEqual(["/drafts/a"]);
		const languages = changeSitemap(
			{ query: null, sitemap: LANGUAGES },
			{ exclude: [], include: ["/en/a", "/b"] },
		);
		expect(languages.leftOut).toEqual(["/b"]);
	});

	it("can be added where a key was left empty", () => {
		const query = "indices:\n  a:\n    target: /query-index.json\n    properties:\n";
		const next = changeSitemap({ query, sitemap: "sitemaps:\n" }, nothing);
		expect(parse(next.query).indices.a.properties).toHaveProperty("robots");
		expect(
			parse(changeSitemap({ query: "indices:\n  a:\n    target:\n", sitemap: null }, nothing).query)
				.indices,
		).toHaveProperty("default");
		expect(changeSitemap({ query: "indices:\n", sitemap: null }, nothing).query).toContain(
			"default:",
		);
	});

	it("give each language its own index, and a page to the index of its folder", () => {
		const query = "indices:\n  en:\n    include: [/en/a]\n    target: /en/query-index.json\n";
		const next = parse(
			changeSitemap({ query, sitemap: LANGUAGES }, { exclude: [], include: ["/en/b", "/fr/c"] })
				.query,
		);
		expect(next.indices.en.include).toEqual(["/en/a", "/en/b"]);
		expect(next.indices.fr).toMatchObject({ include: ["/fr/**"], target: "/fr/query-index.json" });
		expect(Object.keys(next.indices)).toEqual(["en", "fr"]);
	});

	it("give every sitemap the dates it lacks, and keep the format it has", () => {
		const own = SITEMAP.replace("YYYY-MM-DD", "YYYY-MM-DDTHH:mm:ssZ");
		expect(changeSitemap({ query: QUERY, sitemap: own }, nothing).sitemap).toBe(own);
		const next = parse(changeSitemap({ query: null, sitemap: LANGUAGES }, nothing).sitemap);
		expect(next.sitemaps.all.lastmod).toBe("YYYY-MM-DD");
	});

	it("say which file can't be read", () => {
		expect(() => changeSitemap({ query: "a: [", sitemap: null }, nothing)).toThrow(
			"helix-query.yaml",
		);
	});

	it("name every sitemap they make once", () => {
		expect(destinations(LANGUAGES)).toEqual([
			"/sitemap-en.xml",
			"/sitemap-fr.xml",
			"/sitemap-de.xml",
		]);
	});

	it("name what the site has and the new ones lack", () => {
		const site = { query: QUERY, sitemap: LANGUAGES };
		expect(lostNames(site, { query: QUERY, sitemap: SITEMAP })).toEqual([
			"sitemap all",
			"sitemap all in en",
			"sitemap all in fr",
			"sitemap all in de",
		]);
		const oneLanguage = LANGUAGES.replace(/ {6}fr:[\s\S]*(?= {6}de:)/, "");
		expect(lostNames(site, { query: QUERY, sitemap: oneLanguage })).toEqual(["sitemap all in fr"]);
		expect(lostNames(site, { query: "indices: {}", sitemap: LANGUAGES })).toEqual([
			"index pages",
			"index pages without /drafts/**",
			"title in index pages",
		]);
		expect(lostNames({ query: null, sitemap: null }, { query: QUERY, sitemap: SITEMAP })).toEqual(
			[],
		);
	});
});
