import { describe, expect, it } from "vitest";
import { type AuditOptions, auditSite } from "../../src/lib/site-audit.js";

const ORIGIN = "https://www.example.com";

interface Reply {
	status?: number;
	to?: string;
	body?: string;
	type?: string;
}

/** A page with every tag right, and these links. */
const page = (path: string, links: string[] = [], head = "") => ({
	body: `<html><head><title>Page ${path}</title><meta name="description" content="About">
		<meta property="og:image" content="/media_1.jpg"><link rel="canonical" href="${ORIGIN}${path}">${head}</head>
		<body>${links.map((l) => `<a href="${l}">x</a>`).join("")}</body></html>`,
});
const sitemapOf = (...urls: string[]) => ({
	type: "application/xml",
	body: `<urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`,
});
const json = (data: unknown) => ({ type: "application/json", body: JSON.stringify({ data }) });

/** Audits a pretend site. A path with several replies gives them in turn, the last one for good. */
async function audit(
	site: Record<string, Reply | Reply[]>,
	options: AuditOptions = {},
	origin = ORIGIN,
) {
	const asked: string[] = [];
	const fetch = async (url: string | URL | Request, init?: RequestInit) => {
		const { pathname, host } = new URL(String(url));
		expect(host).toBe(new URL(origin).host);
		expect(init?.method ?? "GET").toBe("GET");
		asked.push(pathname);
		const known = site[pathname];
		const reply = Array.isArray(known) ? (known.length > 1 ? known.shift() : known[0]) : known;
		if (reply?.status === 0) throw new TypeError("fetch failed");
		return new Response(reply?.body ?? "", {
			status: reply?.status ?? (reply ? 200 : 404),
			headers: {
				"content-type": reply?.type ?? "text/html",
				...(reply?.to ? { location: reply.to } : {}),
			},
		});
	};
	const result = await auditSite(origin, {
		retryAfter: 0,
		...options,
		fetch: fetch as typeof globalThis.fetch,
	});
	const address = (path: string) => result.addresses.find((a) => a.path === path);
	return { ...result, asked, address };
}

