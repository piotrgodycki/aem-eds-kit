import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auditRoute = vi.fn();
vi.mock("../../src/lib/preview/content-check.js", () => ({ auditRoute }));

import { draftCheck } from "../../src/commands/draft.js";
import { events } from "../../src/lib/events.js";

/** Fails on `!important`, and would rewrite the file if it were asked to --fix. */
const FAKE_STYLELINT = `#!/usr/bin/env node
const fs = require("node:fs");
const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (process.argv.includes("--fix")) for (const f of files) fs.writeFileSync(f, "fixed");
const bad = files.filter((f) => fs.readFileSync(f, "utf8").includes("!important"));
for (const f of bad) console.log(f + ": Unexpected !important");
process.exit(bad.length ? 2 : 0);
`;

const LIVE = ".hero { color: green; }\n";
let root = "";

async function draftWith(css: string) {
	const version = path.join(root, "tmp/eds-cli/drafts/hero/v1");
	await mkdir(version, { recursive: true });
	await writeFile(path.join(version, "hero.css"), css);
	await writeFile(
		path.join(version, "..", "draft.json"),
		JSON.stringify({
			name: "hero",
			status: "accepted",
			source: {},
			versions: [{ version: 1, createdAt: "2026-12-27T00:00:00Z", ok: true, files: ["hero.css"] }],
			accepted: { version: 1, at: "2026-12-27T00:00:00Z" },
		}),
	);
	return path.join(version, "hero.css");
}

describe.skipIf(process.platform === "win32")("eds draft check", () => {
	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), "eds-draft-check-"));
		await writeFile(path.join(root, "fstab.yaml"), "mountpoints:\n");
		await writeFile(path.join(root, "head.html"), "");
		await mkdir(path.join(root, "blocks/hero"), { recursive: true });
		await writeFile(path.join(root, "blocks/hero/hero.css"), LIVE);
		await mkdir(path.join(root, "node_modules/.bin"), { recursive: true });
		const bin = path.join(root, "node_modules/.bin/stylelint");
		await writeFile(bin, FAKE_STYLELINT);
		await chmod(bin, 0o755);
		vi.spyOn(process, "cwd").mockReturnValue(root);
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		process.exitCode = undefined;
		await rm(root, { recursive: true, force: true });
	});

	it("reports the problems and leaves the version and blocks/ as they were", async () => {
		const css = ".hero { color: red !important; }\n";
		const file = await draftWith(css);
		const finding = { level: "warn", rule: "img-alt", detail: "<img> without alt" };
		auditRoute.mockResolvedValue([finding]);
		const emit = vi.spyOn(events, "emit");

		await draftCheck("hero", { port: "8941" });

		expect(emit).toHaveBeenCalledWith({
			type: "draft-check",
			name: "hero",
			version: 1,
			findings: [finding],
			lint: [
				{ tool: "stylelint", ok: false, output: "blocks/hero/hero.css: Unexpected !important" },
			],
		});
		expect(process.exitCode).toBe(1);
		expect(await readFile(file, "utf-8")).toBe(css);
		expect(await readFile(path.join(root, "blocks/hero/hero.css"), "utf-8")).toBe(LIVE);
	});

	it("passes a clean version", async () => {
		await draftWith(".hero { color: red; }\n");
		auditRoute.mockResolvedValue([]);
		await draftCheck("hero", { port: "8942" });
		expect(process.exitCode).toBeUndefined();
	});
});
