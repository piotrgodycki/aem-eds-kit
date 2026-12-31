import { afterEach, describe, expect, it, vi } from "vitest";
import {
	adminFetch,
	clearPage,
	previewPage,
	publishPage,
	refusal,
} from "../../src/lib/admin-api.js";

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

	it.each([
		["preview", previewPage],
		["publish", publishPage],
		["clear", clearPage],
	])("doesn't call a %s without a body JSON, which AEM answers with 400", async (_, call) => {
		const fetchMock = answer(200);
		await call(site, "/about");
		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(init.body).toBeUndefined();
		expect(new Headers(init.headers).has("Content-Type")).toBe(false);
	});

	it("passes on the reason AEM gives only in a header", async () => {
		vi.stubGlobal(
			"fetch",
			async () =>
				new Response(null, { status: 400, headers: { "x-error": "[admin] no such site" } }),
		);
		expect((await clearPage(site, "/")).message).toBe("[admin] no such site");
	});

	it("shows its own reason for a refusal first, then AEM's message, then the header", async () => {
		const reply = (status: number, body: string) =>
			vi.stubGlobal(
				"fetch",
				async () => new Response(body, { status, headers: { "x-error": "raw" } }),
			);
		reply(403, "{}");
		expect((await publishPage(site, "/")).message).toContain("publish role");
		reply(500, '{"message":"boom"}');
		expect((await publishPage(site, "/")).message).toBe("boom");
	});

	it("sends other calls with the token and only the caller's content type", async () => {
		vi.stubEnv("EDS_ADMIN_TOKEN", "abc");
		const fetchMock = answer(200);
		await adminFetch("/index/acme/web/main/*", { method: "POST" });
		await adminFetch("/config/acme/sites/web/content/query.yaml", {
			method: "POST",
			headers: { "Content-Type": "text/yaml" },
			body: "a: 1",
		});
		const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
		const [bare, yaml] = calls.map(([, init]) => new Headers(init.headers));
		expect(bare.get("X-Auth-Token")).toBe("abc");
		expect(bare.has("Content-Type")).toBe(false);
		expect(yaml.get("Content-Type")).toBe("text/yaml");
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