describe("crawling a site", () => {
	it("follows links, counts who links where, and stays on the site", async () => {
		const site = await audit({
			"/": page("/", [
				"/a?x=1#top",
				`${ORIGIN}/gone`,
				"https://other.com/",
				"mailto:a@b.c",
				"/user/logout",
			]),
			"/a": page("/a", ["/gone", "/a"]),
		});
		expect(site.address("/gone")).toMatchObject({ status: 404, linkedFrom: ["/", "/a"], links: 2 });
		expect(site.address("/a")).toMatchObject({ status: 200, linkedFrom: ["/"], links: 1 });
		expect(site.addresses.map((a) => a.path).sort()).toEqual(["/", "/a", "/gone"]);
		expect(site.asked).not.toContain("/user/logout");
		expect(site.more).toBe(false);
	});

	it("counts another host of the site as its own", async () => {
		const site = await audit(
			{ "/": page("/", ["https://shop.example.com/a"]), "/a": page("/a") },
			{ hosts: ["shop.example.com"] },
		);
		expect(site.address("/a")?.links).toBe(1);
	});

	it("checks pages nothing links to, from the list and from the redirects sheet", async () => {
		const site = await audit(
			{
				"/": page("/"),
				"/hidden": page("/hidden"),
				"/redirects.json": json([{ Source: "/old", Destination: "/" }, { Source: "" }]),
				"/old": { status: 301, to: "/" },
			},
			{ pages: ["/hidden"] },
		);
		expect(site.address("/hidden")?.status).toBe(200);
		expect(site.address("/old")).toMatchObject({ status: 301, inRedirects: true, leadsTo: ["/"] });
		expect(site.address("/")?.inRedirects).toBe(false);
	});

	it("reads the links in the header, and leaves it out when the site has none", async () => {
		const site = await audit({ "/": page("/"), "/nav": page("/nav", ["/gone"]) });
		expect(site.address("/gone")?.linkedFrom).toEqual(["/nav"]);
		expect(site.address("/footer")).toBeUndefined();
		expect(site.pages.map((p) => p.path)).toEqual(["/"]);
	});

	it("takes a page once, however it is written", async () => {
		const site = await audit(
			{
				"/": page("/", ["/index", "/index.html", "/a b"]),
				"/index": page("/"),
				"/index.html": page("/"),
				"/a%20b": page("/a%20b"),
				"/sitemap.xml": sitemapOf(`${ORIGIN}/`, `${ORIGIN}/a%20b`),
			},
			{ pages: ["/a b"] },
		);
		expect(site.pages.map((p) => [p.path, p.problems.length])).toEqual([
			["/", 0],
			["/a%20b", 0],
		]);
		expect(site.sitemap.missing).toEqual([]);
	});

	it("leaves out sign-out links, but not a page about one", async () => {
		const site = await audit({
			"/": page("/", ["/sign-out", "/user/logout.html", "/blog/sign-off-checklist"]),
		});
		expect(site.addresses.map((a) => a.path)).toEqual(["/", "/blog/sign-off-checklist"]);
	});

	it("names twenty of the pages that link to an address, and counts them all", async () => {
		const paths = Array.from({ length: 25 }, (_, i) => `/p${i}`);
		const site = await audit({
			"/": page("/", paths),
			...Object.fromEntries(paths.map((p) => [p, page(p, ["/gone"])])),
		});
		expect(site.address("/gone")?.linkedFrom).toHaveLength(20);
		expect(site.address("/gone")?.links).toBe(25);
	});

	it("asks again when the site says it is asked too often", async () => {
		const site = await audit({
			"/": page("/", ["/a"]),
			"/a": [{ status: 429 }, { status: 429 }, page("/a")],
		});
		expect(site.address("/a")?.status).toBe(200);
	});

	it("stops at the limit and says so", async () => {
		const site = await audit(
			{ "/": page("/", ["/a", "/b", "/c"]), "/a": page("/a"), "/b": page("/b") },
			{ limit: 3 },
		);
		expect(site.more).toBe(true);
		expect(site.address("/c")).toBeUndefined();
	});

	it("tells an error from a hiccup by asking twice", async () => {
		const site = await audit({
			"/": page("/", ["/hiccup", "/broken", "/silent"]),
			"/hiccup": [{ status: 503 }, page("/hiccup")],
			"/broken": { status: 500 },
			"/silent": { status: 0 },
		});
		expect(site.address("/hiccup")?.status).toBe(200);
		expect(site.address("/broken")?.status).toBe(500);
		expect(site.address("/silent")?.status).toBeNull();
		expect(site.asked.filter((p) => p === "/broken")).toHaveLength(2);
	});

	it("reports how far it is", async () => {
		const steps: Array<[number, number]> = [];
		await audit(
			{ "/": page("/", ["/a"]), "/a": page("/a") },
			{ onProgress: (done, found) => steps.push([done, found]) },
		);
		expect(steps).toEqual([
			[1, 2],
			[2, 2],
		]);
	});

	it("goes on after a redirect to an address that isn't one, and an error page for robots.txt", async () => {
		const site = await audit({
			"/": page("/", ["/a"]),
			"/a": { status: 301, to: "http://[" },
			"/robots.txt": { status: 404, body: "User-agent: *\nDisallow: /\nSitemap: /x" },
		});
		expect(site.address("/a")).toMatchObject({ status: 301, leadsTo: ["http://["] });
		expect(site.sitemap).toMatchObject({ inRobots: false, missing: ["/"] });
	});

	it("says why a site can't be crawled", async () => {
		await expect(audit({ "/": { status: 401 } })).rejects.toThrow("sign in");
		await expect(audit({ "/": { status: 403 } })).rejects.toThrow("sign in");
		await expect(audit({ "/": { status: 0 } })).rejects.toThrow("doesn't answer");
	});
});

