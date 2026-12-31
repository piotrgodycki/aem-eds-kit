import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sitemapApply, sitemapSetup } from "../../src/commands/sitemap.js";
import { events } from "../../src/lib/events.js";
import { logger } from "../../src/lib/logger.js";

const cwd = process.cwd();
let tmp = "";
let root = "";
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, encoding: "utf-8" }).trim();
const emitted = vi.fn();
const errors = vi.fn();

const QUERY = "indices:\n  pages:\n    include:\n      - /**\n    target: /query-index.json\n";
const LANGUAGES =
	"sitemaps:\n  all:\n    languages:\n      fr:\n        source: /query-index.json\n        destination: /sitemap.xml\n";
const SITEMAP =
	"sitemaps:\n  main:\n    source: /query-index.json\n    destination: /sitemap.xml\n";

/** The Admin API, holding these files of the site's own. */
function adminApi(files: Record<string, string>, refusal?: number, refused = "/") {
	const states = ["running", "stopped"];
	const calls: Array<{ call: string; body?: unknown }> = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		const { pathname } = new URL(url);
		expect(new Headers(init.headers).get("X-Auth-Token")).toBe("abc");
		const method = init.method ?? "GET";
		calls.push({ call: `${method} ${pathname}`, ...(init.body ? { body: init.body } : {}) });
		if (refusal && pathname.startsWith(refused)) return new Response("", { status: refusal });
		if (pathname.startsWith("/index/"))
			return Response.json(
				{ links: { self: "https://admin.hlx.page/job/acme/web/main/index/job-1" } },
				{ status: 202 },
			);
		if (pathname.startsWith("/job/")) return Response.json({ state: states.shift() });
		if (method !== "GET") return new Response("");
		const file = files[path.posix.basename(pathname)];
		return new Response(file ?? "", { status: file ? 200 : 404 });
	});
	return calls;
}

