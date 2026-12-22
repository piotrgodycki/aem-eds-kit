import { onPath } from "./on-path.js";

/** A git command's output in the project, or null when it fails or prints nothing. */
export async function git(root: string, args: string[]): Promise<string | null> {
	const { execa } = await import("execa");
	try {
		return (await execa(onPath("git"), args, { cwd: root })).stdout.trim() || null;
	} catch {
		return null;
	}
}

/** The URL of the project's origin remote, or null without one. */
export const originUrl = (root: string) => git(root, ["remote", "get-url", "origin"]);
