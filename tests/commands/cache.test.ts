import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheClear } from "../../src/commands/cache.js";
import { events } from "../../src/lib/events.js";
import { logger } from "../../src/lib/logger.js";

const cwd = process.cwd();
let root = "";
const emitted = vi.fn();
const errors = vi.fn();
const calls: string[] = [];

/** The Admin API: /private is refused. */
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "eds-cache-"));
	await mkdir(path.join(root, "blocks"));
	await mkdir(path.join(root, "scripts"));
	await writeFile(path.join(root, "scripts", "aem.js"), "");
	await writeFile(
		path.join(root, ".edsrc.json"),
		JSON.stringify({ admin: { org: "acme", site: "web" } }),
	);
	process.chdir(root);
	calls.length = 0;
	vi.stubGlobal("fetch", async (url: string) => {
		calls.push(new URL(url).pathname);
		return Response.json({}, { status: url.endsWith("/private") ? 403 : 200 });
	});
	vi.spyOn(events, "emit").mockImplementation(emitted);
	vi.spyOn(logger, "error").mockImplementation(errors);
});

afterEach(async () => {
	process.chdir(cwd);
	process.exitCode = undefined;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	emitted.mockReset();
	errors.mockReset();
	await rm(root, { recursive: true, force: true });
});

describe("eds cache clear", () => {
	it("clears a page given twice once, on the site in .edsrc.json", async () => {
		await cacheClear(["/a", "https://www.acme.com/a"], {});
		expect(calls).toEqual(["/cache/acme/web/main/a"]);
		expect(emitted).toHaveBeenCalledWith({
			type: "cache-clear",
			how: "hard",
			pages: [{ path: "/a", ok: true, status: 200 }],
		});
		expect(process.exitCode).toBeUndefined();
	});

	it("clears nothing when one of the pages isn't a page", async () => {
		await cacheClear(["/a", "/*"], {});
		expect(calls).toEqual([]);
		expect(errors.mock.calls[0][0]).toContain("/*");
		expect(process.exitCode).toBe(1);
	});

	it("clears nothing for a domain that isn't one", async () => {
		await cacheClear(["/a"], { domain: "not a domain" });
		expect(calls).toEqual([]);
		expect(process.exitCode).toBe(1);
	});

	it("fails when one page was refused, and still tells about the others", async () => {
		await cacheClear(["/a", "/private"], {});
		expect(emitted.mock.calls[0][0].pages).toMatchObject([
			{ path: "/a", ok: true },
			{ path: "/private", ok: false, status: 403 },
		]);
		expect(process.exitCode).toBe(1);
	});

	it("clears on the site and branch given as options", async () => {
		await cacheClear(["/a"], { org: "other", site: "shop", ref: "stage" });
		expect(calls).toEqual(["/cache/other/shop/stage/a"]);
	});

	it("says why a page was refused, and not that it was cleared", async () => {
		const success = vi.spyOn(logger, "success").mockImplementation(() => {});
		await cacheClear(["/private"], {});
		expect(errors.mock.calls[0][0]).toContain("/private: Your role");
		expect(success).not.toHaveBeenCalled();
	});

	it.each([
		["new", "success", "www.acme.com serves the newest"],
		["old", "warn", "still differs"],
		[null, "warn", "couldn't be compared"],
	] as const)("reports a domain serving %s", async (there, level, words) => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		vi.stubGlobal("fetch", async (url: string) => {
			const { host } = new URL(url);
			if (host === "admin.hlx.page") return Response.json({});
			const text = host === "www.acme.com" ? there : "new";
			return new Response(`<main>${text}</main>`, { status: text ? 200 : 500 });
		});
		const said = vi.spyOn(logger, level).mockImplementation(() => {});
		const done = cacheClear(["/a"], { domain: "www.acme.com" });
		await vi.waitFor(async () => {
			await vi.advanceTimersByTimeAsync(2_000);
			expect(said).toHaveBeenCalled();
		});
		await done;
		vi.useRealTimers();
		expect(said.mock.calls[0][0]).toContain(words);
		expect(emitted.mock.calls[0][0].domain).toBe("www.acme.com");
	});

	describe("on Adobe's CDN", () => {
		const domain = "www.acme.com";
		const purged: string[] = [];
		beforeEach(() => {
			purged.length = 0;
			vi.stubEnv("EDS_CDN_PURGE_KEY", "k1");
			vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
				const how = new Headers(init.headers).get("X-AEM-Purge");
				if (init.method) purged.push(`${init.method} ${how} ${url}`);
				return new Response("<main>new</main>");
			});
		});
		afterEach(() => vi.unstubAllEnvs());

		it("clears a page softly", async () => {
			await cacheClear(["https://www.acme.com/a?x=1"], { soft: true, domain });
			expect(purged).toEqual(["PURGE soft https://www.acme.com/a"]);
			expect(emitted.mock.calls[0][0]).toMatchObject({ how: "soft", domain });
		});

		it("clears the whole site only with --all", async () => {
			await cacheClear([], { all: true, domain });
			expect(purged).toEqual(["PURGE all https://www.acme.com/"]);
			expect(emitted.mock.calls[0][0]).toMatchObject({ how: "all", domain });
		});

		it("names the whole site in the report, and compares only its home page", async () => {
			const success = vi.spyOn(logger, "success").mockImplementation(() => {});
			await cacheClear([], { all: true, domain });
			expect(success.mock.calls[0][0]).toBe(
				"The whole site cleared, www.acme.com serves the newest home page",
			);
		});

		it("clears nothing outside a project, even with --org and --site", async () => {
			await rm(path.join(root, "scripts"), { recursive: true });
			await rm(path.join(root, "blocks"), { recursive: true });
			await rm(path.join(root, ".edsrc.json"));
			await cacheClear([], { all: true, domain, org: "acme", site: "web" });
			expect(purged).toEqual([]);
			expect(process.exitCode).toBe(1);
		});

		it.each([
			["no pages", [], { domain }],
			["--soft with no pages", [], { soft: true, domain }],
			["--all with a page", ["/a"], { all: true, domain }],
			["--all with --soft", [], { all: true, soft: true, domain }],
			["--all without a domain", [], { all: true }],
			["--soft without a domain", ["/a"], { soft: true }],
		])("clears nothing for %s", async (_, paths, options) => {
			await cacheClear(paths, options);
			expect(purged).toEqual([]);
			expect(process.exitCode).toBe(1);
		});

		it.each([{ soft: true }, { all: true }])("clears nothing without the key: %o", async (way) => {
			vi.stubEnv("EDS_CDN_PURGE_KEY", " ");
			await cacheClear(way.all ? [] : ["/a"], { ...way, domain });
			expect(purged).toEqual([]);
			expect(errors.mock.calls[0][0]).toContain("EDS_CDN_PURGE_KEY");
		});
	});
});
