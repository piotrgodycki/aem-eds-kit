import { readFile } from "node:fs/promises";
import chalk from "chalk";
import { hostName } from "../lib/cdn.js";
import { fail } from "../lib/command.js";
import { previewUrl } from "../lib/draft-branch.js";
import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { findProjectRoot } from "../lib/project.js";
import { type AuditedAddress, auditSite } from "../lib/site-audit.js";
import { originRepo } from "../lib/site-pages.js";
import * as ui from "../lib/ui.js";

const MAX_LIMIT = 10_000;
/** A tool shows progress as a number, so a line for each address would only be noise. */
const PROGRESS_EVERY = 10;

interface AuditSiteOptions {
	domain?: string;
	alias?: string[];
	pages?: string;
	old?: string;
	limit: string;
}

/** The host to audit: the one named, else the main branch's preview. */
async function auditedHost(domain?: string): Promise<string | null> {
	if (domain) return hostName(domain);
	const root = findProjectRoot();
	const repo = root && (await originRepo(root));
	return repo ? new URL(previewUrl(repo, "main")).host : null;
}

async function pathsIn(file: string | undefined): Promise<string[] | null> {
	if (!file) return [];
	try {
		const pages: unknown = JSON.parse(await readFile(file, "utf-8"));
		return Array.isArray(pages) && pages.every((p) => typeof p === "string" && p.startsWith("/"))
			? pages
			: null;
	} catch {
		return null;
	}
}

/** `eds audit site`: statuses, SEO tags and the sitemap of a whole site, in one crawl that only reads. */
export async function auditSiteCommand(options: AuditSiteOptions): Promise<void> {
	const host = await auditedHost(options.domain);
	if (!host)
		return fail("No GitHub remote to find the site from: name it with --domain www.example.com");
	const limit = Number(options.limit);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
		return fail(`--limit is a number from 1 to ${MAX_LIMIT}.`);
	const hosts = (options.alias ?? []).map((alias) => hostName(alias));
	if (hosts.includes(null)) return fail("--alias takes hosts, e.g. www.example.com");
	const notPaths = (file?: string) =>
		fail(`${file} isn't a JSON list of paths, e.g. ["/", "/blog"].`);
	const pages = await pathsIn(options.pages);
	if (!pages) return notPaths(options.pages);
	const old = await pathsIn(options.old);
	if (!old) return notPaths(options.old);

	const audit = await auditSite(`https://${host}`, {
		pages,
		old,
		hosts: hosts.filter((h) => h !== null),
		limit,
		onProgress: (done, found) => {
			if (done % PROGRESS_EVERY === 0) events.emit({ type: "site-audit-progress", done, found });
		},
	});
	events.emit({ type: "site-audit", ...audit });

	logger.info(ui.heading("Addresses", audit.origin));
	for (const a of audit.addresses.filter((a) => a.status !== 200)) logger.info(addressLine(a));
	logger.info(chalk.dim(`  ${audit.addresses.length} asked for`));

	const why = { query: "has a query", wildcard: "has a wildcard", address: "isn't a path" };
	for (const { source, problem } of audit.deadRedirects)
		logger.info(
			`  ${chalk.red("✗")} ${source} in the redirects sheet ${why[problem]}, so it never matches`,
		);

	const toFix = audit.pages.filter((p) => p.problems.length);
	logger.info(ui.heading("Meta", `${toFix.length} of ${audit.pages.length} pages to fix`));
	for (const p of toFix) {
		const problems = p.problems.map((x) =>
			(x.level === "fail" ? chalk.red : chalk.yellow)(`${x.tag}: ${x.detail}`),
		);
		logger.info(`  ${p.path}  ${problems.join(", ")}`);
	}

	const { sitemap } = audit;
	logger.info(ui.heading("Sitemap", `${sitemap.addresses} addresses`));
	const list = (what: string, paths: string[]) => {
		if (paths.length) logger.info(`  ${chalk.red("✗")} ${what}: ${paths.join(", ")}`);
	};
	if (!sitemap.files.length) logger.info(`  ${chalk.red("✗")} The site has none`);
	list("Not pages for visitors", sitemap.parts);
	list("Pages that aren't in it", sitemap.files.length ? sitemap.missing : []);
	list(
		"Don't open or redirect",
		sitemap.broken.map((b) => b.path),
	);
	list("Marked noindex", sitemap.noindex);
	list("Blocked by robots.txt", sitemap.blocked);
	list("More than 50,000 addresses", sitemap.tooLong);
	list("Languages without hreflang", sitemap.withoutHreflang);
	list(
		"Another domain",
		sitemap.otherHosts.map((o) => `${o.host} in ${o.file}`),
	);
	if (sitemap.undated)
		logger.info(`  ${chalk.yellow("!")} ${sitemap.undated} addresses have no date`);
	if (sitemap.inRobots === false) logger.info(`  ${chalk.yellow("!")} robots.txt names no sitemap`);
	if (audit.more)
		logger.warn(
			`The site has more addresses: these are the first ${limit}. Raise it with --limit.`,
		);
}

function addressLine(a: AuditedAddress): string {
	const broken = a.status === null || a.status >= 400 || a.problem;
	const status = (broken ? chalk.red : chalk.yellow)(a.status ?? "no answer");
	const to = a.leadsTo.length ? ` → ${a.leadsTo.join(" → ")}` : "";
	const from = a.links
		? chalk.dim(`  on ${a.linkedFrom[0]}${a.links > 1 ? ` and ${a.links - 1} more` : ""}`)
		: "";
	return `  ${status} ${a.path}${a.old ? " (old)" : ""}${to}${a.problem ? ` (${a.problem})` : ""}${from}`;
}
