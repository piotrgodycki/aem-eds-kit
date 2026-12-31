import { afterEach, describe, expect, it, vi } from "vitest";
import { clearCache, pagePath } from "../../src/lib/cache.js";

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
		"/a\\b",
		"https://",
		"https://www.acme.com/products/*",
		"https://www.acme.com//a",
		"https://www.acme.com/%2e%2e%2fa",
	])("is never %s", (typed) => expect(pagePath(typed)).toBeNull());
});

/** Pages cleared the hard way. */
const clearPages = (
	config: Parameters<typeof clearCache>[0],
	paths: string[],
	domain?: string,
	waitMs?: number,
) => clearCache(config, { how: "hard", paths, domain }, waitMs);

describe("clearing pages the hard way", () => {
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

describe("what the test review added", () => {
	it("only drops a last part that is index", () => {
		expect(pagePath("/en/indexes/a")).toBe("/en/indexes/a");
		expect(pagePath("HTTPS://www.acme.com/a")).toBe("/a");
	});

	it("compares with the live origin of the branch asked for", async () => {
		const calls = web(200, { "www.acme.com": ["new"], "stage--web--acme.aem.live": ["new"] });
		await clearPages({ ...site, ref: "stage" }, ["/a"], "www.acme.com", 0);
		expect(calls).toContain("GET stage--web--acme.aem.live/a");
	});

	it("doesn't compare two error pages", async () => {
		vi.stubGlobal("fetch", async (url: string) =>
			url.includes("admin.hlx.page")
				? Response.json({})
				: new Response("<main>Not found</main>", { status: 404 }),
		);
		expect(await clearPages(site, ["/a"], "www.acme.com", 0)).toMatchObject([
			{ served: "unknown" },
		]);
	});

	it("waits two seconds between looks", async () => {
		vi.useFakeTimers();
		try {
			const calls = web(200, { "www.acme.com": ["old"], [ORIGIN]: ["new"] });
			const done = clearPages(site, ["/a"], "www.acme.com");
			await vi.advanceTimersByTimeAsync(1_999);
			expect(calls.filter((c) => c === "GET www.acme.com/a")).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(4_001);
			expect(await done).toMatchObject([{ served: "different" }]);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("Adobe's CDN", () => {
	/** The CDN's answer to a PURGE, and the same page everywhere for a GET. */
	function cdn(status: number | "down") {
		const purges: Array<{ url: string; init: RequestInit }> = [];
		vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
			if (init.method !== "PURGE") return new Response("<main>new</main>");
			purges.push({ url, init });
			if (status === "down") throw new TypeError("fetch failed");
			return new Response(null, { status });
		});
		return purges;
	}
	const domain = "www.acme.com";

	it("is asked page by page, softly, with the key", async () => {
		const purges = cdn(200);
		const pages = await clearCache(
			site,
			{ how: "soft", paths: ["/a", "/b"], domain, key: "k1" },
			0,
		);
		expect(purges.map((p) => p.url)).toEqual(["https://www.acme.com/a", "https://www.acme.com/b"]);
		expect(purges[0].init.headers).toEqual({ "X-AEM-Purge-Key": "k1", "X-AEM-Purge": "soft" });
		expect(pages).toMatchObject([
			{ path: "/a", ok: true, served: "same" },
			{ path: "/b", ok: true, served: "same" },
		]);
	});

	it("clears the whole site with one call, to the domain's root", async () => {
		const purges = cdn(200);
		const pages = await clearCache(site, { how: "all", domain, key: "k1" }, 0);
		expect(purges).toHaveLength(1);
		expect(purges[0].url).toBe("https://www.acme.com/");
		expect(purges[0].init.headers).toEqual({ "X-AEM-Purge-Key": "k1", "X-AEM-Purge": "all" });
		expect(pages).toMatchObject([{ path: "/", ok: true }]);
	});

	it("never takes the key along a redirect", async () => {
		const purges = cdn(301);
		const [page] = await clearCache(site, { how: "soft", paths: ["/a"], domain, key: "k1" }, 0);
		expect(purges[0].init.redirect).toBe("manual");
		expect(page).toMatchObject({ ok: false, status: 301 });
	});

	it.each([
		[401, "refused the purge key"],
		[403, "refused the purge key"],
		[405, "Only Adobe's CDN"],
		["down", "No connection to www.acme.com"],
	] as const)("says what went wrong on %s, without the key", async (status, words) => {
		cdn(status);
		const [page] = await clearCache(site, { how: "all", domain, key: "k1-secret" }, 0);
		expect(page.ok).toBe(false);
		expect(page.message).toContain(words);
		expect(JSON.stringify(page)).not.toContain("k1-secret");
	});

	it("reports the CDN's status, or 0 without one", async () => {
		const all = { how: "all", domain, key: "k1" } as const;
		cdn(204);
		expect(await clearCache(site, all, 0)).toMatchObject([{ status: 204 }]);
		cdn("down");
		expect(await clearCache(site, all, 0)).toMatchObject([{ status: 0 }]);
	});

	it("doesn't wait forever for a purge", async () => {
		const purges = cdn(200);
		await clearCache(site, { how: "all", domain, key: "k1" }, 0);
		expect(purges[0].init.signal).toBeInstanceOf(AbortSignal);
	});
});
