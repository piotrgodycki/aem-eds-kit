import { statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { CDN_TYPES, type CdnType, cdnCheck, cdnFiles, hostName } from "../lib/cdn.js";
import { type CdnRule, readCdnConfig } from "../lib/cdn-config.js";
import { fail, requireProject } from "../lib/command.js";
import { githubRepo } from "../lib/draft-branch.js";
import { events } from "../lib/events.js";
import { originUrl } from "../lib/git.js";
import { logger } from "../lib/logger.js";
import * as ui from "../lib/ui.js";

/** The site's live origin on the main branch, from the GitHub remote or --origin. */
async function originOf(root: string, given?: string): Promise<string | null> {
	if (given) return hostName(given);
	const url = await originUrl(root);
	const r = url && githubRepo(url);
	return r ? `main--${r.repo.toLowerCase()}--${r.owner.toLowerCase()}.aem.live` : null;
}

/** `eds cdn setup <type> --host <domain>`: the CDN's settings from Adobe's guides, into cdn/<type>/. */
export async function cdnSetup(
	type: string,
	options: { host?: string; origin?: string },
): Promise<void> {
	const root = requireProject();
	if (!root) return;
	if (!(CDN_TYPES as readonly string[]).includes(type))
		return fail(`Pick the CDN: ${CDN_TYPES.join(", ")}.`);
	const host = hostName(options.host);
	if (!host) return fail("Name the production domain: --host www.example.com");
	const origin = await originOf(root, options.origin);
	if (!origin)
		return fail(
			"No GitHub remote to find the origin from: give it with --origin main--<repo>--<owner>.aem.live",
		);
	const dir = path.join("cdn", type);
	const written: string[] = [];
	for (const f of cdnFiles(type as CdnType, host, origin)) {
		const file = path.join(root, dir, f.file);
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, f.content);
		written.push(path.join(dir, f.file));
	}
	events.emit({ type: "cdn-setup", cdn: type, host, origin, files: written });
	logger.info(ui.heading(`${host} on ${type}`, `origin ${origin}`));
	for (const f of written) logger.info(ui.accentLine(f, ""));
	logger.info("");
	logger.info(chalk.dim(`  Follow ${dir}/README.md, then check the domain: eds cdn check ${host}`));
}

const MARK = { pass: chalk.green("✓"), fail: chalk.red("✗"), warn: chalk.yellow("!") };

/** `eds cdn check <domain>`: the live domain against the BYO CDN and go-live guides. */
export async function cdnCheckCommand(domain: string): Promise<void> {
	const host = hostName(domain);
	if (!host) return fail("Name the production domain: eds cdn check www.example.com");
	const checks = await cdnCheck(host);
	events.emit({ type: "cdn-check", host, checks });
	logger.info(ui.heading(`CDN check, ${host}`));
	for (const c of checks) {
		logger.info(`  ${MARK[c.status]} ${c.what} ${chalk.dim(c.detail)}`);
		if (c.fix) logger.info(chalk.dim(`      ${c.fix}`));
	}
	const failed = checks.filter((c) => c.status === "fail").length;
	logger.info("");
	logger.info(
		failed
			? chalk.red(`  ${failed} to fix before go-live.`)
			: chalk.green(
					"  Nothing blocks go-live. Publish a small change and see it on the domain to test push invalidation.",
				),
	);
	if (failed) process.exitCode = 1;
}

function showRules(title: string, rules: CdnRule[]): void {
	if (!rules.length) return;
	logger.info(ui.heading(title, `${rules.length}`));
	for (const r of rules) {
		const env = r.env ? `, ${r.env.join(", ")} only` : "";
		logger.info(`  ${r.when} ${chalk.dim("→")} ${r.does}`);
		logger.info(chalk.dim(`      ${r.file}:${r.line}${env}`));
	}
}

/** `eds cdn show [folder]`: the CDN settings a repository holds. It needn't be an Edge Delivery project. */
export async function cdnShow(folder = "."): Promise<void> {
	const root = path.resolve(folder);
	if (!statSync(root, { throwIfNoEntry: false })?.isDirectory())
		return fail(`There's no folder ${root}.`);
	const config = await readCdnConfig(root);
	events.emit({ type: "cdn-config", config });
	for (const p of config.problems) logger.warn(`${p.file}: ${p.message}`);
	for (const s of config.setups)
		logger.info(ui.accentLine(s.type, `${s.host ?? ""} cdn/${s.type}/README.md`));
	if (!config.files.length && !config.setups.length && !config.problems.length) {
		logger.info(
			"No CDN settings here: no YAML file with kind: CDN, and no cdn/ from eds cdn setup.",
		);
		return;
	}
	showRules("Redirects", config.redirects);
	showRules("Origins", config.origins);
	showRules("Traffic rules", config.traffic);
	showRules("Headers and paths", config.changes);
}