describe("redirects", () => {
	it("follows them to the end and names what is wrong", async () => {
		const site = await audit({
			"/": page("/", ["/fine", "/two", "/dead", "/round", "/self", "/out"]),
			"/fine": { status: 302, to: "/a" },
			"/two": { status: 301, to: "/fine" },
			"/dead": { status: 301, to: "/gone" },
			"/round": { status: 301, to: "/round2" },
			"/round2": { status: 301, to: "/round" },
			"/self": { status: 301, to: "/self" },
			"/out": { status: 301, to: "https://other.com/x" },
			"/a": page("/a"),
		});
		const redirect = (path: string) => {
			const { status, leadsTo, problem } = site.address(path) ?? {};
			return [status, leadsTo, problem];
		};
		expect(redirect("/fine")).toEqual([302, ["/a"], undefined]);
		expect(redirect("/two")).toEqual([301, ["/fine", "/a"], "chain"]);
		expect(redirect("/dead")).toEqual([301, ["/gone"], "broken"]);
		expect(redirect("/round")).toEqual([301, ["/round2", "/round"], "loop"]);
		expect(redirect("/self")).toEqual([301, ["/self"], "loop"]);
		expect(redirect("/out")).toEqual([301, ["https://other.com/x"], undefined]);
		expect(site.address("/gone")).toMatchObject({ status: 404, links: 0 });
	});
});

describe("redirects that aren't what they seem", () => {
	it("finds a loop further on, and stops following a long chain", async () => {
		const steps = Object.fromEntries(
			Array.from({ length: 9 }, (_, i) => [`/s${i}`, { status: 301, to: `/s${i + 1}` }]),
		);
		const site = await audit({
			"/": page("/", ["/a", "/s0"]),
			"/a": { status: 301, to: "/b" },
			"/b": { status: 301, to: "/c" },
			"/c": { status: 301, to: "/b" },
			...steps,
		});
		expect(site.address("/a")).toMatchObject({ leadsTo: ["/b", "/c", "/b"], problem: "loop" });
		expect(site.address("/s0")).toMatchObject({ problem: "chain" });
		expect(site.address("/s0")?.leadsTo).toHaveLength(5);
	});

	it("takes the same path on the site's other host as leaving, not as a loop", async () => {
		const site = await audit(
			{
				"/": page("/", ["/a", "/b"]),
				"/a": { status: 301, to: "https://example.com/a" },
				"/b": { status: 302, to: "/b?lang=en" },
			},
			{ hosts: ["example.com"] },
		);
		expect(site.address("/a")).toMatchObject({ leadsTo: ["https://example.com/a"] });
		expect(site.address("/a")?.problem).toBeUndefined();
		expect(site.address("/b")).toMatchObject({ leadsTo: ["/b?lang=en"] });
		expect(site.address("/b")?.problem).toBeUndefined();
	});
});

describe("tags of the pages", () => {
	it("counts pages with the same title, and leaves out parts of pages", async () => {
		const same = "<html><title>Shop</title></html>";
		const site = await audit({
			"/": page("/", ["/a", "/b", "/fragments/promo", "/en/mini-cart", "/file.pdf"]),
			"/a": { body: same },
			"/b": { body: same },
			"/fragments/promo": page("/fragments/promo"),
			"/en/mini-cart": page("/en/mini-cart"),
			"/metadata.json": json([{ URL: "/en/**", "mini-cart": "/en/mini-cart" }]),
			"/file.pdf": { type: "application/pdf", body: "%PDF" },
		});
		expect(site.pages.map((p) => p.path)).toEqual(["/", "/a", "/b"]);
		expect(site.pages[1].problems[0]).toEqual({
			tag: "title",
			level: "warn",
			detail: "On 2 pages",
		});
		expect(site.address("/file.pdf")?.status).toBe(200);
	});

	it("takes a canonical on another domain as a mistake, but not on a preview", async () => {
		const wrong = await audit({
			"/": page("/", ["/a"]),
			"/a": { body: page("/a").body.replace(ORIGIN, "https://old.com") },
		});
		expect(wrong.pages[1].problems.map((p) => p.tag)).toEqual(["canonical"]);
		const preview = await audit({ "/": page("/") }, {}, "https://main--site--acme.aem.page");
		expect(preview.pages[0].problems).toEqual([]);
	});
});

