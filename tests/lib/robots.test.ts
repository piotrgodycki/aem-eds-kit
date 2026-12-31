import { describe, expect, it } from "vitest";
import { blockedBy } from "../../src/lib/robots.js";

describe("robots.txt", () => {
	it("keeps out what is disallowed for everyone, and only that", () => {
		const blocked = blockedBy(
			"User-agent: Bingbot\nDisallow: /\n\nUser-agent: Googlebot\nUser-agent: *\nDisallow: /internal/ # ours\nDisallow:\n\nUser-agent: GPTBot\nDisallow: /blog/",
		);
		expect(["/", "/internal", "/internal/a", "/blog/a"].map(blocked)).toEqual([
			false,
			false,
			true,
			false,
		]);
	});

	it("lets the longest rule win, and Allow a tie", () => {
		const blocked = blockedBy("user-agent: *\nallow: /a/b\ndisallow: /a\nallow: /c\ndisallow: /c");
		expect(["/a/x", "/a/b/c", "/c"].map(blocked)).toEqual([true, false, false]);
	});

	it("reads * and $, and takes other signs as they are", () => {
		const blocked = blockedBy("User-agent: *\nDisallow: /*.pdf$\nDisallow: /x.y");
		expect(["/a/b.pdf", "/a.pdf/c", "/x.y", "/xzy"].map(blocked)).toEqual([
			true,
			false,
			true,
			false,
		]);
	});

	it("blocks nothing without rules", () => {
		expect(blockedBy("")("/")).toBe(false);
	});
});
