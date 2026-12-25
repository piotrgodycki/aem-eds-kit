import { describe, expect, it } from "vitest";
import { claudeToolAnswer, codexToolAnswer, parseAemAnswer } from "../../src/lib/aem/call.js";
import {
	aemProblem,
	buildTextsPrompt,
	parseTextsAnswer,
	readTextsScript,
	writeTextsScript,
} from "../../src/lib/aem/page-texts.js";

interface Patch {
	path: string;
	value: string;
}

/** The page as AEM's API gives it, with a patch that works like the real one. */
function fakeAem(title = "Spring sale") {
	const teaser = {
		componentType: "core/franklin/components/block/v1/block",
		properties: {
			name: "Teaser",
			model: "teaser",
			titleType: "h3",
			"cq:lastModifiedBy": "someone",
			fileReference: "/content/dam/cup.png",
			cta1: "/quiz",
			title,
			text: "<p>Up to <b>40%</b></p>",
		},
		items: [],
	};
	const heading = {
		componentType: "core/franklin/components/title/v1/title",
		properties: { title: "Top sellers", titleType: "h2" },
		items: [],
	};
	const body = {
		properties: { "jcr:title": "Home" },
		items: [{ items: [{ items: [teaser] }, { items: [heading] }] }],
	};
	const patches: Patch[][] = [];
	return {
		patches,
		get: async (_path: string, params?: { authorPath: string }) =>
			params
				? {
						status: 200,
						body: { items: params.authorPath === "/content/s/index" ? [{ id: "p1" }] : [] },
					}
				: { status: 200, etag: "e1", body },
		patch: async (_path: string, ops: Patch[]) => {
			patches.push(ops);
			for (const op of ops) if (op.path.endsWith("/title")) teaser.properties.title = op.value;
			return { status: 200 };
		},
	};
}
const run = (code: string, aem: unknown) =>
	new Function("aem", `return (async () => { ${code} })()`)(aem);
const POINTER = "/items/0/items/0/items/0/properties/title";

describe("a page's texts in AEM", () => {
	it("reads the texts an author edits, by section, without settings and links", async () => {
		const { status, texts } = await run(readTextsScript("/content/s/index"), fakeAem());
		expect(status).toBe(200);
		expect(texts).toEqual([
			{ pointer: POINTER, section: 1, block: "Teaser", field: "title", text: "Spring sale" },
			expect.objectContaining({ section: 1, field: "text", text: "<p>Up to <b>40%</b></p>" }),
			expect.objectContaining({ section: 2, block: "title", text: "Top sellers" }),
		]);
		expect(await run(readTextsScript("/content/s/nope"), fakeAem())).toEqual({ status: 404 });
	});

	it("writes the accepted text, and nothing when it changed meanwhile", async () => {
		const code = writeTextsScript({
			contentPath: "/content/s/index",
			changes: [{ pointer: POINTER, before: "Spring sale", after: '<b>Winter</b> "sale"\u2028' }],
		});
		const aem = fakeAem();
		expect(await run(code, aem)).toEqual({ status: 200 });
		expect(aem.patches).toEqual([
			[{ op: "replace", path: POINTER, value: '<b>Winter</b> "sale"\u2028' }],
		]);
		const changed = fakeAem("Summer sale");
		expect(await run(code, changed)).toEqual({ status: 409 });
		expect(changed.patches).toEqual([]);
	});

	it("says what a refusal means", () => {
		expect(aemProblem(200, "/quiz")).toBeNull();
		expect(aemProblem(403, "/quiz")).toMatch(/isn't allowed/);
		expect(aemProblem(409, "/quiz")).toMatch(/nothing was written/);
		expect(aemProblem(undefined, "/quiz")).toMatch(/no answer/);
	});

	it("takes only changed texts of the page from the agent's answer", () => {
		const texts = [
			{ pointer: "/a", section: 1, block: "Teaser", field: "title", text: "Spring sale" },
			{ pointer: "/b", section: 2, block: "Title", field: "title", text: "Top sellers" },
		];
		expect(buildTextsPrompt("/", texts, "Say winter")).toContain("The person asks: Say winter");
		const reply = (json: string) => `Changed it.\n\n\`\`\`json\n${json}\n\`\`\``;
		expect(
			parseTextsAnswer(
				reply('[{"id":0,"text":"Winter sale"},{"id":1,"text":"Top sellers"}]'),
				texts,
			),
		).toEqual({ note: "Changed it.", changes: [{ ...texts[0], after: "Winter sale" }] });
		expect(parseTextsAnswer(reply('[{"id":7,"text":"x"}]'), texts)).toBeNull();
		expect(parseTextsAnswer("No fence", texts)).toBeNull();
	});
});

describe("the call to AEM through the agent", () => {
	it("reads the tool's answer, not the agent's words", () => {
		const lines = [
			{ type: "assistant", message: { content: [{ type: "text", text: "It is 500" }] } },
			{
				type: "user",
				message: { content: [{ type: "tool_result", content: [{ type: "text", text: "{}" }] }] },
			},
		];
		expect(claudeToolAnswer(lines.map((l) => JSON.stringify(l)).join("\n"))).toBe("{}");
		expect(claudeToolAnswer('{"type":"result"}')).toBeNull();
	});

	it("passes over a call that was refused before the real one", () => {
		const result = (content: string, is_error: boolean) =>
			JSON.stringify({
				type: "user",
				message: { content: [{ type: "tool_result", content, is_error }] },
			});
		expect(claudeToolAnswer([result("refused", true), result("ok", false)].join("\n"))).toBe("ok");
		expect(claudeToolAnswer(result("Not allowed", true))).toBe("Not allowed");
	});

	it("takes Codex's answer only for the prepared call", () => {
		const call = { tool: "write-api", aemUrl: "https://a", code: "return 1" } as const;
		const event = (code: string) =>
			JSON.stringify({
				type: "item.completed",
				item: {
					type: "mcp_tool_call",
					tool: "write-api",
					arguments: { code },
					result: { content: [{ type: "text", text: "ok" }] },
				},
			});
		expect(codexToolAnswer(event("return 1"), call)).toBe("ok");
		expect(() => codexToolAnswer(event("return 2"), call)).toThrow(/changed the call/);
	});

	it("unwraps the answer and drops AEM's note after it", () => {
		expect(parseAemAnswer('{"status":200}')).toEqual({ status: 200 });
		expect(parseAemAnswer(JSON.stringify({ text: '{"status":409}\n\nNote: 1 request' }))).toEqual({
			status: 409,
		});
		expect(() => parseAemAnswer("Not signed in")).toThrow(/Not signed in/);
	});
});
