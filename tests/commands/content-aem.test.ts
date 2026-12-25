import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callAem } from "../../src/lib/aem/call.js";
import { askAgent } from "../../src/lib/agents/ask.js";
import { events } from "../../src/lib/events.js";

vi.mock("../../src/lib/aem/call.js", async (original) => ({
	...(await original<typeof import("../../src/lib/aem/call.js")>()),
	callAem: vi.fn(),
}));
vi.mock("../../src/lib/agents/ask.js", async (original) => ({
	...(await original<typeof import("../../src/lib/agents/ask.js")>()),
	askAgent: vi.fn(),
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
