import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
// The sandbox exists only on macOS and Linux, so its paths are always POSIX.
import { posix as path } from "node:path";

/**
 * An OS sandbox for agents that have no confinement of their own (Codex): the
 * agent reads the project, its own settings folder and the system, but not the
 * project's secrets or the rest of the user's home, and writes only the project
 * folders it is given, its settings folder and temporary files.
 * macOS uses its built-in `sandbox-exec`, Linux bubblewrap (`bwrap`); Windows has
 * no equivalent, so there is no sandbox.
 */

interface SandboxOptions {
	/** The project folder: readable, and writable only where `writable` says. */
	project: string;
	/** Other repositories the agent may read, never write (see linked.ts). */
	linked?: string[];
	/** Existing folders in the project the agent may write. */
	writable: string[];
	/** Folders under home the agent needs for its sign-in and settings, e.g. `.codex`. */
	agentDirs: string[];
	/** The agent's executable, so its install folder stays readable if it lives in home. */
	binary?: string;
	home?: string;
	platform?: NodeJS.Platform;
	exists?: (file: string) => boolean;
}

interface SandboxedCommand {
	file: string;
	args: string[];
}

const BWRAP_PATHS = ["/usr/bin/bwrap", "/usr/local/bin/bwrap", "/bin/bwrap"];

/** Whether this machine can sandbox an agent. */
export function canSandbox(
	platform: NodeJS.Platform = process.platform,
	exists: (file: string) => boolean = existsSync,
): boolean {
	if (platform === "darwin") return exists("/usr/bin/sandbox-exec");
	if (platform === "linux") return BWRAP_PATHS.some(exists);
	return false;
}

/** `command args` run inside the sandbox, or null where the OS has none. */
export function sandboxed(
	command: string,
	args: string[],
	opts: SandboxOptions,
): SandboxedCommand | null {
	const platform = opts.platform ?? process.platform;
	const exists = opts.exists ?? existsSync;
	if (!canSandbox(platform, exists)) return null;
	// Sandboxes match real paths (on macOS /var is /private/var), so resolve links first.
	const home = real(opts.home ?? homedir());
	const project = real(opts.project);
	const linked = (opts.linked ?? []).map(real);
	const writable = opts.writable.map(real);
	const agentDirs = opts.agentDirs.map((d) => path.join(home, d));
	const readable = toolDirs(home, [opts.binary, process.execPath]);
	const secrets = findSecrets([project, ...linked]);
	if (platform === "darwin")
		return {
			file: "/usr/bin/sandbox-exec",
			args: [
				"-p",
				macProfile({ home, project, linked, writable, agentDirs, readable, secrets }),
				command,
				...args,
			],
		};
	const bwrap = BWRAP_PATHS.find(exists) as string;
	return {
		file: bwrap,
		args: [
			"--ro-bind",
			"/",
			"/",
			"--dev-bind",
			"/dev",
			"/dev",
			// Other disks (on WSL the Windows one) and other programs' temporary files.
			...["/mnt", "/media", "/tmp"].filter(exists).flatMap((d) => ["--tmpfs", d]),
			"--setenv",
			"TMPDIR",
			"/tmp",
			// An empty home, then only what the agent needs is put back.
			"--tmpfs",
			home,
			...agentDirs.filter(exists).flatMap((d) => ["--bind", d, d]),
			...readable.filter(exists).flatMap((d) => ["--ro-bind", d, d]),
			...linked.flatMap((d) => ["--ro-bind", d, d]),
			// The project after the other folders, since it may be inside one of them.
			"--ro-bind",
			project,
			project,
			...writable.filter(exists).flatMap((d) => ["--bind", d, d]),
			// Last, so a writable folder doesn't bring them back.
			...secrets.files.flatMap((f) => ["--ro-bind", "/dev/null", f]),
			...secrets.dirs.flatMap((d) => ["--tmpfs", d]),
			"--chdir",
			opts.project,
			"--die-with-parent",
			"--",
			command,
			...args,
		],
	};
}

function real(file: string): string {
	try {
		return realpathSync(file);
	} catch {
		return file;
	}
}

interface Secrets {
	files: string[];
	dirs: string[];
}

/** The files NEVER_FOR_CLAUDE (invoke.ts) keeps from Claude Code, by name. */
const SECRET_NAME = /^(\.env.*|.+\.(pem|key)|\.npmrc)$/;

