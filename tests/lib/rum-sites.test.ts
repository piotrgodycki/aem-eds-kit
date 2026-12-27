import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rumSites } from "../../src/lib/rum-sites.js";

let root = "";
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "eds-rum-sites-"));
	execFileSync("git", ["init", "-q"], { cwd: root });
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

const remote = (url: string) =>
	execFileSync("git", ["remote", "add", "origin", url], { cwd: root });
const LIVE = "https://main--my-site--acme.aem.live/";

describe("the domains a project may have RUM data for", () => {
	it("lists the production domain from the live site, then the repository's own addresses", async () => {
		remote("https://github.com/Acme/my_site.git");
		const pages: Record<string, string> = {
			[LIVE]: '<head><link rel="canonical" href="https://www.example.com/"></head>',
			[`${LIVE}sitemap.xml`]:
				"<urlset><url><loc>https://www.example.com/about</loc></url></urlset>",
		};
		expect(await rumSites(root, async (url) => pages[url] ?? null)).toEqual([
			{ host: "www.example.com", from: "the live site's own address" },
			{ host: "main--my-site--acme.aem.live", from: "the repository on aem.live" },
			{ host: "main--my-site--acme.aem.page", from: "the repository's preview" },
		]);
	});

	it("has only the repository's addresses when the site names no domain of its own", async () => {
		remote("git@github.com:acme/my-site.git");
		const pages: Record<string, string> = {
			[LIVE]: `<link rel="canonical" href="${LIVE}">`,
		};
		const sites = await rumSites(root, async (url) => pages[url] ?? null);
		expect(sites.map((s) => s.host)).toEqual([
			"main--my-site--acme.aem.live",
			"main--my-site--acme.aem.page",
		]);
	});

	it("is empty for a project without a GitHub remote", async () => {
		expect(await rumSites(root, async () => null)).toEqual([]);
	});
});
