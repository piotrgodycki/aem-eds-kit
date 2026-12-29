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
import { loadBlockForPreview, startBlockFrameServer } from "../../src/commands/block/preview.js";
import { contentPut } from "../../src/commands/content.js";
import { draftDiscard } from "../../src/commands/draft.js";
import { modelAdd } from "../../src/commands/model.js";
import { sandboxNew } from "../../src/commands/sandbox.js";
import { schemaBlock } from "../../src/commands/schema.js";
import { openSpec } from "../../src/commands/template-preview.js";
import { trackBlock } from "../../src/commands/track.js";
import {
	acceptDraft,
	discardDraft,
	listDrafts,
	readDraft,
	stageBlock,
	undoVersion,
} from "../../src/lib/draft.js";
import { designImageFor } from "../../src/lib/fidelity.js";
import { urlCachePath } from "../../src/lib/figma/design-source.js";
import { isInside } from "../../src/lib/inside.js";
import { logger } from "../../src/lib/logger.js";
import { baselineDir } from "../../src/lib/preview/visual.js";
import { findProjectRoot } from "../../src/lib/project.js";
import { writeEnv } from "../../src/lib/scaffold/env.js";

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
	vi.unstubAllGlobals();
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

	it("doesn't clone a sandbox outside the current folder", async () => {
		// No way to GitHub, so nothing is created there should the check be gone.
		const fetched = vi.fn().mockRejectedValue(new Error("no network"));
		vi.stubGlobal("fetch", fetched);
		for (const name of ["PATH", "GH_TOKEN", "GITHUB_TOKEN"]) vi.stubEnv(name, "");
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});
		for (const name of ["../other/site", "site/../../other", "..", "--upload-pack=x"]) {
			await sandboxNew(name, { yes: true });
			expect(error).toHaveBeenLastCalledWith(`"${name}" isn't a repository name.`);
		}
		expect(fetched).not.toHaveBeenCalled();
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

	it.each([".", "..", "", "a/b", "a\\b", "/etc", "-x", ".git", "a.b", "hero\n../x"])(
		"refuses %j",
		async (name) => {
			await expect(discardDraft(site, name)).rejects.toThrow("isn't a block name");
		},
	);

	it("doesn't preview a block outside the project, nor keep its pictures there", async () => {
		write(path.join(base, "other.css"), "");
		await expect(loadBlockForPreview(site, "../../other")).rejects.toThrow("isn't a block name");
		expect(() => baselineDir(site, "../../other")).toThrow("isn't a block name");
	});

	it("takes the names blocks have", async () => {
		for (const name of ["hero", "product-cards", "3d-viewer", "columns_2"])
			expect(await discardDraft(site, name)).toBe(false);
	});
});

