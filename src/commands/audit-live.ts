import chalk from "chalk";
import { hostName } from "../lib/cdn.js";
import { fail } from "../lib/command.js";
import { previewUrl } from "../lib/draft-branch.js";
import { events } from "../lib/events.js";
import { checkLivePages, pagesToCheck } from "../lib/live-check.js";
import { logger } from "../lib/logger.js";
import { findProjectRoot } from "../lib/project.js";
import { originRepo, readSitePages } from "../lib/site-pages.js";
import * as ui from "../lib/ui.js";

/** Each page is loaded three times on a slow connection, so a longer list would take many minutes. */
const MAX_PAGES = 8;

/** The main branch's live origin, or the domain given. */
async function liveOrigin(domain?: string): Promise<string | null> {
	if (domain) {
		const host = hostName(domain);
		return host && `https://${host}`;
	}
	const root = findProjectRoot();
	const repo = root && (await originRepo(root));
	return repo ? previewUrl(repo, "main").replace(".aem.page/", ".aem.live") : null;
}

/** `eds audit live [paths...]`: whether the live pages open, their blocks load, and how fast they show. */
export async function auditLive(
	paths: string[],
	options: { domain?: string; blocks?: string[] },
): Promise<void> {
	const origin = await liveOrigin(options.domain);
	if (!origin)
		return fail(
			"No GitHub remote to find the live site from: name it with --domain www.example.com",
		);
	const blocks = options.blocks ?? [];
	const site = blocks.length ? await readSitePages([origin], new Set(blocks)) : { pages: [] };
	const pages = await checkLivePages(origin, pagesToCheck(paths, blocks, site.pages, MAX_PAGES));
	events.emit({ type: "live-check", origin, pages });

	logger.info(ui.heading("Live site", origin));
	for (const p of pages) {
		const mark = p.problems.length ? chalk.red("✗") : chalk.green("✓");
		const time = p.lcp === null ? "" : `, largest element after ${(p.lcp / 1000).toFixed(1)} s`;
		logger.info(`  ${mark} ${p.path} ${chalk.dim(`${p.blocks} blocks${time}`)}`);
		for (const problem of p.problems) logger.info(`      ${problem.detail}`);
	}
	if (pages.some((p) => p.problems.length)) process.exitCode = 1;
}
