import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// findProjectRoot is mocked to a fresh temp dir per test (set in beforeEach).
const h = vi.hoisted(() => ({ root: "" }));
vi.mock("../../src/lib/project.js", () => ({
	findProjectRoot: () => h.root,
}));

import { initProject } from "../../src/commands/init.js";
import { logger } from "../../src/lib/logger.js";

describe("initProject - .env + xwalk.json by default", () => {
	beforeEach(async () => {
		h.root = await mkdtemp(path.join(os.tmpdir(), "eds-init-"));
	});

	afterEach(async () => {
		if (h.root && existsSync(h.root)) await rm(h.root, { recursive: true, force: true });
		h.root = "";
		process.exitCode = undefined;
	});

	it("writes .env (gitignored) and xwalk.json by default for a UE project", async () => {
		await initProject({ name: "test-site", authoring: "ue", ci: false, yes: true });

		const envFile = path.join(h.root, ".env");
		expect(existsSync(envFile)).toBe(true);
		const env = await readFile(envFile, "utf-8");
		expect(env).toContain("AEM_OPEN=/");
		expect(env).toContain("AEM_PORT=3007");
		expect(env).toContain("AEM_PAGES_URL=");

		// .env is gitignored.
		const gitignore = await readFile(path.join(h.root, ".gitignore"), "utf-8");
		expect(gitignore.split(/\r?\n/)).toContain(".env");

		// xwalk.json carries the multi-field config.
		const xwalkFile = path.join(h.root, "xwalk.json");
		expect(existsSync(xwalkFile)).toBe(true);
		expect(JSON.parse(await readFile(xwalkFile, "utf-8"))).toEqual({
			public: { xwalk: { "multi-field": { enabled: true } } },
		});
	});

	it("writes paths.json for a UE project that has none", async () => {
		await initProject({ name: "test-site", authoring: "ue", ci: false, yes: true });

		expect(JSON.parse(await readFile(path.join(h.root, "paths.json"), "utf-8"))).toEqual({
			mappings: ["/content/test-site/:/"],
			includes: ["/content/test-site/"],
		});
	});

	it("leaves the project's own paths.json as it is", async () => {
		const own = `${JSON.stringify({ mappings: ["/content/live/:/", "/content/live/de/:/de/"] })}\n`;
		await writeFile(path.join(h.root, "paths.json"), own);

		const said: string[] = [];
		vi.spyOn(logger, "info").mockImplementation((m) => void said.push(String(m)));
		await initProject({ name: "test-site", authoring: "ue", ci: false, yes: true });
		vi.restoreAllMocks();

		expect(await readFile(path.join(h.root, "paths.json"), "utf-8")).toBe(own);
		expect(said.some((line) => /paths\.json\s+exists, skipped/.test(line))).toBe(true);
	});

	it("honours --no-env / --no-xwalk", async () => {
		await initProject({
			name: "test-site",
			authoring: "ue",
			ci: false,
			env: false,
			xwalk: false,
			yes: true,
		});

		expect(existsSync(path.join(h.root, ".env"))).toBe(false);
		expect(existsSync(path.join(h.root, "xwalk.json"))).toBe(false);
	});

	it("does not write xwalk.json for a non-UE project, but still writes .env", async () => {
		await initProject({
			name: "test-site",
			authoring: "da",
			mountpoint: "https://content.da.live/acme/test-site/",
			ci: false,
			yes: true,
		});

		expect(existsSync(path.join(h.root, "xwalk.json"))).toBe(false);
		expect(existsSync(path.join(h.root, ".env"))).toBe(true);
	});

	it("never overwrites an existing .env", async () => {
		const envFile = path.join(h.root, ".env");
		const { writeFile } = await import("node:fs/promises");
		await writeFile(envFile, "AEM_PORT=9999\n");

		await initProject({ name: "test-site", authoring: "ue", ci: false, yes: true });

		expect(await readFile(envFile, "utf-8")).toBe("AEM_PORT=9999\n");
	});

	it("--yes without --name uses the folder, not the boilerplate's package name", async () => {
		const { writeFile } = await import("node:fs/promises");
		await writeFile(
			path.join(h.root, "package.json"),
			`${JSON.stringify({ name: "@adobe/aem-boilerplate" })}\n`,
		);

		await initProject({ authoring: "ue", ci: false, yes: true });

		const pkg = JSON.parse(await readFile(path.join(h.root, "package.json"), "utf-8"));
		expect(pkg.name).toBe(path.basename(h.root).toLowerCase());
	});

	it("--yes without --authoring detects Universal Editor from a crosswalk fstab", async () => {
		const { writeFile } = await import("node:fs/promises");
		await writeFile(
			path.join(h.root, "fstab.yaml"),
			'mountpoints:\n  /:\n    url: "https://author-p1-e2.adobeaemcloud.com/bin/franklin.delivery/acme/site/main"\n    type: "markup"\n',
		);

		await initProject({ name: "test-site", ci: false, yes: true });

		expect(process.exitCode).toBeUndefined();
		expect(existsSync(path.join(h.root, "xwalk.json"))).toBe(true);
		expect(existsSync(path.join(h.root, "paths.json"))).toBe(true);
	});

	it("--yes without --authoring detects DA and keeps its fstab", async () => {
		const { writeFile } = await import("node:fs/promises");
		const fstab = "mountpoints:\n  /: https://content.da.live/acme/site/\n";
		await writeFile(path.join(h.root, "fstab.yaml"), fstab);

		await initProject({ name: "test-site", ci: false, yes: true });

		expect(process.exitCode).toBeUndefined();
		expect(await readFile(path.join(h.root, "fstab.yaml"), "utf-8")).toBe(fstab);
		expect(existsSync(path.join(h.root, "xwalk.json"))).toBe(false);
		expect(existsSync(path.join(h.root, ".env"))).toBe(true);
	});

	it("--yes stops with exit 1 when the authoring model can't be detected", async () => {
		await initProject({ name: "test-site", ci: false, yes: true });

		expect(process.exitCode).toBe(1);
		expect(existsSync(path.join(h.root, ".env"))).toBe(false);
	});
});
