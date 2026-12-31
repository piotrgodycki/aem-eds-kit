import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import type { AdminSite } from "../lib/admin-api.js";
import { hostName } from "../lib/cdn.js";
import { fail, requireProject } from "../lib/command.js";
import { projectAdmin } from "../lib/config.js";
import {
	badBranchName,
	baseRef,
	branchTip,
	commitFilesOnBranch,
	gitIn,
} from "../lib/draft-branch.js";
import { events } from "../lib/events.js";
import { git } from "../lib/git.js";
import { logger } from "../lib/logger.js";
import { readSiteConfig, rebuildSitemaps, writeSiteConfig } from "../lib/site-config.js";
import { originRepo } from "../lib/site-pages.js";
import {
	type ConfigSource,
	changeSitemap,
	destinations,
	lostNames,
	QUERY_FILE,
	SITEMAP_FILE,
	type SitemapConfig,
	STATIC_FILES,
} from "../lib/sitemap.js";
import * as ui from "../lib/ui.js";

interface SiteOptions {
	org?: string;
	site?: string;
}
interface SetupOptions extends SiteOptions {
	exclude?: string[];
	include?: string[];
	domain?: string;
	branch?: string;
}

/** The site in the Admin API: the flags, else .edsrc.json, else the GitHub repository. */
async function adminSite(root: string, options: SiteOptions): Promise<AdminSite | null> {
	const admin = await projectAdmin(root);
	const repo = await originRepo(root);
	const org = options.org ?? admin.org ?? repo?.owner;
	const site = options.site ?? admin.site ?? repo?.repo;
	return org && site ? { org, site } : null;
}

type ReadFile = (file: string) => Promise<string | null>;
const atCommit =
	(root: string, commit: string): ReadFile =>
	(file) =>
		git(root, ["show", `${commit}:${file}`]);
const onDisk =
	(root: string): ReadFile =>
	async (file) =>
		existsSync(path.join(root, file)) ? readFile(path.join(root, file), "utf-8") : null;

/** The settings in force: the site's own when it has them, else the repository's. */
async function currentConfig(
	site: AdminSite | null,
	read: ReadFile,
): Promise<{ from: ConfigSource; config: SitemapConfig }> {
	const config = { query: await read(QUERY_FILE), sitemap: await read(SITEMAP_FILE) };
	if (site && process.env.EDS_ADMIN_TOKEN) {
		const own = await readSiteConfig(site).catch((err: Error) => {
			logger.warn(
				`Using the repository's files, the site's own settings weren't read: ${err.message}`,
			);
			return null;
		});
		if (own && (own.query || own.sitemap)) {
			// The site may keep only one of the two, and then the repository's other one counts.
			const both = { query: own.query ?? config.query, sitemap: own.sitemap ?? config.sitemap };
			return { from: "site", config: both };
		}
	}
	return { from: config.query || config.sitemap ? "repository" : "none", config };
}

const pathsOf = (list: string[] | undefined) => (list ?? []).map((p) => p.trim()).filter(Boolean);

