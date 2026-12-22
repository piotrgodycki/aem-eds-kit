import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isToolConfig, lintBlock } from "../../src/lib/project-lint.js";

/**
 * A stand-in for the project's stylelint: --fix turns alpha 0.x into a
 * percentage, a plain run fails on `!important`, which --fix can't change.
 */
const FAKE_STYLELINT = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
if (args.includes("--fix")) {
	for (const f of files) fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/, 0\\.(\\d+)\\)/g, ", $1%)"));
	process.exit(0);
}
const bad = files.filter((f) => /!important|, 0\\.\\d+\\)/.test(fs.readFileSync(f, "utf8")));
for (const f of bad) console.log(f + "\\n  1:1  ✖  Unexpected !important  declaration-no-important");
process.exit(bad.length ? 2 : 0);
`;

let root = "";
const dir = () => path.join(root, "blocks", "hero");

describe.skipIf(process.platform === "win32")("the project's own linters on a block", () => {
	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), "eds-lint-"));
		await mkdir(dir(), { recursive: true });
		await mkdir(path.join(root, "node_modules", ".bin"), { recursive: true });
		const bin = path.join(root, "node_modules", ".bin", "stylelint");
		await writeFile(bin, FAKE_STYLELINT);
		await chmod(bin, 0o755);
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("fixes what the linter can fix, and passes", async () => {
		await writeFile(
			path.join(dir(), "hero.css"),
			".hero { color: rgb(0 0 0 / 0.35); background: rgba(0, 0, 0, 0.75); }\n",
		);
		const [r] = await lintBlock(root, dir(), ["hero.css"]);
		expect(r).toMatchObject({ tool: "stylelint", ok: true });
		expect(await readFile(path.join(dir(), "hero.css"), "utf8")).toContain("75%)");
	});

	it("reports what is left after --fix", async () => {
		await writeFile(path.join(dir(), "hero.css"), ".hero { color: red !important; }\n");
		const [r] = await lintBlock(root, dir(), ["hero.css"]);
		expect(r.ok).toBe(false);
		expect(r.output).toMatch(/declaration-no-important/);
	});

	it.each([".stylelintrc.mjs", "stylelint.config.js", "package.json"])(
		"doesn't run on a block that brings its own %s",
		async (config) => {
			await writeFile(path.join(dir(), "hero.css"), ".hero { color: rgb(0 0 0 / 0.35); }\n");
			const results = await lintBlock(root, dir(), ["hero.css", config]);
			expect(results).toMatchObject([{ tool: "linters", ok: false }]);
			expect(results[0].output).toContain(config);
			expect(await readFile(path.join(dir(), "hero.css"), "utf8")).toContain("0.35");
		},
	);

	it("keeps eds's tokens from the linter", async () => {
		await writeFile(
			path.join(root, "node_modules", ".bin", "stylelint"),
			"#!/usr/bin/env node\nconsole.log(process.env.FIGMA_TOKEN ?? 'none');process.exit(1);\n",
		);
		vi.stubEnv("FIGMA_TOKEN", "secret");
		await writeFile(path.join(dir(), "hero.css"), ".hero {}\n");
		const [r] = await lintBlock(root, dir(), ["hero.css"]);
		vi.unstubAllEnvs();
		expect(r.output).toContain("none");
	});

	it("skips a project without the linter", async () => {
		await rm(path.join(root, "node_modules"), { recursive: true });
		await writeFile(path.join(dir(), "hero.css"), ".hero {}\n");
		expect(await lintBlock(root, dir(), ["hero.css"])).toEqual([]);
	});
});

describe("isToolConfig", () => {
	it("names what a linter would load as code, not a block's own files", () => {
		for (const f of [
			".eslintrc.cjs",
			".prettierrc",
			".config",
			"eslint.config.mjs",
			"package.yaml",
		])
			expect(isToolConfig(f)).toBe(true);
		for (const f of [
			"hero.js",
			"hero.css",
			"_hero.json",
			"_hero.preview.html",
			".eds-meta.json",
			".DS_Store",
		])
			expect(isToolConfig(f)).toBe(false);
	});
});
