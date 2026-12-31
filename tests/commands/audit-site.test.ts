import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditSiteCommand } from "../../src/commands/audit-site.js";
import { events } from "../../src/lib/events.js";
import { logger } from "../../src/lib/logger.js";

let dir = "";
const asked: string[] = [];
const errors = vi.fn();
const emitted = vi.fn();

describe("eds audit site", () => {
	beforeEach(async () => {
		dir = await mkdtemp(path.join(os.tmpdir(), "eds-audit-site-"));
		vi.stubGlobal("fetch", async (url: string) => {
			asked.push(url);
			const { pathname } = new URL(url);
			const found = pathname === "/" || pathname === "/hidden";
			const links = '<html><a href="https://example.com/hidden">a</a><a href="/b">b</a></html>';
			return new Response(found ? links : "", {
				status: found ? 200 : 404,
				headers: { "content-type": "text/html" },
			});
		});
		vi.spyOn(logger, "info").mockImplementation(() => {});
		vi.spyOn(logger, "error").mockImplementation(errors);
		vi.spyOn(events, "emit").mockImplementation(emitted);
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		for (const mock of [errors, emitted]) mock.mockReset();
		asked.length = 0;
		process.exitCode = undefined;
		await rm(dir, { recursive: true, force: true });
	});

	it("crawls the host named, with the pages from the file", async () => {
		const file = path.join(dir, "pages.json");
		await writeFile(file, '["/hidden"]');
		await auditSiteCommand({ domain: "https://www.example.com/en", pages: file, limit: "50" });
		expect(asked.every((url) => url.startsWith("https://www.example.com/"))).toBe(true);
		const result = emitted.mock.calls.at(-1)?.[0];
		expect(result).toMatchObject({ type: "site-audit", origin: "https://www.example.com" });
		expect(result.pages.map((p: { path: string }) => p.path)).toEqual(["/", "/hidden"]);
	});

	it("checks the old addresses from the file", async () => {
		const old = path.join(dir, "old.json");
		await writeFile(old, '["/old.html"]');
		await auditSiteCommand({ domain: "www.example.com", old, limit: "50" });
		const { addresses } = emitted.mock.calls.at(-1)?.[0] ?? {};
		expect(addresses).toContainEqual(
			expect.objectContaining({ path: "/old.html", status: 404, old: true }),
		);
	});

	it("counts the aliases as the site, and stops at the limit", async () => {
		const options = { domain: "www.example.com", alias: ["example.com"] };
		await auditSiteCommand({ ...options, limit: "50" });
		await auditSiteCommand({ ...options, limit: "2" });
		const [all, first] = emitted.mock.calls.map(([event]) => event);
		expect(all.addresses.map((a: { path: string }) => a.path)).toEqual(["/", "/hidden", "/b"]);
		expect(first).toMatchObject({ more: true, addresses: [{ path: "/" }, { path: "/hidden" }] });
	});

	it("crawls the project's preview when no host is named", async () => {
		const cwd = process.cwd();
		const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
		git("init", "-q");
		git("remote", "add", "origin", "https://github.com/Acme/web.git");
		await writeFile(
			path.join(dir, "fstab.yaml"),
			"mountpoints:\n  /: https://content.da.live/acme/web/\n",
		);
		await mkdir(path.join(dir, "blocks"));
		await mkdir(path.join(dir, "scripts"));
		await writeFile(path.join(dir, "scripts", "aem.js"), "");
		process.chdir(dir);
		try {
			await auditSiteCommand({ limit: "5" });
		} finally {
			process.chdir(cwd);
		}
		expect(asked[0]).toBe("https://main--web--acme.aem.page/");
	});

	it("asks for nothing when an option is wrong", async () => {
		const file = path.join(dir, "pages.json");
		await writeFile(file, '{"pages": []}');
		const domain = "www.example.com";
		await auditSiteCommand({ domain, limit: "0" });
		await auditSiteCommand({ domain, limit: "10001" });
		await auditSiteCommand({ domain, limit: "5", alias: ["not a host"] });
		await auditSiteCommand({ domain, limit: "5", pages: file });
		await auditSiteCommand({ domain, limit: "5", pages: path.join(dir, "none.json") });
		expect(errors.mock.calls.map(([m]) => m.split(" ")[0])).toEqual([
			"--limit",
			"--limit",
			"--alias",
			file,
			path.join(dir, "none.json"),
		]);
		await auditSiteCommand({ domain, limit: "5", old: file });
		expect(errors.mock.calls.at(-1)?.[0]).toContain(file);
		expect(errors).toHaveBeenCalledTimes(6);
		expect(asked).toEqual([]);
		expect(process.exitCode).toBe(1);
	});
});
