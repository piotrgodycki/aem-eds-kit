import { describe, expect, it } from "vitest";
import { blockedBy } from "../../src/lib/robots.js";

describe("robots.txt", () => {
	it("keeps out what is disallowed for everyone, and only that", () => {
		const blocked = blockedBy(
			"User-agent: Bingbot\nDisallow: /\n\nUser-agent: *\nUser-agent: Googlebot\nDisallow: /internal/ # ours\nDisallow:\n\nUser-agent: GPTBot\nDisallow: /blog/",
		);
		expect(["/", "/internal", "/internal/a", "/blog/a"].map(blocked)).toEqual([
			false,
			false,
			true,
			false,
		]);
	});

	it("lets the longest rule win, and Allow a tie", () => {
		const blocked = blockedBy("user-agent: *\nallow: /a/b\ndisallow: /a\ndisallow: /c\nallow: /c");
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

	it("compares paths however their letters are written", () => {
		const blocked = blockedBy(
			"User-agent: *\nDisallow: /café\nDisallow: /na%c3%afve\nDisallow: /100%",
		);
		expect(["/caf%C3%A9", "/na%C3%AFve/a", "/cafe"].map(blocked)).toEqual([true, true, false]);
	});

	it("answers at once on a rule full of wildcards", () => {
		const blocked = blockedBy(`User-agent: *\nDisallow: /${"*a".repeat(20)}$`);
		expect(blocked(`/${"a".repeat(200)}b`)).toBe(false);
		expect(blocked(`/${"a".repeat(200)}`)).toBe(true);
	});

	it("doesn't count the same text twice", () => {
		const blocked = blockedBy("User-agent: *\nDisallow: /ab*b$\nDisallow: /exact$");
		expect(["/ab", "/abb", "/exact", "/exactly"].map(blocked)).toEqual([false, true, true, false]);
	});

	it("blocks nothing without rules", () => {
		expect(blockedBy("")("/")).toBe(false);
	});
});
