import { githubRepo } from "../lib/draft-branch.js";
import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { findProjectRoot } from "../lib/project.js";
import { assess, fetchBranchRules, readCodeOwners } from "../lib/repo-rules.js";
import { getToken } from "../lib/sandbox/auth.js";
import { git } from "../lib/site-pages.js";
import * as ui from "../lib/ui.js";

/** `eds repo check`: who can change the default branch, and who must approve. */
export async function repoCheck(): Promise<void> {
	const root = findProjectRoot();
	if (!root) {
		logger.error("Not inside an EDS project (no EDS project markers found).");
		process.exitCode = 1;
		return;
	}
	const remote = githubRepo((await git(root, ["remote", "get-url", "origin"])) ?? "");
	if (!remote) {
		logger.error("The project's origin isn't a GitHub repository.");
		process.exitCode = 1;
		return;
	}
	const { branch, rules } = await fetchBranchRules(remote.owner, remote.repo, await getToken());
	const checks = assess(branch, rules, await readCodeOwners(root));
	const repo = `${remote.owner}/${remote.repo}`;
	events.emit({ type: "repo-check", repo, branch, checks });

	logger.info(ui.heading("Who can merge", `${repo}, ${branch}`));
	const width = ui.columnWidth(checks.map((c) => c.name));
	for (const c of checks) logger.info(ui.statusLine(c.status, c.name, c.message, width));
	const count = (s: string) => checks.filter((c) => c.status === s).length;
	logger.info("");
	logger.info(
		ui.box([ui.summary({ pass: count("pass"), warn: count("warn"), fail: count("fail") })]),
	);
	if (count("fail") > 0) process.exitCode = 1;
}