describe("what a launch gets wrong", () => {
	it("marks the old addresses, and shows which lead nowhere", async () => {
		const site = await audit(
			{ "/": page("/"), "/a.html": { status: 301, to: "/" } },
			{ old: ["/a.html", "/b.html", "/?p=1", "/?p=2", "//[", "//other.com/x"] },
		);
		expect(site.address("/a.html")).toMatchObject({ old: true, status: 301, leadsTo: ["/"] });
		expect(site.address("/b.html")).toMatchObject({ old: true, status: 404 });
		expect(site.address("/")?.old).toBe(false);
		expect(site.addresses.map((a) => a.path).sort()).toEqual(
			["/", "/?p=1", "/?p=2", "/a.html", "/b.html"].sort(),
		);
		expect(site.pages.map((p) => p.path)).toEqual(["/"]);
	});

	it("names the redirects that can never match, and doesn't ask for them", async () => {
		const site = await audit({
			"/": page("/"),
			"/redirects.json": json([
				{ Source: "/a?id=1", Destination: "/" },
				{ Source: "/old/**", Destination: "/" },
				{ Source: "https://www.example.com/x", Destination: "/" },
				{ Source: "//[", Destination: "/" },
				null,
				{ Source: "/fine", Destination: "/" },
			]),
			"/fine": { status: 301, to: "/" },
		});
		expect(site.deadRedirects).toEqual([
			{ source: "/a?id=1", problem: "query" },
			{ source: "/old/**", problem: "wildcard" },
			{ source: "https://www.example.com/x", problem: "address" },
			{ source: "//[", problem: "address" },
		]);
		expect(site.addresses.map((a) => a.path)).toEqual(["/", "/fine"]);
	});

	it("wants the production domain in canonicals and the sitemap once it is known", async () => {
		const live = "https://main--site--acme.aem.live";
		const pages = {
			"/": { body: page("/").body.replace(`href="${ORIGIN}/"`, `href="${live}/"`) },
			"/sitemap.xml": sitemapOf(`${live}/`),
		};
		const known = await audit(pages, { hosts: ["www.example.com"] }, live);
		expect(known.pages[0].problems.map((p) => p.detail)).toEqual([`Points to ${live}/`]);
		expect(known.sitemap.otherHosts).toEqual([
			{ host: "main--site--acme.aem.live", file: "/sitemap.xml" },
		]);
		expect(known.sitemap.missing).toEqual([]);
		const unknown = await audit(pages, {}, live);
		expect(unknown.pages[0].problems).toEqual([]);
		expect(unknown.sitemap.otherHosts).toEqual([]);
	});

	it("finds what robots.txt keeps search engines from", async () => {
		const noindex = '<meta name="robots" content="noindex">';
		const site = await audit({
			"/internal/a": page("/internal/a", [], noindex),
			"/b": page("/b", [], noindex),
			"/internal/c": page("/internal/c"),
			// Kept out on purpose, so the sitemap doesn't lack it.
			"/": page("/", ["/internal/a", "/internal/d", "/b"]),
			"/internal/d": page("/internal/d"),
			"/sitemap.xml": sitemapOf(`${ORIGIN}/`, `${ORIGIN}/internal/c`),
			"/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /internal/" },
		});
		const robots = (path: string) =>
			site.pages.find((p) => p.path === path)?.problems.find((p) => p.tag === "robots")?.level;
		expect(robots("/internal/a")).toBe("fail");
		expect(robots("/b")).toBe("warn");
		expect(site.sitemap.blocked).toEqual(["/internal/c"]);
		expect(site.sitemap.missing).toEqual([]);
	});

	it("notices languages without hreflang, dates that are missing and a file that is too long", async () => {
		const languages = {
			"/": page("/", ["/en/a", "/pt-br"]),
			"/en/a": page("/en/a"),
			"/pt-br": page("/pt-br"),
		};
		const entry = (more: string) => ({
			type: "application/xml",
			body: `<urlset xmlns:xhtml="x"><url><loc>${ORIGIN}/en/a</loc>${more}</url></urlset>`,
		});
		const without = await audit({ ...languages, "/sitemap.xml": entry("") });
		expect(without.sitemap).toMatchObject({ withoutHreflang: ["/en", "/pt-br"], undated: 1 });
		const link =
			'<lastmod>2026-12-01</lastmod><xhtml:link rel="alternate" hreflang="en" href="x"/>';
		const right = await audit({ ...languages, "/sitemap.xml": entry(link) });
		expect(right.sitemap).toMatchObject({ withoutHreflang: [], undated: 0, tooLong: [] });
		const oneLanguage = await audit({
			"/": page("/", ["/ai/a", "/js/a", "/en/a"]),
			"/ai/a": page("/ai/a"),
			"/js/a": page("/js/a"),
			"/en/a": page("/en/a"),
			"/sitemap.xml": entry(""),
		});
		expect(oneLanguage.sitemap.withoutHreflang).toEqual([]);

		const many = Array.from({ length: 50_001 }, (_, i) => `${ORIGIN}/p${i}`);
		const long = await audit({ "/": page("/"), "/sitemap.xml": sitemapOf(...many) }, { limit: 2 });
		expect(long.sitemap.tooLong).toEqual(["/sitemap.xml"]);
	});
});

