import { afterEach, describe, expect, it, vi } from "vitest";
import { clearPages, pagePath } from "../../src/lib/cache.js";

const site = { org: "acme", site: "web" };
const ORIGIN = "main--web--acme.aem.live";
const page = (text: string, host: string) =>
	`<html><head><link rel="canonical" href="https://${host}/a"></head><body><main><p>${text}</p></main></body></html>`;

/** The Admin API with one status, and each host's page: one text a look, the last one again after that. */
function web(status: number, hosts: Record<string, string[]> = {}) {
	const calls: string[] = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		const { host, pathname } = new URL(url);
		calls.push(`${init.method ?? "GET"} ${host}${pathname}`);
		if (host === "admin.hlx.page") return Response.json({}, { status });
		const texts = hosts[host];
		if (!texts) return new Response("", { status: 401 });
		return new Response(page(texts.length > 1 ? (texts.shift() as string) : texts[0], host));
	});
	return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("the page to clear", () => {
	it("is a path, also when typed as a whole address", () => {
		expect(pagePath("/products/espresso")).toBe("/products/espresso");
		expect(pagePath(" https://www.acme.com/products/espresso ")).toBe("/products/espresso");
		expect(pagePath("https://www.acme.com")).toBe("/");
		expect(pagePath("https://www.acme.com/a?utm_source=mail&x=1#top")).toBe("/a");
		expect(pagePath("https://www.acme.com?utm_source=mail")).toBe("/");
		expect(pagePath("/en/index")).toBe("/en/");
	});

	it.each([
		"/*",
		"/products/*",
		"/a?b=1",
		"/a#b",
		"/../config",
		"/a/./b",
		"/%2e%2e/a",
		"a",
		"//a",
		"/a b",
		"https://",
		"https://www.acme.com/products/*",
		"https://www.acme.com//a",
		"https://www.acme.com/%2e%2e%2fa",
	])("is never %s", (typed) => expect(pagePath(typed)).toBeNull());
});

describe("clearPages", () => {
	it("clears each page once, on the branch asked for", async () => {
		const calls = web(200);
		const pages = await clearPages({ ...site, ref: "stage" }, ["/a", "/b"]);
		expect(calls).toEqual([
			"POST admin.hlx.page/cache/acme/web/stage/a",
			"POST admin.hlx.page/cache/acme/web/stage/b",
		]);
		expect(pages).toEqual([
			{ path: "/a", ok: true, status: 200 },
			{ path: "/b", ok: true, status: 200 },
		]);
	});

	it("says the domain has the same page, though the rest of the page names another host", async () => {
		web(200, { "www.acme.com": ["new"], [ORIGIN]: ["new"] });
		expect(await clearPages(site, ["/a"], "www.acme.com", 0)).toMatchObject([{ served: "same" }]);
	});

	it("looks again while the CDN still has the old copy", async () => {
		web(200, { "www.acme.com": ["old", "old", "new"], [ORIGIN]: ["new"] });
		expect(await clearPages(site, ["/a"], "www.acme.com", 0)).toMatchObject([{ served: "same" }]);
	});

	it("says so when the domain keeps the old copy, after four looks", async () => {
		const calls = web(200, { "www.acme.com": ["old"], [ORIGIN]: ["new"] });
		expect(await clearPages(site, ["/a"], "www.acme.com", 0)).toMatchObject([
			{ ok: true, served: "different" },
		]);
		expect(calls.filter((c) => c === "GET www.acme.com/a")).toHaveLength(4);
	});

	it("doesn't guess when one of the two can't be read", async () => {
		web(200, { "www.acme.com": ["new"] });
		expect(await clearPages(site, ["/a"], "www.acme.com", 0)).toMatchObject([
			{ served: "unknown" },
		]);
	});

	it("says why AEM refused, and doesn't look at the domain", async () => {
		const calls = web(403);
		const [refused] = await clearPages(site, ["/a"], "www.acme.com", 0);
		expect(refused).toMatchObject({ ok: false, status: 403 });
		expect(refused.message).toContain("clearing the cache");
		expect(calls).toHaveLength(1);
	});
});
