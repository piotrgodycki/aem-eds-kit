import { statSync } from "node:fs";
import path from "node:path";

/**
 * Where a command lives on PATH, like `which` / `where` but without spawning
 * either (Windows has no `which`). On Windows each PATHEXT extension is tried,
 * since npm installs CLIs there as `claude.cmd`.
 */
export function findOnPath(
	name: string,
	env: { path?: string; pathext?: string; platform?: NodeJS.Platform } = {},
	isFile: (file: string) => boolean = (f) => {
		try {
			return statSync(f).isFile();
		} catch {
			return false;
		}
	},
): string | undefined {
	const platform = env.platform ?? process.platform;
	const win = platform === "win32";
	const dirs = (env.path ?? process.env.PATH ?? process.env.Path ?? "")
		.split(win ? ";" : ":")
		.map((dir) => dir.replace(/^"(.*)"$/, "$1"));
	// The bare name comes last: npm puts a shell script called `claude` next to `claude.cmd`.
	const exts = win
		? [
				...(env.pathext ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean),
				"",
			]
		: [""];
	const { join, isAbsolute } = win ? path.win32 : path.posix;
	// A relative entry such as "." is the project itself.
	for (const dir of dirs.filter(isAbsolute))
		for (const ext of exts) {
			const file = join(dir, name + ext.toLowerCase());
			if (isFile(file)) return file;
			if (ext && isFile(join(dir, name + ext))) return join(dir, name + ext);
		}
	return undefined;
}

/**
 * The full path of a command to run. By its bare name, Windows would look in the
 * current folder first, and that is a project someone may have planted a
 * `git.exe` in. Throws when it isn't installed.
 */
export function onPath(name: string): string {
	const file = findOnPath(name);
	if (!file) throw new Error(`${name} isn't installed, or isn't on PATH.`);
	return file;
}