describe("the sitemap", () => {
	it("is compared with the pages found", async () => {
		const site = await audit({
			"/": page("/", ["/a", "/not-in-it", "/hidden", "/copy"]),
			"/a": page("/a"),
			"/not-in-it": page("/not-in-it"),
			"/hidden": page("/hidden", [], '<meta name="robots" content="noindex">'),
			"/listed-hidden": page("/listed-hidden", [], '<meta name="robots" content="noindex">'),
			// Its canonical names the page it is a copy of.
			"/copy": page("/a"),
			"/nav": page("/nav"),
			"/moved": { status: 301, to: "/a" },
			"/sitemap.xml": sitemapOf(
				...["/", "/a", "/gone", "/moved", "/listed-hidden", "/nav"].map((p) => `${ORIGIN}${p}`),
			),
			"/robots.txt": {
				type: "text/plain",
				body: "User-agent: *\nSitemap: https://www.example.com/sitemap.xml",
			},
		});
		expect(site.sitemap).toEqual({
			files: [{ path: "/sitemap.xml", status: 200, addresses: 6 }],
			tooLong: [],
			undated: 6,
			withoutHreflang: [],
			addresses: 6,
			missing: ["/not-in-it"],
			broken: [
				{ path: "/gone", status: 404 },
				{ path: "/moved", status: 301 },
			],
			noindex: ["/listed-hidden"],
			parts: ["/nav"],
			blocked: [],
			otherHosts: [],
			inRobots: true,
		});
	});

	it("follows an index to its sitemaps, and names the domains that aren't the site's", async () => {
		const site = await audit({
			"/": page("/"),
			"/sitemap-index.xml": {
				type: "application/xml",
				body: "<sitemapindex><sitemap><loc>https://old.com/sitemap-en.xml</loc></sitemap><sitemap><loc>https://www.example.com/none.xml</loc></sitemap></sitemapindex>",
			},
			"/sitemap-en.xml": sitemapOf(`${ORIGIN}/`),
		});
		expect(site.sitemap.files).toEqual([
			{ path: "/sitemap-index.xml", status: 200, addresses: 0 },
			{ path: "/sitemap-en.xml", status: 200, addresses: 1 },
			{ path: "/none.xml", status: 404, addresses: 0 },
		]);
		expect(site.sitemap.otherHosts).toEqual([{ host: "old.com", file: "/sitemap-index.xml" }]);
		expect(site.sitemap.inRobots).toBe(false);
	});

	it("doesn't judge robots.txt on a preview, and takes its live host as the same site", async () => {
		const origin = "https://main--site--acme.aem.page";
		const site = await audit(
			{ "/": page("/"), "/sitemap.xml": sitemapOf("https://main--site--acme.aem.live/") },
			{},
			origin,
		);
		expect(site.sitemap).toMatchObject({ inRobots: null, otherHosts: [], addresses: 1 });
	});
});