/**
 * The secrets in these folders: `.env` files, keys and `.git`, whose config can
 * hold a token. `node_modules` is skipped: its packages are public, and large.
 */
function findSecrets(roots: string[]): Secrets {
	const found = { files: new Set<string>(), dirs: new Set<string>() };
	const add = (file: string) => {
		// A link is hidden by what it points to. One that leaves these folders is left
		// alone: home is hidden already, and a sandbox can't cover a missing file.
		const target = real(file);
		if (!roots.some((root) => target.startsWith(`${root}/`))) return;
		const stat = statSync(target, { throwIfNoEntry: false });
		if (stat) (stat.isDirectory() ? found.dirs : found.files).add(target);
	};
	const walk = (dir: string) => {
		for (const entry of entriesOf(dir)) {
			const file = path.join(dir, entry.name);
			if (SECRET_NAME.test(entry.name)) add(file);
			else if (!entry.isDirectory() || entry.name === "node_modules") continue;
			else if (entry.name === ".git") add(file);
			else walk(file);
		}
	};
	for (const root of roots) walk(root);
	return { files: [...found.files], dirs: [...found.dirs] };
}

/** What is in a folder, or nothing when this user can't read it: then the agent can't either. */
function entriesOf(dir: string) {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}

/** Home folders many programs share, so a tool's own folder is one of those below them. */
const SHARED_DIRS = new Set([
	".cache",
	".config",
	".local",
	".local/share",
	"Library",
	"Library/Application Support",
	"Library/Caches",
]);

/**
 * The home folders that hold the agent and Node (`~/.nvm`, `~/Library/pnpm`), so
 * a CLI installed in home still starts. Never a folder that also holds the
 * user's own files, such as `~/Library` or `~/Documents`.
 */
function toolDirs(home: string, files: Array<string | undefined>): string[] {
	const dirs = new Set<string>();
	// The command may be a link, and both ends have to be readable.
	for (const file of files.flatMap((f) => (f ? [f, real(f)] : []))) {
		const rel = path.relative(home, file);
		if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
		const parts = rel.split(path.sep);
		let depth = parts[0].startsWith(".") ? 1 : 2;
		while (SHARED_DIRS.has(parts.slice(0, depth).join("/"))) depth++;
		dirs.add(path.join(home, ...parts.slice(0, depth)));
	}
	return [...dirs];
}

/**
 * A sandbox-exec profile: the agent may not read the users' homes and other
 * volumes, nor write anywhere but in temporary folders, with these folders as the
 * exceptions. The project's secrets stay visible by name only.
 */
function macProfile(dirs: {
	home: string;
	project: string;
	linked: string[];
	writable: string[];
	agentDirs: string[];
	readable: string[];
	secrets: Secrets;
}): string {
	const { home, project, linked, writable, agentDirs, readable, secrets } = dirs;
	const q = (p: string) => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
	const subpaths = (list: string[]) => list.map((p) => `(subpath ${q(p)})`).join(" ");
	// Resolving a path stats every folder on the way, so those stay visible (names only).
	const ancestors = new Set<string>();
	for (const dir of [project, ...linked, ...agentDirs, ...readable])
		for (let d = path.dirname(dir); d !== path.dirname(d); d = path.dirname(d)) ancestors.add(d);
	const literals = [...ancestors].map((d) => `(literal ${q(d)})`).join(" ");
	const hidden = [...secrets.files, ...secrets.dirs];
	return [
		"(version 1)",
		"(allow default)",
		"(deny file-write*)",
		`(allow file-write* ${subpaths(["/dev", "/private/tmp", "/private/var/folders"])})`,
		`(deny file-read* file-write* ${subpaths([home, "/Users", "/Volumes"])})`,
		...(literals ? [`(allow file-read-metadata ${literals})`] : []),
		...(readable.length ? [`(allow file-read* ${subpaths(readable)})`] : []),
		...(agentDirs.length ? [`(allow file-read* file-write* ${subpaths(agentDirs)})`] : []),
		// The last matching rule wins, so the project's writable folders come after it.
		`(allow file-read* ${subpaths([project, ...linked])})`,
		`(deny file-write* ${subpaths([project, ...linked])})`,
		...(writable.length ? [`(allow file-write* ${subpaths(writable)})`] : []),
		...(hidden.length ? [`(deny file-read-data file-write* ${subpaths(hidden)})`] : []),
	].join("\n");
}
