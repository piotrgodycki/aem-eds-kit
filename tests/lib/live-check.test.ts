import { describe, expect, it } from "vitest";
import { type PageLoad, pageProblems, pagesToCheck } from "../../src/lib/live-check.js";

const load = (over: Partial<PageLoad> = {}): PageLoad => ({
	status: 200,
	blocks: [{ name: "hero", status: "loaded" }],
	failedFiles: [],
	scriptErrors: [],
	lcp: 1200,
	...over,
});

describe("a live page's problems", () => {
	it("finds none on a page that works", () => {
		expect(pageProblems(load())).toEqual([]);
	});

	it("says only that the page doesn't open when it doesn't", () => {
		expect(pageProblems(load({ status: 404, scriptErrors: ["x"] }))).toEqual([
			{ kind: "page", detail: "The page answers with 404" },
		]);
		expect(pageProblems(load({ status: null }))[0].kind).toBe("page");
	});

	it("names a block once, whether its file is missing or it never finished", () => {
		const problems = pageProblems(
			load({
				blocks: [
					{ name: "cards", status: "loading" },
					{ name: "cards", status: "loading" },
				],
				failedFiles: [
					{ path: "/blocks/cards/cards.js", status: 404 },
					{ path: "/styles/lazy-styles.css", status: 404 },
				],
			}),
		);
		expect(problems).toEqual([
			{ kind: "block", detail: "The cards block doesn't load" },
			{ kind: "file", detail: "/styles/lazy-styles.css answers with 404" },
		]);
	});
});

describe("the pages to check", () => {
	const site = [
		{ path: "/a", blocks: new Set(["cards"]) },
		{ path: "/b", blocks: new Set(["cards", "hero"]) },
	];

	it("takes the asked ones, a page per changed block and the home page", () => {
		expect(pagesToCheck(["/pricing"], ["cards"], site, 8)).toEqual(["/pricing", "/a", "/"]);
	});

	it("adds no page for a block that an asked page already has", () => {
		expect(pagesToCheck(["b"], ["cards", "hero"], site, 8)).toEqual(["/b", "/"]);
	});

	it("keeps to the limit, the asked ones first", () => {
		expect(pagesToCheck(["/x", "/y"], ["hero"], site, 2)).toEqual(["/x", "/y"]);
	});
});
