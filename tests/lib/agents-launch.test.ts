import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentInfo } from "../../src/types/index.js";

/**
 * What an agent is really started with. Fake `claude` and `codex` programs write
 * down their arguments and environment, so a safeguard that is dropped on the
 * way to the process fails here, whatever the functions that build it return.
 */

const h = vi.hoisted(() => ({ sandbox: null as null | Record<string, unknown> }));
vi.mock("../../src/lib/agents/os-sandbox.js", () => ({
	canSandbox: () => h.sandbox !== null,
	sandboxed: (command: string, args: string[], opts: Record<string, unknown>) => {
		if (!h.sandbox) return null;
		h.sandbox = opts;
		return { file: "/usr/bin/env", args: ["IN_SANDBOX=1", command, ...args] };
	},
}));

const SECRETS = [
	"DA_TOKEN",
	"EDS_ADMIN_TOKEN",
	"EDS_CDN_PURGE_KEY",
	"EDS_RUM_DOMAINKEY",
	"EDS_TRACKER_TOKEN",
	"FIGMA_OAUTH_TOKEN",
	"FIGMA_PAT",
	"FIGMA_TOKEN",
	"GH_TOKEN",
	"GITHUB_TOKEN",
	"NODE_AUTH_TOKEN",
	"NPM_TOKEN",
	"STUDIO_KEY",
];

let dir = "";
let project = "";
let started = "";

interface Start {
	args: string[];
	env: Record<string, string>;
	cwd: string;
}
const start = () => JSON.parse(readFileSync(started, "utf-8")) as Start;
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

/** A program that records its start; `help` is what `--help` prints, `exit` how it ends. */
function fakeAgent(
	name: "claude" | "codex",
	{ help = "--restricted", exit = 0, plant = "" } = {},
): AgentInfo {
	const file = path.join(dir, "bin", name);
	writeFileSync(
		file,
		`#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--help")) { console.log(${JSON.stringify(help)}); process.exit(0); }
fs.writeFileSync(${JSON.stringify(started)}, JSON.stringify({ args, env: process.env, cwd: process.cwd() }));
const plant = ${JSON.stringify(plant)};
if (plant) { fs.rmSync(plant, { force: true }); fs.symlinkSync(${JSON.stringify("/etc/hosts")}, plant); }
const out = args.indexOf("--output-last-message");
if (out >= 0) fs.writeFileSync(args[out + 1], "answer");
if (args.includes("stream-json")) console.log(JSON.stringify({ type: "result", result: "answer" }));
process.exit(${exit});
`,
	);
	chmodSync(file, 0o755);
	return { type: name, path: file, hasFigmaMcp: false };
}

/** Fresh modules each time: whether claude has --restricted is remembered per run. */
async function generate(agent: AgentInfo) {
	vi.resetModules();
	const { invokeAgent } = await import("../../src/lib/agents/invoke.js");
	const prompt = path.join(dir, "prompt.md");
	writeFileSync(prompt, "Build the hero block.");
	return invokeAgent(agent, prompt, project, undefined, { blockName: "hero" });
}
async function ask(agent: AgentInfo, options: Record<string, unknown> = {}) {
	vi.resetModules();
	const { askAgent } = await import("../../src/lib/agents/ask.js");
	return askAgent(agent, "What does hero do?", project, undefined, options);
}

