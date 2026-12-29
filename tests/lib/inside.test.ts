import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftDiscard } from "../../src/commands/draft.js";
import { modelAdd } from "../../src/commands/model.js";
import { schemaBlock } from "../../src/commands/schema.js";
import { trackBlock } from "../../src/commands/track.js";
import { discardDraft, readDraft, stageBlock } from "../../src/lib/draft.js";
import { isInside } from "../../src/lib/inside.js";
import { findProjectRoot } from "../../src/lib/project.js";

let base = "";
let site = "";
let other = "";

const JS = "export default function decorate(block) {\n  block.append('x');\n}\n";
const write = (file: string, text = JS) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const linkDir = (to: string, from: string) => {
	mkdirSync(path.dirname(from), { recursive: true });
	symlinkSync(to, from, "junction");
};

/** A project next to a folder that isn't part of it. */
beforeEach(() => {
	base = mkdtempSync(path.join(tmpdir(), "eds-inside-"));
	site = path.join(base, "site");
	other = path.join(base, "other");
	write(path.join(site, "head.html"), "");
	write(path.join(site, "blocks", "hero", "hero.js"));
	write(path.join(other, "other.js"));
	vi.spyOn(process, "cwd").mockReturnValue(site);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	process.exitCode = undefined;
	rmSync(base, { recursive: true, force: true });
});

describe("a name that is a path", () => {
	// Each folder on the way exists, so only the check stops it.
	beforeEach(() => mkdirSync(path.join(site, "tmp", "eds-cli", "drafts"), { recursive: true }));

	it("doesn't delete a folder outside the project with eds draft discard", async () => {
		await expect(draftDiscard("../../../../other")).rejects.toThrow("isn't a block name");
		await expect(discardDraft(site, "../../../../other")).rejects.toThrow("isn't a block name");
		expect(readdirSync(other)).toEqual(["other.js"]);
	});

	it("doesn't set aside or read a folder outside the project as a draft", async () => {
		write(path.join(other, "draft.json"), '{"name":"other","versions":[]}');
		await expect(stageBlock(site, "../../other")).rejects.toThrow("isn't a block name");
		await expect(readDraft(site, "../../../../other")).rejects.toThrow("isn't a block name");
		expect(readdirSync(other).sort()).toEqual(["draft.json", "other.js"]);
	});

	it("doesn't change a file outside the project with track, schema or model", async () => {
		// blocks/<name>/<name>.js with this name is <base>/other/other.js.
		const name = "../../other/x/../../other/other";
		const before = readFileSync(path.join(other, "other.js"), "utf-8");
		await expect(trackBlock(name, { click: true })).rejects.toThrow("isn't a block name");
		await expect(schemaBlock(name, { type: "FAQPage", yes: true })).rejects.toThrow(
			"isn't a block name",
		);
		await expect(modelAdd(name, ["image"], {})).rejects.toThrow("isn't a block name");
		expect(readFileSync(path.join(other, "other.js"), "utf-8")).toBe(before);
	});

	it.each([".", "..", "", "a/b", "a\\b", "/etc", "-x", ".git"])("refuses %j", async (name) => {
		await expect(discardDraft(site, name)).rejects.toThrow("isn't a block name");
	});

	it("takes the names blocks have", async () => {
		for (const name of ["hero", "product-cards", "3d-viewer", "columns_2"])
			expect(await discardDraft(site, name)).toBe(false);
	});
});

describe("a link that leads out of the project", () => {
	it.each(["tmp", "tmp/eds-cli", "tmp/eds-cli/drafts", "blocks/teaser", "scripts", "icons"])(
		"stops eds when it is %s",
		(folder) => {
			linkDir(other, path.join(site, folder));
			expect(() => findProjectRoot(site)).toThrow("outside this project");
		},
	);

	it.skipIf(process.platform === "win32")("stops eds when it is a block's file", () => {
		symlinkSync(path.join(other, "other.js"), path.join(site, "blocks", "hero", "extra.js"));
		expect(() => findProjectRoot(site)).toThrow("blocks/hero/extra.js");
	});

	it.skipIf(process.platform === "win32")("stops eds when it leads to nowhere", () => {
		symlinkSync(path.join(base, "gone"), path.join(site, "tmp"));
		expect(() => findProjectRoot(site)).toThrow("outside this project");
	});

	it("is fine when it stays in the project", () => {
		linkDir(path.join(site, "blocks", "hero"), path.join(site, "blocks", "banner"));
		expect(findProjectRoot(site)).toBe(site);
	});

	it("is fine when the project itself was opened through a link", () => {
		const opened = path.join(base, "opened");
		linkDir(site, opened);
		expect(findProjectRoot(opened)).toBe(opened);
		expect(isInside(opened, path.join(opened, "blocks", "new", "new.js"))).toBe(true);
	});
});

describe("the search for the project", () => {
	it("stays in the git repository it started in", () => {
		const nested = path.join(site, "vendor", "tool");
		mkdirSync(path.join(nested, "src"), { recursive: true });
		expect(findProjectRoot(path.join(nested, "src"))).toBe(site);
		mkdirSync(path.join(nested, ".git"));
		expect(findProjectRoot(path.join(nested, "src"))).toBeUndefined();
	});

	it("doesn't leave the folder itself with EDS_CONFINED_ONLY=1", () => {
		vi.stubEnv("EDS_CONFINED_ONLY", "1");
		expect(findProjectRoot(path.join(site, "blocks"))).toBeUndefined();
		expect(findProjectRoot(site)).toBe(site);
	});
});

describe("isInside", () => {
	it("tells the project from what is next to it", () => {
		expect(isInside(site, "blocks/hero/hero.js")).toBe(true);
		expect(isInside(site, "..hidden")).toBe(true);
		expect(isInside(site, "../other/other.js")).toBe(false);
		expect(isInside(site, `${site}-other`)).toBe(false);
		expect(isInside(site, other)).toBe(false);
	});
});
