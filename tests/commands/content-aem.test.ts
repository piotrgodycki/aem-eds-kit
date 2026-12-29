import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callAem } from "../../src/lib/aem/call.js";
import { askAgent } from "../../src/lib/agents/ask.js";
import { events } from "../../src/lib/events.js";
import { originRepo } from "../../src/lib/site-pages.js";

vi.mock("../../src/lib/aem/call.js", async (original) => ({
	...(await original<typeof import("../../src/lib/aem/call.js")>()),
	callAem: vi.fn(),
}));
vi.mock("../../src/lib/agents/ask.js", async (original) => ({
	...(await original<typeof import("../../src/lib/agents/ask.js")>()),
	askAgent: vi.fn(),
}));
vi.mock("../../src/lib/site-pages.js", async (original) => ({
	...(await original<typeof import("../../src/lib/site-pages.js")>()),
	originRepo: vi.fn(async () => null),
}));
vi.mock("../../src/lib/agents/detect.js", () => ({
	detectAgent: async (type?: string) => ({ type: type ?? "claude", path: "agent", name: "agent" }),
}));

const { contentGet, contentPropose, contentPublish, contentPut } = await import(
	"../../src/commands/content.js"
);
const author = "author-p1-e2.adobeaemcloud.com";
const title = {
	pointer: "/items/0/items/0/items/0/properties/title",
	section: 1,
	block: "Teaser",
	field: "title",
	text: "Spring sale",
};

describe("eds content in an AEM project", () => {
	const emitted: Record<string, unknown>[] = [];
	beforeEach(() => {
		const root = mkdtempSync(path.join(tmpdir(), "eds-content-aem-"));
		mkdirSync(path.join(root, "blocks"));
		writeFileSync(path.join(root, "package.json"), "{}");
		writeFileSync(path.join(root, "paths.json"), '{"mappings":["/content/my-site/:/"]}');
		vi.spyOn(process, "cwd").mockReturnValue(root);
		vi.spyOn(events, "emit").mockImplementation((e) => void emitted.push(e));
		emitted.length = 0;
		vi.mocked(callAem).mockReset();
	});
	afterEach(() => {
		vi.restoreAllMocks();
		process.exitCode = undefined;
	});

	it("proposes a change without writing, then writes it and publishes", async () => {
		vi.mocked(callAem).mockResolvedValueOnce({ status: 200, texts: [title] });
		vi.mocked(askAgent).mockResolvedValue(
			'Changed.\n\n```json\n[{"id":0,"text":"Winter sale"}]\n```',
		);
		await contentPropose("/quiz", { author, connection: "studio", change: "Say winter" });
		const proposal = emitted.find((e) => e.type === "content-proposal");
		expect(proposal?.sections).toEqual([
			{ section: 1, before: "[Teaser] Spring sale", after: "[Teaser] Winter sale" },
		]);
		expect(vi.mocked(callAem).mock.calls.map((c) => [c[1], c[2].tool])).toEqual([
			["studio", "read-api"],
		]);

		vi.mocked(callAem).mockResolvedValue({ status: 200 });
		const file = String(proposal?.file);
		await contentPut("/quiz", { author, file });
		expect(vi.mocked(callAem).mock.lastCall?.[2]).toMatchObject({
			tool: "write-api",
			aemUrl: `https://${author}`,
			code: expect.stringContaining("/content/my-site/quiz"),
		});
		expect(emitted.at(-1)).toMatchObject({ type: "content-saved", path: "/quiz" });

		await contentPublish("/quiz", { author });
		expect(emitted.at(-1)).toMatchObject({ type: "admin", action: "live", ok: true });

		vi.mocked(callAem).mockClear();
		await contentPut("/other", { author, file });
		expect(callAem).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
	});

	it("says the text is saved when the preview has no connection", async () => {
		vi.mocked(callAem).mockResolvedValue({ status: 200 });
		vi.mocked(originRepo).mockResolvedValueOnce({ owner: "acme", repo: "site" });
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
		const change = { pointer: title.pointer, before: title.text, after: "Winter sale" };
		writeFileSync(
			path.join(process.cwd(), "change.json"),
			JSON.stringify({ contentPath: "/content/my-site/quiz", changes: [change] }),
		);
		await contentPut("/quiz", { author, file: "change.json" });
		vi.unstubAllGlobals();
		expect(emitted.at(-1)).toEqual({ type: "content-saved", path: "/quiz", preview: null });
		expect(process.exitCode).toBeUndefined();
	});

	it("previews on the site named for the environment, else on the repository's own", async () => {
		vi.mocked(callAem).mockResolvedValue({ status: 200 });
		vi.mocked(originRepo).mockResolvedValue({ owner: "acme", repo: "site" });
		const asked = vi.fn(async (_url: string) => new Response('{"preview":{"url":"https://p"}}'));
		vi.stubGlobal("fetch", asked);
		const change = { pointer: title.pointer, before: title.text, after: "Winter sale" };
		writeFileSync(
			path.join(process.cwd(), "change.json"),
			JSON.stringify({ contentPath: "/content/my-site/quiz", changes: [change] }),
		);
		await contentPut("/quiz", { author, file: "change.json", site: "site-prod" });
		await contentPut("/quiz", { author, file: "change.json" });
		expect(emitted.at(-1)).toMatchObject({ preview: "https://p" });
		// Without a GitHub remote, only a page with both named is previewed.
		vi.mocked(originRepo).mockResolvedValue(null);
		await contentPut("/quiz", { author, file: "change.json", org: "other", site: "site-prod" });
		await contentPut("/quiz", { author, file: "change.json" });
		vi.unstubAllGlobals();
		expect(asked.mock.calls.map(([url]) => url)).toEqual([
			"https://admin.hlx.page/preview/acme/site-prod/main/quiz",
			"https://admin.hlx.page/preview/acme/site/main/quiz",
			"https://admin.hlx.page/preview/other/site-prod/main/quiz",
		]);
	});

	it("reports a refused publish with its status", async () => {
		vi.mocked(callAem).mockResolvedValue({ status: 403 });
		await contentPublish("/quiz", { author });
		expect(emitted.at(-1)).toMatchObject({ type: "admin", ok: false, status: 403 });
		expect(process.exitCode).toBe(1);
	});

	it("goes no further with an agent Adobe doesn't accept", async () => {
		await contentGet("/quiz", { author, agent: "ollama" });
		expect(callAem).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
	});
});