describe("eds sitemap", { timeout: 30_000 }, () => {
	beforeEach(async () => {
		tmp = await mkdtemp(path.join(os.tmpdir(), "eds-sitemap-"));
		root = path.join(tmp, "site");
		// Reads as a GitHub address, but git finds it on the disk.
		const bare = path.join(tmp, "github.com", "acme", "web.git");
		await mkdir(path.join(root, "blocks"), { recursive: true });
		await mkdir(path.join(root, "scripts"));
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
		git("init", "-q", "-b", "main");
		git("config", "user.name", "Test");
		git("config", "user.email", "test@example.com");
		await writeFile(path.join(root, "scripts", "aem.js"), "");
		await writeFile(
			path.join(root, "fstab.yaml"),
			"mountpoints:\n  /: https://content.da.live/acme/web/\n",
		);
		await writeFile(path.join(root, "head.html"), "");
		await writeFile(path.join(root, ".gitignore"), "tmp/\n");
		await writeFile(path.join(root, "sitemap-index.xml"), "<sitemapindex/>");
		git("add", ".");
		git("commit", "-q", "-m", "init");
		git("remote", "add", "origin", bare);
		git("push", "-q", "origin", "main");
		process.chdir(root);
		vi.stubEnv("EDS_ADMIN_TOKEN", "");
		vi.spyOn(events, "emit").mockImplementation(emitted);
		vi.spyOn(logger, "error").mockImplementation(errors);
	});
	afterEach(async () => {
		process.chdir(cwd);
		process.exitCode = undefined;
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		emitted.mockReset();
		errors.mockReset();
		await rm(tmp, { recursive: true, force: true });
	});

	const mergeSettings = async (query: string, sitemap: string) => {
		vi.stubEnv("EDS_ADMIN_TOKEN", "abc");
		await writeFile(path.join(root, "helix-query.yaml"), query);
		await writeFile(path.join(root, "helix-sitemap.yaml"), sitemap);
		git("add", ".");
		git("commit", "-q", "-m", "sitemap");
		git("push", "-q", "origin", "main");
	};

	it("writes both files and removes the sitemap index that hides Edge Delivery's", async () => {
		await sitemapSetup({ exclude: ["/mini-cart", "/nav"] });
		expect(await readFile(path.join(root, "helix-query.yaml"), "utf-8")).toContain(
			"exclude:\n      - /nav\n      - /footer\n      - /fragments/**\n      - /mini-cart\n",
		);
		expect(await readFile(path.join(root, "helix-sitemap.yaml"), "utf-8")).toContain("index:");
		expect(existsSync(path.join(root, "sitemap-index.xml"))).toBe(false);
		expect(emitted).toHaveBeenCalledWith({
			type: "sitemap-setup",
			from: "none",
			files: ["helix-query.yaml", "helix-sitemap.yaml"],
			removed: ["sitemap-index.xml"],
			leftOut: [],
		});
	});

	it("commits them on a branch and leaves the working tree alone", async () => {
		await sitemapSetup({ exclude: ["/nav"], branch: "feature/EDS-1" });
		expect(git("status", "--short")).toBe("");
		expect(git("ls-tree", "--name-only", "origin/feature/EDS-1").split("\n")).toEqual(
			expect.arrayContaining(["helix-query.yaml", "helix-sitemap.yaml"]),
		);
		expect(git("ls-tree", "--name-only", "feature/EDS-1")).not.toContain("sitemap-index.xml");
		expect(emitted).toHaveBeenLastCalledWith(
			expect.objectContaining({ type: "pushed", branch: "feature/EDS-1", pushed: true }),
		);

		emitted.mockReset();
		await sitemapSetup({ exclude: ["/nav"], branch: "feature/EDS-1" });
		expect(emitted.mock.calls).toEqual([
			[{ type: "sitemap-setup", from: "repository", files: [], removed: [], leftOut: [] }],
		]);
	});

	it("replaces a sitemap written by hand that differs between the branches", async () => {
		git("checkout", "-q", "-b", "feature/EDS-2");
		await writeFile(
			path.join(root, "sitemap-index.xml"),
			"<sitemapindex><sitemap/></sitemapindex>",
		);
		git("commit", "-q", "-am", "other");
		git("checkout", "-q", "main");
		await sitemapSetup({ branch: "feature/EDS-2" });
		expect(git("ls-tree", "--name-only", "feature/EDS-2")).not.toContain("sitemap-index.xml");
	});

	it("starts from the site's own settings when a token allows it", async () => {
		vi.stubEnv("EDS_ADMIN_TOKEN", "abc");
		const calls = adminApi({ "query.yaml": QUERY, "sitemap.yaml": SITEMAP });
		await sitemapSetup({});
		expect(calls[0].call).toBe("GET /config/acme/sites/web/content/query.yaml");
		expect(emitted).toHaveBeenCalledWith(expect.objectContaining({ from: "site" }));
		expect(await readFile(path.join(root, "helix-query.yaml"), "utf-8")).toContain("pages:");
	});

	it("keeps the repository's sitemap when the site only has its own index", async () => {
		await mergeSettings(QUERY, LANGUAGES);
		vi.stubEnv("EDS_ADMIN_TOKEN", "abc");
		adminApi({ "query.yaml": QUERY });
		await sitemapSetup({});
		expect(await readFile(path.join(root, "helix-sitemap.yaml"), "utf-8")).toContain("fr:");
	});

	it("passes on the pages and the domain, and removes a sitemap written by hand", async () => {
		await writeFile(path.join(root, "sitemap.xml"), "<urlset/>");
		await writeFile(
			path.join(root, "helix-query.yaml"),
			"indices:\n  pages:\n    include: [/en/**]\n    exclude: [/en/drafts/**]\n    target: /query-index.json\n",
		);
		const warned = vi.spyOn(logger, "warn").mockImplementation(() => {});
		await sitemapSetup({ include: ["/about", "/en/drafts/a"], domain: "www.example.com" });
		expect(existsSync(path.join(root, "sitemap.xml"))).toBe(false);
		expect(await readFile(path.join(root, "helix-query.yaml"), "utf-8")).toContain("/about");
		expect(await readFile(path.join(root, "helix-sitemap.yaml"), "utf-8")).toContain(
			"origin: https://www.example.com",
		);
		expect(warned.mock.calls[0][0]).toContain("/en/drafts/a");
	});

	it("uses the repository's files when the site's settings can't be read", async () => {
		vi.stubEnv("EDS_ADMIN_TOKEN", "abc");
		adminApi({}, 403);
		const warned = vi.spyOn(logger, "warn").mockImplementation(() => {});
		await sitemapSetup({});
		expect(warned.mock.calls[0][0]).toContain("admin role");
		expect(emitted).toHaveBeenCalledWith(expect.objectContaining({ from: "none" }));
	});

	it("refuses what isn't a path, a host or a branch", async () => {
		await sitemapSetup({ exclude: ["nav"] });
		await sitemapSetup({ domain: "not a host" });
		await sitemapSetup({ branch: "main" });
		expect(errors.mock.calls.map(([m]) => m)).toEqual([
			expect.stringContaining('"nav" isn\'t a path'),
			expect.stringContaining("--domain"),
			expect.stringContaining("main"),
		]);
		expect(git("status", "--short")).toBe("");
		expect(process.exitCode).toBe(1);
	});

	it("sends what the site keeps itself, waits for its index, then makes the sitemap", async () => {
		await mergeSettings(QUERY, SITEMAP);
		// Not merged, so not sent.
		await writeFile(path.join(root, "helix-query.yaml"), "indices: {}\n");
		const calls = adminApi({ "query.yaml": "indices:\n  pages: {}\n" });
		await sitemapApply({});
		expect(calls).toEqual([
			{ call: "GET /config/acme/sites/web/content/query.yaml" },
			{ call: "GET /config/acme/sites/web/content/sitemap.yaml" },
			{ call: "POST /config/acme/sites/web/content/query.yaml", body: QUERY.trim() },
			{ call: "POST /index/acme/web/main/*" },
			{ call: "GET /job/acme/web/main/index/job-1" },
			{ call: "GET /job/acme/web/main/index/job-1" },
			{ call: "POST /sitemap/acme/web/main/sitemap.xml" },
		]);
		expect(emitted).toHaveBeenCalledWith({ type: "sitemap-applied", org: "acme", site: "web" });
	});

	it("sends nothing to a site that reads its settings from the repository", async () => {
		await mergeSettings(QUERY, SITEMAP);
		const calls = adminApi({});
		await sitemapApply({});
		expect(calls.map(({ call }) => call).filter((call) => !call.startsWith("GET"))).toEqual([
			"POST /index/acme/web/main/*",
			"POST /sitemap/acme/web/main/sitemap.xml",
		]);
	});

	it("changes nothing when the site would lose an index", async () => {
		await mergeSettings(QUERY, SITEMAP);
		const calls = adminApi({ "query.yaml": "indices:\n  blog: {}\n" });
		await sitemapApply({ org: "acme", site: "shop" });
		expect(calls.every(({ call }) => call.startsWith("GET /config/acme/sites/shop/"))).toBe(true);
		expect(errors.mock.calls[0][0]).toContain("blog");
		expect(emitted).not.toHaveBeenCalled();
	});

	it("doesn't report a sitemap that AEM didn't make", async () => {
		await mergeSettings(QUERY, SITEMAP);
		for (const refused of ["/index/", "/job/", "/sitemap/"]) {
			adminApi({}, 500, refused);
			await sitemapApply({});
		}
		expect(errors).toHaveBeenCalledTimes(3);
		expect(emitted).not.toHaveBeenCalled();
	});

	it("says what to do before the settings are merged, and when AEM refuses", async () => {
		await sitemapApply({});
		expect(errors.mock.calls[0][0]).toContain("eds sitemap setup");
		await mergeSettings(QUERY, SITEMAP);
		adminApi({}, 401);
		await sitemapApply({});
		expect(errors.mock.calls[1][0]).toContain("EDS_ADMIN_TOKEN");
	});
});
