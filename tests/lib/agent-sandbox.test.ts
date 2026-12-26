import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canSandbox, sandboxed } from "../../src/lib/agents/os-sandbox.js";

const has =
	(...files: string[]) =>
	(f: string) =>
		files.includes(f);

describe("agent sandbox", () => {
	it("is there on macOS and on Linux with bubblewrap, not on Windows", () => {
		expect(canSandbox("darwin", has("/usr/bin/sandbox-exec"))).toBe(true);
		expect(canSandbox("linux", has("/usr/bin/bwrap"))).toBe(true);
		expect(canSandbox("linux", has())).toBe(false);
		expect(canSandbox("win32", () => true)).toBe(false);
		expect(
			sandboxed("codex", [], { project: "/p", writable: [], agentDirs: [], platform: "win32" }),
		).toBeNull();
	});

	it("hides home on macOS except the project and the agent's folder", () => {
		const run = sandboxed("codex", ["exec"], {
			project: "/Users/me/site",
			writable: ["/Users/me/site/blocks/hero"],
			agentDirs: [".codex"],
			home: "/Users/me",
			platform: "darwin",
			exists: () => true,
		});
		expect(run?.file).toBe("/usr/bin/sandbox-exec");
		const profile = run?.args[1] ?? "";
		expect(profile).toContain('(deny file-read* file-write* (subpath "/Users/me")');
		expect(profile).toContain('(allow file-read* file-write* (subpath "/Users/me/.codex"))');
		expect(profile.indexOf('(deny file-write* (subpath "/Users/me/site"))')).toBeGreaterThan(0);
		expect(profile.trimEnd()).toMatch(
			/\(allow file-write\* \(subpath "\/Users\/me\/site\/blocks\/hero"\)\)$/,
		);
		expect(run?.args.slice(2)).toEqual(["codex", "exec"]);
	});

	it("replaces home with an empty one on Linux, then binds the project back", () => {
		const run = sandboxed("codex", ["exec"], {
			project: "/home/me/site",
			writable: ["/home/me/site/blocks/hero"],
			agentDirs: [".codex"],
			home: "/home/me",
			platform: "linux",
			exists: () => true,
		});
		expect(run?.args).toEqual(
			expect.arrayContaining(["--tmpfs", "/home/me", "--ro-bind", "/home/me/site"]),
		);
		expect(run?.args.join(" ")).toContain(
			"--bind /home/me/site/blocks/hero /home/me/site/blocks/hero --chdir",
		);
		expect(run?.args.slice(-3)).toEqual(["--", "codex", "exec"]);
	});

	// The real thing, where this machine has a sandbox: macOS CI, Linux with bwrap.
	const root = mkdtempSync(path.join(tmpdir(), "eds-sandbox-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	it.runIf(canSandbox())("lets the agent write only the folders it is given", () => {
		const home = path.join(root, "home2");
		const project = path.join(home, "site");
		const writable = [path.join(project, "blocks", "hero")];
		mkdirSync(writable[0], { recursive: true });
		mkdirSync(path.join(project, "node_modules"));
		const touch = (file: string) => {
			const run = sandboxed("/usr/bin/touch", [file], { project, writable, agentDirs: [], home });
			if (!run) throw new Error("no sandbox");
			try {
				execFileSync(run.file, run.args, { stdio: "pipe" });
			} catch {}
			return existsSync(file);
		};
		expect(touch(path.join(writable[0], "hero.js"))).toBe(true);
		expect(touch(path.join(project, "node_modules", "eslint"))).toBe(false);
	});

	it.runIf(canSandbox())("lets the agent read a linked repository, not write it", () => {
		const home = path.join(root, "home3");
		const project = path.join(home, "site");
		const linked = path.join(home, "blocks");
		mkdirSync(project, { recursive: true });
		mkdirSync(linked);
		writeFileSync(path.join(linked, "hero.js"), "hero");
		const run = (command: string, file: string) => {
			const r = sandboxed(command, [file], {
				project,
				linked: [linked],
				writable: [],
				agentDirs: [],
				home,
			});
			if (!r) throw new Error("no sandbox");
			try {
				return execFileSync(r.file, r.args, { encoding: "utf-8", stdio: "pipe" });
			} catch {
				return "denied";
			}
		};
		expect(run("/bin/cat", path.join(linked, "hero.js"))).toBe("hero");
		expect(run("/usr/bin/touch", path.join(linked, "new.js"))).toBe("denied");
	});

	/** A project and a linked repository, each with the same secrets in it. */
	const withSecrets = (name: string) => {
		const home = path.join(root, name);
		const [project, linked] = ["site", "service"].map((repo) => path.join(home, repo));
		const secrets = [".env", "api/.env.local", "certs/tls.pem", "certs/tls.key", ".npmrc"];
		for (const repo of [project, linked]) {
			for (const dir of ["api", "certs", ".git", "config", "node_modules/tls"])
				mkdirSync(path.join(repo, dir), { recursive: true });
			for (const file of [...secrets, ".git/config", "config/prod", "node_modules/tls/ca.pem"])
				writeFileSync(path.join(repo, file), "secret");
			writeFileSync(path.join(repo, "env.js"), "code");
			// A link to a file in the project, and one to nowhere.
			symlinkSync("../config/prod", path.join(repo, "api", ".env"));
			symlinkSync("gone", path.join(repo, ".env.gone"));
		}
		return { home, project, linked, secrets: [...secrets, ".git/config", "config/prod"] };
	};

	it.skipIf(process.platform === "win32")("names the secrets to hide on macOS and Linux", () => {
		const { home, project, linked } = withSecrets("home4");
		const args = (platform: NodeJS.Platform) =>
			sandboxed("codex", ["exec"], {
				project,
				linked: [linked],
				writable: [project],
				agentDirs: [],
				home,
				platform,
				exists: () => true,
			})?.args ?? [];
		const linux = args("linux").join(" ");
		const denied = args("darwin")[1].split("\n").at(-1) ?? "";
		expect(denied).toMatch(/^\(deny file-read-data file-write\* /);
		for (const repo of [project, linked].map((dir) => realpathSync(dir))) {
			for (const file of [".env", "api/.env.local", "certs/tls.key", "config/prod"]) {
				expect(linux).toContain(`--ro-bind /dev/null ${repo}/${file}`);
				expect(denied).toContain(`(subpath "${repo}/${file}")`);
			}
			expect(linux).toContain(`--tmpfs ${repo}/.git`);
			expect(denied).toContain(`(subpath "${repo}/.git")`);
		}
		expect(linux + denied).not.toMatch(/node_modules|\.env\.gone|env\.js/);
	});

	it.runIf(canSandbox())("keeps .env files, keys and .git from the agent", () => {
		const { home, project, linked, secrets } = withSecrets("home5");
		const read = (file: string) => {
			const run = sandboxed("/bin/cat", [file], {
				project,
				linked: [linked],
				writable: [project],
				agentDirs: [],
				home,
			});
			if (!run) throw new Error("no sandbox");
			try {
				return execFileSync(run.file, run.args, { encoding: "utf-8", stdio: "pipe" });
			} catch {
				return "";
			}
		};
		for (const repo of [project, linked]) {
			for (const file of [...secrets, "api/.env"]) expect(read(path.join(repo, file))).toBe("");
			expect(read(path.join(repo, "env.js"))).toBe("code");
		}
	});

	it.runIf(canSandbox())("lets the agent read the project and nothing else in home", () => {
		const home = path.join(root, "home");
		const project = path.join(home, "site");
		mkdirSync(project, { recursive: true });
		writeFileSync(path.join(project, "inside.txt"), "inside");
		writeFileSync(path.join(home, "secret.txt"), "secret");
		const cat = (file: string) => {
			const run = sandboxed("/bin/cat", [file], {
				project,
				writable: [],
				agentDirs: [],
				home,
			});
			if (!run) throw new Error("no sandbox");
			try {
				return execFileSync(run.file, run.args, { encoding: "utf-8", stdio: "pipe" });
			} catch {
				return "denied";
			}
		};
		expect(cat(path.join(project, "inside.txt"))).toBe("inside");
		expect(cat(path.join(home, "secret.txt"))).toBe("denied");
	});
});
