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
});
