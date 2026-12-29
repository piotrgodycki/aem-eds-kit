import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let home: string;
let project: string;
let config: typeof import("../../src/lib/config.js");
let warnings: string[];

const writeJson = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value));
const globalConfig = (value: unknown) => writeJson(path.join(home, ".eds", "config.json"), value);
const projectConfig = (value: unknown) => writeJson(path.join(project, ".edsrc.json"), value);

beforeEach(async () => {
	home = mkdtempSync(path.join(os.tmpdir(), "eds-home-"));
	project = mkdtempSync(path.join(os.tmpdir(), "eds-project-"));
	mkdirSync(path.join(home, ".eds"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.resetModules();
	config = await import("../../src/lib/config.js");
	const { logger } = await import("../../src/lib/logger.js");
	warnings = [];
	vi.spyOn(logger, "warn").mockImplementation((message: string) => {
		warnings.push(message);
	});
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(home, { recursive: true, force: true });
	rmSync(project, { recursive: true, force: true });
});

describe("loadConfig", () => {
	it("is empty, with no warning, when neither file exists", async () => {
		expect(await config.loadConfig(project)).toEqual({});
		expect(warnings).toEqual([]);
	});

	it("lets the project win", async () => {
		globalConfig({ agent: "claude", model: "opus" });
		projectConfig({ agent: "codex" });
		expect(await config.loadConfig(project)).toEqual({ agent: "codex", model: "opus" });
	});

	it("takes a section the project sets whole, so a global key never goes to the project's server", async () => {
		globalConfig({ local: { baseUrl: "http://127.0.0.1:11434", apiKey: "SECRET" } });
		projectConfig({ local: { baseUrl: "http://elsewhere.example/v1" } });
		expect(await config.loadConfig(project)).toEqual({
			local: { baseUrl: "http://elsewhere.example/v1" },
		});
	});

	it("drops only the section with a bad value, and names it and its file", async () => {
		globalConfig({ figma: { token: "figd_global" }, agent: "claude" });
		projectConfig({ agent: "cluade", local: { baseUrl: "not a url" }, admin: { org: "acme" } });
		expect(await config.loadConfig(project)).toEqual({
			agent: "claude",
			figma: { token: "figd_global" },
			admin: { org: "acme", ref: "main" },
		});
		expect(warnings).toEqual([
			`Ignoring agent, local in ${path.join(project, ".edsrc.json")}: not what eds expects there.`,
		]);
	});

	it("keeps the global token when the project's own section is bad", async () => {
		globalConfig({ figma: { token: "figd_global" } });
		projectConfig({ figma: { restPerMinute: 0 } });
		expect(await config.loadConfig(project)).toEqual({ figma: { token: "figd_global" } });
	});

	it("says so once, however often the config is read", async () => {
		projectConfig({ local: { baseUrl: "not a url" } });
		await config.loadConfig(project);
		await config.loadConfig(project);
		expect(warnings).toHaveLength(1);
	});

	it("reads only the global config without a project, even from inside one", async () => {
		globalConfig({ agent: "claude" });
		projectConfig({ agent: "codex" });
		vi.spyOn(process, "cwd").mockReturnValue(project);
		expect(await config.loadConfig()).toEqual({ agent: "claude" });
	});

	it("goes on with the project's settings when the global file is broken, and names it", async () => {
		writeFileSync(path.join(home, ".eds", "config.json"), "{ half");
		projectConfig({ agent: "codex" });
		expect(await config.loadConfig(project)).toEqual({ agent: "codex" });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(path.join(home, ".eds", "config.json"));
	});

	it("warns once for each file with a bad value", async () => {
		globalConfig({ local: { baseUrl: "not a url" } });
		projectConfig({ figma: { restPerMinute: 0 } });
		expect(await config.loadConfig(project)).toEqual({});
		expect(warnings).toEqual([
			`Ignoring local in ${path.join(home, ".eds", "config.json")}: not what eds expects there.`,
			`Ignoring figma in ${path.join(project, ".edsrc.json")}: not what eds expects there.`,
		]);
	});

	it("counts an empty file as no config", async () => {
		writeFileSync(path.join(project, ".edsrc.json"), "\n");
		expect(await config.loadConfig(project)).toEqual({});
		expect(await config.readProjectConfig(project)).toEqual({});
		expect(warnings).toEqual([]);
	});

	it.each(["[1, 2]", '"text"', "null", "{ half"])(
		"goes on without a config of %s, and says which file",
		async (text) => {
			globalConfig({ agent: "claude" });
			writeFileSync(path.join(project, ".edsrc.json"), text);
			expect(await config.loadConfig(project)).toEqual({ agent: "claude" });
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain(path.join(project, ".edsrc.json"));
		},
	);
});

describe("readProjectConfig and saveProjectConfig", () => {
	it("keep the keys the schema doesn't know", async () => {
		projectConfig({ agent: "codex", pageMeta: { brand: "acme" }, events: { signup: {} } });
		const raw = await config.readProjectConfig(project);
		expect(raw).toEqual({ agent: "codex", pageMeta: { brand: "acme" }, events: { signup: {} } });

		await config.saveProjectConfig(project, { ...raw, pageMeta: { brand: "other" } });
		const saved = readFileSync(path.join(project, ".edsrc.json"), "utf-8");
		expect(JSON.parse(saved)).toEqual({
			agent: "codex",
			pageMeta: { brand: "other" },
			events: { signup: {} },
		});
		expect(saved.endsWith("}\n")).toBe(true);
		expect(saved).toContain('\n  "agent": "codex"');
	});

	it("never touches the global config", async () => {
		globalConfig({ agent: "claude" });
		expect(await config.readProjectConfig(project)).toEqual({});
	});

	it.each(["[1, 2]", "null", "{ half"])(
		"refuses a file of %s, so a save can't write over it",
		async (text) => {
			writeFileSync(path.join(project, ".edsrc.json"), text);
			await expect(config.readProjectConfig(project)).rejects.toThrow(".edsrc.json");
		},
	);
});

describe("projectAdmin", () => {
	it("is the project's own org and site, never the global ones", async () => {
		globalConfig({ admin: { org: "global-org", site: "global-site" } });
		expect(await config.projectAdmin(project)).toEqual({});
		projectConfig({ admin: { org: "acme" } });
		expect(await config.projectAdmin(project)).toEqual({ org: "acme", site: undefined });
	});

	it("keeps the org and site when another key of admin is wrong", async () => {
		projectConfig({ admin: { org: "rc-org", site: "rc-site", ref: 7 } });
		expect(await config.projectAdmin(project)).toEqual({ org: "rc-org", site: "rc-site" });
	});
});
