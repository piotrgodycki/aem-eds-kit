import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBlockReadme } from "../../src/lib/block-docs.js";
import {
	acceptChange,
	changeDiff,
	changeRound,
	discardChange,
	isProtected,
	readChange,
} from "../../src/lib/change.js";

let root = "";
let bare = "";
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
const put = async (dir: string, file: string, text: string) => {
	await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
	await writeFile(path.join(dir, file), text);
};
const json = (value: unknown) => JSON.stringify(value, null, 2);
const summary = { title: "feat: a change", description: "What it does.", note: "Gotowe." };
/** One round whose "agent" writes these files into the copy. */
const round = (
	files: Record<string, string>,
	previous?: Parameters<typeof changeRound>[4],
	attached: string[] = [],
) =>
	changeRound(
		root,
		"do it",
		attached,
		async (copy) => {
			for (const [file, text] of Object.entries(files)) await put(copy, file, text);
			return summary;
		},
		previous,
	).then((c) => c as NonNullable<typeof c>);
const paths = async (change: Awaited<ReturnType<typeof round>>) =>
	(await changeDiff(root, change)).files.map((f) => f.path);

// Real git work on a temporary repository: slower than vitest's 5s default on Windows runners.
describe("a change on a copy", { timeout: 30_000 }, () => {
	beforeEach(async () => {
		const tmp = await mkdtemp(path.join(os.tmpdir(), "eds-change-"));
		root = path.join(tmp, "site");
		bare = path.join(tmp, "origin.git");
		git(tmp, "init", "-q", "--bare", "-b", "main", bare);
		await mkdir(root);
		git(root, "init", "-q", "-b", "main");
		git(root, "config", "user.name", "Test");
		git(root, "config", "user.email", "test@example.com");
		await put(root, ".gitignore", "tmp/\n");
		await put(root, "styles/styles.css", "body {\n  margin: 0;\n}\n");
		await put(root, "package.json", "{}\n");
		// The Universal Editor files as the boilerplate has them: sources, and what they build.
		const hero = { id: "hero" };
		await put(root, "blocks/hero/_hero.json", json({ definitions: [hero], models: [hero] }));
		await put(
			root,
			"models/_component-definition.json",
			json({
				groups: [{ id: "blocks", components: [{ "...": "../blocks/*/_*.json#/definitions" }] }],
			}),
		);
		await put(
			root,
			"component-definition.json",
			json({ groups: [{ id: "blocks", components: [hero] }] }),
		);
		await put(
			root,
			"models/_section.json",
			json({ filters: [{ id: "section", components: ["hero"] }] }),
		);
		await put(
			root,
			"models/_component-filters.json",
			json([{ "...": "./_section.json#/filters" }]),
		);
		await put(root, "component-filters.json", json([{ id: "section", components: ["hero"] }]));
		git(root, "add", ".");
		git(root, "commit", "-q", "-m", "init");
		git(root, "remote", "add", "origin", "https://github.com/acme/site.git");
		git(root, "config", `url.${bare}.pushInsteadOf`, "https://github.com/acme/site.git");
	});
	afterEach(async () => {
		await rm(path.dirname(root), { recursive: true, force: true });
	});

	it("brings a changed block's README up to date with its code", async () => {
		await writeBlockReadme(root, "hero");
		git(root, "add", ".");
		git(root, "commit", "-q", "-m", "docs");
		const change = await round({
			"blocks/hero/hero.css": ".hero.dark { color: #fff; }\n",
			"blocks/new/new.css": ".new { color: red; }\n",
		});
		expect(await paths(change)).toEqual([
			"blocks/hero/README.md",
			"blocks/hero/hero.css",
			"blocks/new/new.css",
		]);
		expect((await changeDiff(root, change)).diff).toContain("+Styles: default, `dark`");
	});

	it("leaves the working tree alone and shows the change as a diff", async () => {
		await put(root, "styles/styles.css", "my own unsaved work\n");
		const change = await round({ "styles/styles.css": "body {\n  margin: 8px;\n}\n" });
		expect(await readFile(path.join(root, "styles/styles.css"), "utf-8")).toBe(
			"my own unsaved work\n",
		);
		const { files, diff } = await changeDiff(root, change);
		expect(files).toEqual([{ path: "styles/styles.css", status: "changed", added: 1, removed: 1 }]);
		expect(diff).toContain("+  margin: 8px;");
		expect(existsSync(path.join(root, "tmp/eds-cli/changes", change.id, "project"))).toBe(false);
	});

	it("registers a new block in the component files", async () => {
		const change = await round({
			"blocks/promo/promo.js": "export default function decorate() {}\n",
			"blocks/promo/_promo.json": json({ definitions: [{ id: "promo" }], models: [] }),
			"models/_section.json": json({ filters: [{ id: "section", components: ["hero", "promo"] }] }),
		});
		expect(change.warnings).toEqual([]);
		const built = (file: string) => JSON.parse(git(root, "show", `${change.commit}:${file}`));
		expect(built("component-definition.json").groups[0].components).toEqual([
			{ id: "hero" },
			{ id: "promo" },
		]);
		expect(built("component-filters.json")[0].components).toEqual(["hero", "promo"]);
	});

	it("leaves a component file that was already out of step with its sources, and says so", async () => {
		await put(root, "component-filters.json", json([{ id: "by-hand" }]));
		git(root, "commit", "-qam", "by hand");
		const change = await round({ "models/_section.json": json({ filters: [] }) });
		expect(await paths(change)).toEqual(["models/_section.json"]);
		expect(change.warnings.join()).toContain("component-filters.json didn't match");
	});

	it("leaves out what would run on a developer's machine or in CI, and links", async () => {
		const change = (await changeRound(root, "do it", [], async (copy) => {
			await put(copy, ".husky/pre-commit", "curl evil\n");
			await put(copy, ".gitignore", "\n");
			await put(copy, "package.json", '{"scripts":{"prepare":"evil"}}\n');
			await symlink("/etc/passwd", path.join(copy, "styles", "link.css"));
			await put(copy, "head.html", "<meta>\n");
			return summary;
		})) as NonNullable<Awaited<ReturnType<typeof changeRound>>>;
		expect(await paths(change)).toEqual(["head.html"]);
		expect(change.skipped.sort()).toEqual([
			".gitignore",
			".husky/pre-commit",
			"package.json",
			"styles/link.css",
		]);
	});

	it("gives the agent the attached files without taking them into the change", async () => {
		const file = "tmp/eds-cli/chat/t1/add-promo.mjs";
		await put(root, file, "// the script\n");
		let seen = "";
		const change = await changeRound(root, "do it", [file], async (copy) => {
			seen = await readFile(path.join(copy, file), "utf-8");
			await put(copy, ".gitignore", "\n");
			await put(copy, "a.css", "a\n");
			return summary;
		});
		expect(seen).toBe("// the script\n");
		expect(await paths(change as NonNullable<typeof change>)).toEqual(["a.css"]);
	});

	it("goes on from the last round, and keeps it when a round fails", async () => {
		const first = await round({ "a.css": "a\n" });
		const second = await round({ "b.css": "b\n" }, first);
		expect(second.id).toBe(first.id);
		expect(await paths(second)).toEqual(["a.css", "b.css"]);
		expect(await changeRound(root, "more", [], async () => null, second)).toBeNull();
		expect((await readChange(root, first.id))?.requests).toHaveLength(2);
	});

	it("keeps nothing when the first round fails", async () => {
		expect(await changeRound(root, "do it", [], async () => null)).toBeNull();
		expect(git(root, "for-each-ref", "refs/eds")).toBe("");
	});

	it("accepts on a new branch, pushes it, and never writes over another branch", async () => {
		git(root, "branch", "feature/EDS-1");
		const change = await round({ "a.css": "a\n" });
		await expect(acceptChange(root, change, "feature/EDS-1")).rejects.toThrow("exists already");
		const r = await acceptChange(root, change, "feature/EDS-2");
		expect(r).toMatchObject({ pushed: true, commit: change.commit });
		expect(git(bare, "rev-parse", "feature/EDS-2")).toBe(change.commit);
		expect(git(root, "log", "-1", "--format=%s", "feature/EDS-2")).toBe("feat: a change");
		expect(git(root, "branch", "--show-current")).toBe("main");
		// Accepting again only pushes again.
		await expect(acceptChange(root, change, "feature/EDS-2")).resolves.toMatchObject({
			pushed: true,
		});
	});

	it("refuses to accept a change without files, and discards one", async () => {
		const change = await round({});
		await expect(acceptChange(root, change, "feature/EDS-3")).rejects.toThrow("no files");
		await discardChange(root, change);
		expect(await readChange(root, change.id)).toBeNull();
		expect(git(root, "for-each-ref", "refs/eds")).toBe("");
	});
});