describe("a link that leads out of the project", () => {
	it.each(["tmp", "tmp/eds-cli/drafts", "blocks/teaser", "models", "a/new/folder", ".github"])(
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

	it.skipIf(process.platform === "win32")("stops eds when it is a file in the root", () => {
		symlinkSync(path.join(other, "other.js"), path.join(site, ".edsrc.json"));
		expect(() => findProjectRoot(site)).toThrow(".edsrc.json");
	});

	it("stops eds when another link in the project hides it", () => {
		linkDir(other, path.join(site, "lib", "banner"));
		linkDir(path.join(site, "lib"), path.join(site, "blocks", "shared"));
		expect(() => findProjectRoot(site)).toThrow("outside this project");
	});

	it("stops eds that was started in a folder below it", () => {
		linkDir(other, path.join(site, "scripts"));
		expect(() => findProjectRoot(path.join(site, "blocks", "hero"))).toThrow("scripts is a link");
	});

	it("doesn't matter among packages, secrets and editor settings, which eds leaves alone", () => {
		for (const name of ["node_modules/shared", ".claude", ".env.local"])
			linkDir(other, path.join(site, name));
		expect(findProjectRoot(site)).toBe(site);
		linkDir(other, path.join(site, "blocks", "x.git"));
		expect(() => findProjectRoot(site)).toThrow("x.git");
	});

	it("is found in a skipped folder that another link opens", () => {
		linkDir(other, path.join(site, ".claude", "x", "deep"));
		linkDir(path.join(site, ".claude"), path.join(site, ".claude", "x", "circle"));
		expect(findProjectRoot(site)).toBe(site);
		linkDir(path.join(site, ".claude", "x"), path.join(site, "blocks", "banner"));
		expect(() => findProjectRoot(site)).toThrow(path.join(".claude", "x", "deep"));
	});

	it("is found in a skipped folder further down", () => {
		linkDir(other, path.join(site, "packages", "a", ".claude", "x", "deep"));
		linkDir(path.join(site, "packages", "a", ".claude", "x"), path.join(site, "blocks", "banner"));
		expect(() => findProjectRoot(site)).toThrow("leads outside this project");
	});

	it.skipIf(process.platform === "win32")("may lead to a file in a skipped folder", () => {
		write(path.join(site, ".claude", "CLAUDE.md"), "");
		symlinkSync(path.join(site, ".claude", "CLAUDE.md"), path.join(site, "CLAUDE.md"));
		expect(findProjectRoot(site)).toBe(site);
	});

	it("lets a block come from a package", () => {
		write(path.join(site, "node_modules", "pkg", "banner", "banner.js"));
		linkDir(path.join(site, "node_modules", "pkg", "banner"), path.join(site, "blocks", "banner"));
		linkDir(site, path.join(site, "node_modules", "pkg", "banner", "circle"));
		expect(findProjectRoot(site)).toBe(site);
	});

	it.skipIf(process.platform === "win32")("makes no file through a .env that is one", async () => {
		symlinkSync(path.join(other, "made"), path.join(site, ".env"));
		expect((await writeEnv(site)).created).toBe(false);
		expect(readdirSync(other)).toEqual(["other.js"]);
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

describe("a draft.json that came with the repository", () => {
	const draft = (versions: unknown[], name = "hero") =>
		write(
			path.join(site, "tmp", "eds-cli", "drafts", "hero", "draft.json"),
			JSON.stringify({ name, status: "open", source: {}, versions }),
		);
	const good = { version: 1, ok: true, files: [] };
	const bad = { version: "/../../../../../../other", ok: true, files: [] };

	it("can't make undo or accept reach a folder outside the project", async () => {
		mkdirSync(path.join(site, "tmp", "eds-cli", "drafts", "hero", "v1"), { recursive: true });
		draft([good, bad]);
		await expect(undoVersion(site, "hero")).rejects.toThrow("is damaged");
		draft([bad]);
		await expect(acceptDraft(site, "hero")).rejects.toThrow("is damaged");
		expect(readdirSync(other)).toEqual(["other.js"]);
		expect(readdirSync(path.join(site, "blocks", "hero"))).toEqual(["hero.js"]);
	});

	it("can't name another draft", async () => {
		draft([good], "teaser");
		await expect(readDraft(site, "hero")).rejects.toThrow("is damaged");
	});

	it("doesn't hide the other drafts", async () => {
		draft([bad]);
		write(
			path.join(site, "tmp", "eds-cli", "drafts", "teaser", "draft.json"),
			JSON.stringify({ name: "teaser", status: "open", source: {}, versions: [good] }),
		);
		expect((await listDrafts(site)).map((d) => d.name)).toEqual(["teaser"]);
	});
});

describe("a draft's files", () => {
	it("serves a version's own files, not the next folder's", async () => {
		const drafts = path.join(site, "tmp", "eds-cli", "drafts", "hero");
		for (const version of ["v1", "v10"]) write(path.join(drafts, version, "hero.js"), version);
		const { server } = await startBlockFrameServer(site, "hero", path.join(drafts, "v1"), 18_750);
		try {
			const get = async (file: string) => (await fetch(`${server.url}blocks/hero/${file}`)).text();
			expect(await get("hero.js")).toBe("v1");
			expect(await get("..%2Fv10%2Fhero.js")).not.toBe("v10");
			expect(await get("..%2F..%2F..%2F..%2F..%2F..%2Fother%2Fother.js")).not.toBe(JS);
		} finally {
			await server.close();
		}
	});

	it("takes no design picture from outside the project", () => {
		write(path.join(other, "design.png"));
		write(path.join(site, "design.png"));
		const from = (source: object) =>
			designImageFor(site, { name: "hero", status: "open", versions: [], source });
		linkDir(other, path.join(site, "tmp", "eds-cli", "design-cache"));
		const url = "https://acme.com/";
		write(path.join(other, "file__1-2.png"));
		write(path.join(other, path.basename(urlCachePath(site, url), ".json").concat(".png")));
		expect(from({ figma: { fileKey: "file", nodeId: "1-2" } })).toBeNull();
		expect(from({ designRef: url })).toBeNull();
		expect(from({ designRef: "design.png" })).toBe(path.join(site, "design.png"));
		expect(from({ designRef: "../other/design.png" })).toBeNull();
		expect(from({ designRef: path.join(other, "design.png") })).toBeNull();
	});
});

describe("a file named on the command line", () => {
	it("isn't sent to DA or opened as a template from outside the project", async () => {
		write(path.join(other, "page.html"), "<p>private</p>");
		write(path.join(other, "spec.json"), '{"name":"x","title":"X","sections":[]}');
		const fetched = vi.spyOn(globalThis, "fetch");
		const said = vi.spyOn(logger, "error").mockImplementation(() => {});
		await contentPut("/index", { file: "../other/page.html" });
		expect(said).toHaveBeenLastCalledWith(expect.stringContaining("file in the project"));
		expect(await openSpec(path.join(other, "spec.json"))).toBeFalsy();
		expect(said).toHaveBeenLastCalledWith(expect.stringContaining("outside this project"));
		expect(fetched).not.toHaveBeenCalled();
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
