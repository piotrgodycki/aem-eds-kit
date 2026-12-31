import { afterEach, describe, expect, it, vi } from "vitest";
import { rebuildSitemaps } from "../../src/lib/site-config.js";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("making the sitemaps again", () => {
	it("makes none while the pages are still being indexed", async () => {
		vi.useFakeTimers();
		const asked: string[] = [];
		vi.stubGlobal("fetch", async (url: string) => {
			asked.push(new URL(url).pathname);
			return Response.json({
				state: "running",
				links: { self: "https://admin.hlx.page/job/acme/web/main/index/job-1" },
			});
		});
		const result = expect(
			rebuildSitemaps({ org: "acme", site: "web" }, ["/sitemap.xml"]),
		).rejects.toThrow("still indexing");
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		await result;
		expect(asked).not.toContain("/sitemap/acme/web/main/sitemap.xml");
	});
});
