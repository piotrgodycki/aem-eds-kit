import chalk from "chalk";
import { type ClearedPage, type Clearing, clearCache, pagePath } from "../lib/cache.js";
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
	soft?: boolean;
	all?: boolean;
}

function report(page: ClearedPage, { how, domain }: Clearing): void {
	const what = how === "all" ? "The whole site" : page.path;
	const newest = how === "all" ? "the newest home page" : "the newest";
	if (!page.ok) logger.error(`${what}: ${page.message}`);
	else if (page.served === "different") {
		logger.warn(`${what}: cleared, but ${domain} still differs from the live origin`);
		if (how === "hard")
			logger.info(
				chalk.dim("  Check that push invalidation is set up: eds cdn setup writes the steps."),
			);
	} else if (page.served === "unknown")
		logger.warn(`${what}: cleared, but it couldn't be compared on ${domain}`);
	else logger.success(`${what} cleared${page.served ? `, ${domain} serves ${newest}` : ""}`);
}

/** What the flags ask for, or why they can't be done. */
function clearing(typed: string[], options: CacheClearOptions): Clearing | string {
	const { soft, all } = options;
	if (all && (soft || typed.length))
		return "--all clears the whole site: give it no pages and no --soft";
	if (!all && !typed.length) return "Name the pages to clear, e.g. /products/espresso";
	const paths = new Set<string>();
	for (const one of typed) {
		const path = pagePath(one);
		if (!path) return `${one} isn't one page. Give a path as /products/espresso, or its link`;
		paths.add(path);
	}
	const domain = options.domain === undefined ? undefined : hostName(options.domain);
	if (domain === null || ((soft || all) && !domain))
		return "Name the site's domain: --domain www.example.com";
	if (!domain || !(soft || all)) return { how: "hard", paths: [...paths], domain };
	const key = process.env.EDS_CDN_PURGE_KEY?.trim();
	if (!key) return "Set EDS_CDN_PURGE_KEY to the purge key of Adobe's CDN, from Cloud Manager";
	return all ? { how: "all", domain, key } : { how: "soft", paths: [...paths], domain, key };
}

/** `eds cache clear [paths...]`: published pages out of the caches, for a change that doesn't show yet. */
export async function cacheClear(paths: string[], options: CacheClearOptions): Promise<void> {
	const root = requireProject();
	if (!root) return;
	const what = clearing(paths, options);
	if (typeof what === "string") return fail(what);
	const config = resolveAdminConfig(await loadConfig(root), options);
	if (!config) return;
	const pages = await clearCache(config, what);
	const { how, domain } = what;
	events.emit({ type: "cache-clear", how, ...(domain ? { domain } : {}), pages });
	for (const page of pages) report(page, what);
	if (pages.some((page) => !page.ok)) process.exitCode = 1;
}
