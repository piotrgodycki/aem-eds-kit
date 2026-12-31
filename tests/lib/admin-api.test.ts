import { afterEach, describe, expect, it, vi } from "vitest";
import { clearPage, previewPage, publishPage, refusal } from "../../src/lib/admin-api.js";

const site = { org: "acme", site: "web" };

function answer(status: number, body: unknown = {}) {
	const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("admin API", () => {
	it("sends EDS_ADMIN_TOKEN so the person's own role decides", async () => {
		vi.stubEnv("EDS_ADMIN_TOKEN", "abc");
		const fetchMock = answer(200, { live: { url: "https://main--web--acme.aem.live/" } });
		const r = await publishPage(site, "/");
		expect(r).toMatchObject({ ok: true, liveUrl: "https://main--web--acme.aem.live/" });
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://admin.hlx.page/live/acme/web/main/");
		expect((init.headers as Record<string, string>)["X-Auth-Token"]).toBe("abc");
	});

	it("sends no token header when none is set", async () => {
		vi.stubEnv("EDS_ADMIN_TOKEN", "");
		const fetchMock = answer(200);
		await previewPage(site, "/about");
		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(init.headers).not.toHaveProperty("X-Auth-Token");
	});

	it("says why AEM refused a publish", async () => {
		answer(403, { message: "forbidden" });
		const r = await publishPage(site, "/about");
		expect(r).toMatchObject({ ok: false, status: 403 });
		expect(r.message).toContain("publish role");
	});

	it("keeps AEM's own message for other failures", async () => {
		answer(500, { message: "boom" });
		expect((await previewPage(site, "/")).message).toBe("boom");
		expect(refusal("preview", 500)).toBeNull();
		expect(refusal("preview", 401)).toContain("EDS_ADMIN_TOKEN");
	});

	it("counts no connection as a failed clear", async () => {
		vi.stubGlobal("fetch", async () => {
			throw new TypeError("fetch failed");
		});
		expect(await clearPage(site, "/a")).toMatchObject({ ok: false, status: 0 });
	});
});