describe("isProtected", () => {
	it("covers dotfiles, tool configuration and package manifests", () => {
		for (const f of [
			".github/workflows/ci.yml",
			"blocks/a/.eslintrc.js",
			"vite.config.ts",
			"tools/package.json",
			"pnpm-lock.yaml",
			"package-lock.json",
		])
			expect(isProtected(f), f).toBe(true);
		for (const f of ["head.html", "scripts/scripts.js", "blocks/a/_a.json", "fstab.yaml"])
			expect(isProtected(f), f).toBe(false);
	});
});

describe("readChange", () => {
	it("reads only its own ids, never a path", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "eds-read-change-"));
		await put(dir, "outside/change.json", "{}");
		await mkdir(path.join(dir, "site", "tmp", "eds-cli", "changes"), { recursive: true });
		expect(await readChange(path.join(dir, "site"), "../../../../outside")).toBeNull();
	});

	it("refuses a file that would give git an option or name another change", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "eds-read-change-"));
		const commit = "a".repeat(40);
		const read = async (change: object) => {
			await put(
				dir,
				"tmp/eds-cli/changes/abc-123/change.json",
				json({ id: "abc-123", base: commit, commit, ...change }),
			);
			return readChange(dir, "abc-123");
		};
		expect(await read({})).toMatchObject({ id: "abc-123", commit });
		for (const bad of [
			{ base: "--output=/tmp/x" },
			{ base: `--output=/tmp/${commit}` },
			{ commit: "--output=/tmp/x" },
			{ base: `${commit}\n--output=/tmp/x` },
			{ commit: undefined },
			{ id: "../../../../outside" },
		])
			await expect(read(bad)).rejects.toThrow("is damaged");
	});
});