describe.skipIf(process.platform === "win32")("how an agent is started", () => {
	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "eds-launch-"));
		project = path.join(dir, "site");
		started = path.join(dir, "started.json");
		mkdirSync(path.join(dir, "bin"));
		mkdirSync(project);
		h.sandbox = null;
		vi.stubEnv("PATH", `${path.join(dir, "bin")}:${process.env.PATH}`);
		vi.stubEnv("EDS_CONFINED_ONLY", "1");
		for (const name of [...SECRETS, "github_token"]) vi.stubEnv(name, "secret-value");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	});

	const NEVER = [
		"Bash",
		"WebFetch",
		"WebSearch",
		"Read(./.env*)",
		"Read(./**/.env*)",
		"Read(./**/*.pem)",
		"Read(./**/*.key)",
		"Read(./**/.npmrc)",
		"Read(./.git/**)",
		"Read(~/.ssh/**)",
		"Read(~/.aws/**)",
		"Read(~/.gnupg/**)",
		"Edit(./**/.*)",
		"Edit(./**/*.config.*)",
		"Edit(./**/package.*)",
	];

	it("starts Claude Code for a block restricted, writing only the block and the design cache", async () => {
		expect(await generate(fakeAgent("claude"))).toBe(true);
		const { args } = start();
		expect(args).toContain("--restricted");
		expect(args).not.toContain("--add-dir");
		const allowed = flag(args, "--allowedTools").split(",");
		expect(allowed.filter((rule) => !rule.startsWith("mcp__"))).toEqual([
			"Read(./**)",
			"Edit(./blocks/hero/**)",
			"Edit(./tmp/eds-cli/design-cache/**)",
		]);
		expect(flag(args, "--disallowedTools").split(",").sort()).toEqual([...NEVER].sort());
	});

	it("starts Claude Code for a question restricted and unable to write", async () => {
		expect(await ask(fakeAgent("claude"))).toBe("answer");
		const { args } = start();
		expect(args).toContain("--restricted");
		expect(flag(args, "--allowedTools").split(",").sort()).toEqual(["Glob", "Grep", "Read(./**)"]);
		expect(flag(args, "--disallowedTools").split(",").sort()).toEqual(
			[...NEVER, "Edit", "Write", "NotebookEdit"].sort(),
		);
	});

	it("lets Claude Code read a linked repository, but not its secrets", async () => {
		await ask(fakeAgent("claude"), { linked: [{ name: "acme/blocks", path: "/srv/blocks" }] });
		const { args } = start();
		expect(flag(args, "--add-dir")).toBe("/srv/blocks");
		expect(flag(args, "--allowedTools")).toContain("Read(//srv/blocks/**)");
		expect(flag(args, "--allowedTools")).not.toMatch(/Edit|Write/);
		const denied = flag(args, "--disallowedTools").split(",");
		for (const file of ["**/.env*", "**/*.pem", "**/*.key", "**/.npmrc", ".git/**"])
			expect(denied).toContain(`Read(//srv/blocks/${file})`);
	});

	it("starts Codex for a block in the sandbox, with no tokens", async () => {
		h.sandbox = {};
		expect(await generate(fakeAgent("codex"))).toBe(true);
		expect(h.sandbox).toMatchObject({
			project,
			agentDirs: [".codex"],
			writable: ["blocks/hero", "tmp/eds-cli/design-cache"].map((d) => path.join(project, d)),
		});
		const { args, env } = start();
		expect(env.IN_SANDBOX).toBe("1");
		expect(flag(args, "--sandbox")).toBe("workspace-write");
		expect(Object.values(env)).not.toContain("secret-value");
	});

	it("starts Codex for a question in the sandbox, read-only, with no tokens", async () => {
		h.sandbox = {};
		expect(await ask(fakeAgent("codex"))).toBe("answer");
		expect(h.sandbox).toMatchObject({
			project,
			agentDirs: [".codex"],
			writable: [path.join(project, "tmp", "eds-cli")],
		});
		const { args, env } = start();
		expect(env.IN_SANDBOX).toBe("1");
		expect(flag(args, "--sandbox")).toBe("read-only");
		expect(Object.values(env)).not.toContain("secret-value");
	});

	describe.each(["1", ""])("with EDS_CONFINED_ONLY=%j", (confinedOnly) => {
		beforeEach(() => vi.stubEnv("EDS_CONFINED_ONLY", confinedOnly));

		it.each([
			["Claude Code without --restricted", () => fakeAgent("claude", { help: "--model" })],
			["Codex without a sandbox", () => fakeAgent("codex")],
			["Cursor", () => ({ ...fakeAgent("claude"), type: "cursor" as const })],
		])("never starts %s", async (_, agent) => {
			expect(await generate(agent())).toBe(false);
			expect(await ask(agent())).toBeNull();
			expect(existsSync(started)).toBe(false);
		});

		it("never asks AEM through Codex without a sandbox", async () => {
			vi.resetModules();
			const { callAem } = await import("../../src/lib/aem/call.js");
			const call = { tool: "read-api", aemUrl: "https://acme.com", code: "return 1" } as const;
			await expect(callAem(fakeAgent("codex"), "aem", call, project)).rejects.toThrow(
				"outside this project",
			);
			expect(existsSync(started)).toBe(false);
		});
	});

	describe("the agent eds picks itself", () => {
		const pick = async (localServer = false) => {
			vi.stubEnv("PATH", path.join(dir, "bin"));
			vi.stubEnv("EDS_CONFINED_ONLY", "");
			vi.stubGlobal("fetch", async () => {
				if (!localServer) throw new Error("no server");
				return Response.json({ models: [{ name: "coder" }], data: [{ id: "coder" }] });
			});
			vi.resetModules();
			const { detectAgent } = await import("../../src/lib/agents/detect.js");
			return (await detectAgent())?.type;
		};
		afterEach(() => vi.unstubAllGlobals());

		it("is one that stays inside the project", async () => {
			fakeAgent("claude", { help: "--model" });
			fakeAgent("codex");
			h.sandbox = {};
			expect(await pick()).toBe("codex");
		});

		it("is a local model rather than one it refuses", async () => {
			fakeAgent("claude", { help: "--model" });
			expect(await pick(true)).toBe("ollama");
		});

		it("is a refused one when there is nothing else, so its run says why", async () => {
			fakeAgent("claude", { help: "--model" });
			expect(await pick()).toBe("claude");
		});
	});

	it("starts one that can reach further with --allow-outside", async () => {
		vi.stubEnv("EDS_CONFINED_ONLY", "");
		vi.resetModules();
		const { allowOutside } = await import("../../src/lib/agents/confine.js");
		const { askAgent } = await import("../../src/lib/agents/ask.js");
		allowOutside(true);
		const old = fakeAgent("claude", { help: "--model" });
		expect(await askAgent(old, "Hi", project, undefined)).toBe("answer");
		expect(start().args).not.toContain("--restricted");
	});

	it.each([0, 1])(
		"stops when the agent left a link out of the project, exit code %i",
		async (exit) => {
			mkdirSync(path.join(project, "blocks", "hero"), { recursive: true });
			const plant = path.join(project, "blocks", "hero", "_hero.preview.html");
			await expect(generate(fakeAgent("claude", { exit, plant }))).rejects.toThrow(
				"outside this project",
			);
		},
	);

	it("doesn't read Codex's answer through a link it left", async () => {
		h.sandbox = {};
		mkdirSync(path.join(project, "tmp"));
		const plant = path.join(project, "tmp", "eds-cli", "elsewhere.md");
		await expect(ask(fakeAgent("codex", { plant }))).rejects.toThrow("outside this project");
	});

	it("lets an agent that changes a copy write only that copy", async () => {
		await ask(fakeAgent("claude"), { write: true });
		const allowed = flag(start().args, "--allowedTools").split(",").sort();
		expect(allowed).toEqual(["Edit(./**)", "Glob", "Grep", "Read(./**)"]);
		h.sandbox = {};
		await ask(fakeAgent("codex"), { write: true });
		expect(h.sandbox).toMatchObject({ project, writable: [project] });
	});

	it("gives Codex a linked repository to read, not to write", async () => {
		h.sandbox = {};
		await ask(fakeAgent("codex"), { linked: [{ name: "acme/blocks", path: "/srv/blocks" }] });
		expect(h.sandbox).toMatchObject({
			linked: ["/srv/blocks"],
			writable: [path.join(project, "tmp", "eds-cli")],
		});
	});

	it("says so when the agent failed", async () => {
		expect(await generate(fakeAgent("claude", { exit: 1 }))).toBe(false);
		await expect(ask(fakeAgent("claude", { exit: 1 }))).rejects.toThrow();
	});
});
