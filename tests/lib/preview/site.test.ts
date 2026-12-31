import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mainPreview, siteFile } from "../../../src/lib/preview/site.js";

const SITE = "https://main--shop--acme.aem.page";
let root: string;
const fetched = vi.fn();

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "eds-site-"));
	fetched.mockReset();
	vi.stubGlobal("fetch", fetched);
});
afterEach(() => vi.unstubAllGlobals());

describe("what a preview takes from the site", () => {
	it("gives the site's own fragment", async () => {
		fetched.mockResolvedValue(
			new Response("<div>Real menu</div>", { headers: { "content-type": "text/html" } }),
		);
		const file = await siteFile(root, SITE, "/nav.plain.html");
		expect(fetched.mock.calls[0][0]).toBe(`${SITE}/nav.plain.html`);
		expect(String(file?.body)).toBe("<div>Real menu</div>");
		expect(file?.type).toBe("text/html");
	});

	it("passes a picture through as it is", async () => {
		const png = new Uint8Array([137, 80, 78, 71]);
		fetched.mockResolvedValue(new Response(png, { headers: { "content-type": "image/png" } }));
		const file = await siteFile(root, SITE, "/media_1abc.png");
		expect(file).toEqual({ body: Buffer.from(png), type: "image/png" });
	});

	it("knows the site from the project's GitHub repository", async () => {
		expect(await mainPreview(root)).toBeNull();
		execFileSync("git", ["init", "-q"], { cwd: root });
		execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/shop.git"], {
			cwd: root,
		});
		expect(await mainPreview(root)).toBe(SITE);
	});

	it("shows a stand-in header and footer when the site can't be reached or lacks the page", async () => {
		fetched.mockRejectedValueOnce(new Error("offline"));
		expect(String((await siteFile(root, SITE, "/nav.plain.html"))?.body)).toContain("Products");
		fetched.mockResolvedValueOnce(new Response("", { status: 404 }));
		expect(String((await siteFile(root, SITE, "/footer.plain.html"))?.body)).toContain("/footer");
	});

	it("reads nothing when no site is known", async () => {
		expect(await siteFile(root, null, "/nav.plain.html")).toBeDefined();
		expect(await siteFile(root, null, "/other.plain.html")).toBeUndefined();
		expect(fetched).not.toHaveBeenCalled();
	});

	it("leaves the project's own files and its code to the project", async () => {
		await writeFile(path.join(root, "placeholders.json"), "{}");
		expect(await siteFile(root, SITE, "/placeholders.json")).toBeUndefined();
		expect(await siteFile(root, SITE, "/scripts/missing.js")).toBeUndefined();
		expect(fetched).not.toHaveBeenCalled();
	});
});
