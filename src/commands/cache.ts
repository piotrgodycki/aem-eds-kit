import chalk from "chalk";
import { type ClearedPage, clearPages, pagePath } from "../lib/cache.js";
import { hostName } from "../lib/cdn.js";
import { fail, requireProject } from "../lib/command.js";
import { loadConfig } from "../lib/config.js";
import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { resolveAdminConfig } from "./preview.js";

interface CacheClearOptions {
	org?: string;
	site?: string;
	ref?: string;
	domain?: string;
}

function report(page: ClearedPage, domain: string | undefined): void {
	if (!page.ok) logger.error(`${page.path}: ${page.message}`);
	else if (page.served === "different") {
		logger.warn(`${page.path}: cleared, but ${domain} still differs from the live origin`);
		logger.info(
			chalk.dim("  Check that push invalidation is set up: eds cdn setup writes the steps."),
		);
	} else if (page.served === "unknown")
		logger.warn(`${page.path}: cleared, but it couldn't be compared on ${domain}`);
	else logger.success(`${page.path} cleared${page.served ? `, ${domain} serves the newest` : ""}`);
}

/** `eds cache clear <paths...>`: published pages out of the caches, for a change that doesn't show yet. */
export async function cacheClear(paths: string[], options: CacheClearOptions): Promise<void> {
	const root = requireProject();
	if (!root) return;
	const pages = new Set<string>();
	for (const typed of paths) {
		const page = pagePath(typed);
		if (!page) return fail(`${typed} isn't one page's path. Give it as /products/espresso`);
		pages.add(page);
	}
	const domain = options.domain === undefined ? undefined : hostName(options.domain);
	if (domain === null) return fail("Name the site's domain: --domain www.example.com");
	const config = resolveAdminConfig(await loadConfig(root), options);
	if (!config) return;
	const cleared = await clearPages(config, [...pages], domain);
	events.emit({ type: "cache-clear", ...(domain ? { domain } : {}), pages: cleared });
	for (const page of cleared) report(page, domain);
	if (cleared.some((page) => !page.ok)) process.exitCode = 1;
}