/** `eds sitemap setup`: helix-query.yaml and helix-sitemap.yaml, so the sitemap holds the pages it should. */
export async function sitemapSetup(options: SetupOptions): Promise<void> {
	const root = requireProject();
	if (!root) return;
	const { branch } = options;
	const bad = branch ? badBranchName(branch) : null;
	if (bad) return fail(bad);
	const domain = options.domain ? hostName(options.domain) : undefined;
	if (domain === null) return fail("--domain takes a host, e.g. www.example.com");
	const exclude = pathsOf(options.exclude);
	const include = pathsOf(options.include);
	const notPath = [...exclude, ...include].find((p) => !p.startsWith("/"));
	if (notPath) return fail(`"${notPath}" isn't a path. Paths start with a slash, e.g. /nav.`);

	if (branch) await git(root, ["fetch", "--quiet", "origin"]);
	const read = branch ? atCommit(root, await branchTip(await gitIn(root), branch)) : onDisk(root);
	const { from, config } = await currentConfig(await adminSite(root, options), read);

	const removed: string[] = [];
	for (const file of STATIC_FILES) if ((await read(file)) !== null) removed.push(file);
	const next = changeSitemap(config, {
		exclude,
		include,
		domain,
		index: removed.includes("sitemap-index.xml"),
	});

	if (next.leftOut.length)
		logger.warn(
			`Still left out by the settings you have: ${next.leftOut.join(", ")}. Change exclude in ${QUERY_FILE} to add them.`,
		);

	const files: Record<string, string> = {};
	for (const [file, text] of [
		[QUERY_FILE, next.query],
		[SITEMAP_FILE, next.sitemap],
	])
		if ((await read(file))?.trim() !== text.trim()) files[file] = text;

	const changed = [...Object.keys(files), ...removed];
	events.emit({
		type: "sitemap-setup",
		from,
		files: Object.keys(files),
		removed,
		leftOut: next.leftOut,
	});
	if (!changed.length) return logger.success("The sitemap's settings are already right.");

	if (!branch) {
		await writeFiles(root, files);
		for (const file of removed) await rm(path.join(root, file));
	} else {
		// Prepared aside, so the files open in the working tree stay as they are.
		const aside = path.join(root, "tmp", "eds-cli", "sitemap");
		await writeFiles(aside, files);
		try {
			const message = "Sitemap: list the pages visitors should find (eds sitemap setup)";
			const done = await commitFilesOnBranch(root, branch, changed, message, aside);
			events.emit({ type: "pushed", name: "sitemap", version: 0, ...done });
		} finally {
			await rm(aside, { recursive: true, force: true });
		}
	}

	logger.info(ui.heading("Sitemap", branch));
	for (const file of Object.keys(files)) logger.info(`  ${chalk.green("✓")} ${file}`);
	for (const file of removed)
		logger.info(`  ${chalk.green("✓")} ${file} removed, Edge Delivery makes it now`);
	if (from === "site")
		logger.info(
			chalk.dim(
				"  This site keeps its settings outside the repository: run eds sitemap apply after the merge.",
			),
		);
}

async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
	await mkdir(dir, { recursive: true });
	for (const [file, text] of Object.entries(files)) await writeFile(path.join(dir, file), text);
}

/** `eds sitemap apply`: the default branch's settings sent to the site, and its sitemaps made again. */
export async function sitemapApply(options: SiteOptions): Promise<void> {
	const root = requireProject();
	if (!root) return;
	const site = await adminSite(root, options);
	if (!site) return fail("Which site? Pass --org and --site, or set admin in .edsrc.json.");

	// What was reviewed and merged, not what happens to be in the working tree.
	await git(root, ["fetch", "--quiet", "origin"]);
	const base = await baseRef(await gitIn(root));
	if (!base) return fail("origin has no default branch to read the settings from.");
	const read = atCommit(root, base);
	const query = await read(QUERY_FILE);
	const sitemap = await read(SITEMAP_FILE);
	if (!query || !sitemap)
		return fail(
			`The default branch has no ${query ? SITEMAP_FILE : QUERY_FILE}. Run eds sitemap setup and merge it first.`,
		);

	try {
		const before = await readSiteConfig(site);
		const lost = lostNames(before, { query, sitemap });
		if (lost.length)
			return fail(
				`Nothing was changed: the site has settings the repository lacks, and they would be lost (${lost.join(", ")}). Run eds sitemap setup with EDS_ADMIN_TOKEN set, so it starts from them.`,
			);
		await writeSiteConfig(site, before, { query, sitemap });
		await rebuildSitemaps(site, destinations(sitemap));
	} catch (err) {
		return fail((err as Error).message);
	}
	events.emit({ type: "sitemap-applied", ...site });
	logger.success(`The sitemap of ${site.org}/${site.site} is made again with the new settings.`);
}
