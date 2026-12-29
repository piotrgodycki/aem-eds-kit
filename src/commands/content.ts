import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { previewPage } from "../lib/admin-api.js";
import { askAgent } from "../lib/agents/ask.js";
import { detectAgent } from "../lib/agents/detect.js";
import { isLocalAgent } from "../lib/agents/local.js";
import { fail, requireProject } from "../lib/command.js";
import { loadConfig, projectAdmin } from "../lib/config.js";
import {
	buildContentPrompt,
	changedSections,
	parseContentAnswer,
	readDaPage,
} from "../lib/content.js";
import { liveUrl } from "../lib/draft-branch.js";
import { events } from "../lib/events.js";
import { isInside } from "../lib/inside.js";
import { logger } from "../lib/logger.js";
import type { PageList } from "../lib/page-list.js";
import { originRepo } from "../lib/site-pages.js";
import { detectAuthoring } from "../lib/template/authoring.js";
import { pushToDa } from "../lib/template/da.js";
import { listDaPages, withLiveState } from "../lib/template/da-list.js";
import { authorHost } from "../lib/ue/link.js";
import type { AgentType } from "../types/index.js";

export interface ContentOptions {
	org?: string;
	site?: string;
	change?: string;
	file?: string;
	agent?: string;
	model?: string;
	/** AEM projects: the author's host, and the agent's connection to Adobe's AEM MCP server. */
	author?: string;
	connection?: string;
}

/** A page path as people write it: /products, products or /products.html are the same page. */
function pagePath(p: string): string | null {
	const clean = `/${p
		.trim()
		.replace(/^\/+/, "")
		.replace(/\.html$/i, "")}`;
	return /^\/[a-z0-9/_-]*$/i.test(clean) && !clean.includes("..") ? clean : null;
}

/** The project and the page asked for, or nothing with the reason logged. */
function projectPage(p: string) {
	const root = requireProject();
	if (!root) return undefined;
	const page = pagePath(p);
	if (!page) return fail(`"${p}" isn't a page path, e.g. /products.`);
	return { root, page };
}

/** Whether the pages are in AEM: named by --author, or an AEM mountpoint, or no DA to go to. */
export async function inAem(root: string, options: ContentOptions): Promise<boolean> {
	if (options.author) return true;
	if (options.org && options.site) return false;
	const { model, mountpoint } = await detectAuthoring(root);
	return model === "ue"
		? existsSync(path.join(root, "paths.json"))
		: !!authorHost(mountpoint ?? "");
}

/** The page's DA org and site: the flags, else .edsrc.json, else fstab.yaml. */
export async function inDa(
	root: string,
	page: string,
	options: Pick<ContentOptions, "org" | "site">,
) {
	const detected = await detectAuthoring(root);
	const admin = await projectAdmin(root);
	const org = options.org ?? admin.org ?? detected.org;
	const site = options.site ?? admin.site ?? detected.site;
	if (!org || !site) {
		fail("This works with DA (da.live) pages. Pass --org and --site, or set admin in .edsrc.json.");
		return null;
	}
	return { root, page, org, site, token: process.env.DA_TOKEN };
}

/** `eds content list`: the site's pages in DA or AEM, and which of them are published. */
export async function contentList(options: ContentOptions): Promise<void> {
	const root = requireProject();
	if (!root) return;
	const list = (await inAem(root, options))
		? await (await import("./content-aem.js")).aemPageList(root, options)
		: await daPageList(root, options);
	if (!list) return;
	events.emit({ type: "site-pages", ...list });
	if (events.enabled) return;
	for (const p of list.pages)
		process.stdout.write(
			`${(p.state ?? "unknown").padEnd(8)}${p.path ?? `(${p.at})`}${p.title ? `  ${p.title}` : ""}\n`,
		);
	if (list.more) logger.warn(`The site has more pages: these are the first ${list.pages.length}.`);
}

async function daPageList(root: string, options: ContentOptions): Promise<PageList | undefined> {
	const w = await inDa(root, "/", options);
	if (!w) return;
	const { pages, more } = await listDaPages(w.org, w.site, w.token);
	// The site `content put` previews on, unless the flags name another.
	const named = options.org && options.site;
	const repo = (named ? null : await originRepo(root)) ?? { owner: w.org, repo: w.site };
	return { source: "da", pages: await withLiveState(pages, liveUrl(repo)), more };
}

/** `eds content get <path>`: a page's document from DA, or its texts from AEM. */
export async function contentGet(p: string, options: ContentOptions): Promise<void> {
	const at = projectPage(p);
	if (!at) return;
	if (await inAem(at.root, options)) {
		const { aemContentGet } = await import("./content-aem.js");
		return aemContentGet(at.root, at.page, options);
	}
	const w = await inDa(at.root, at.page, options);
	if (!w) return;
	const html = await readDaPage(w.org, w.site, w.page, w.token);
	events.emit({ type: "content", path: w.page, html });
	if (!events.enabled) process.stdout.write(`${html}\n`);
}

/**
 * `eds content propose <path> --change "..."`: the agent changes the page as asked.
 * Nothing is written to DA: the changed document is kept in tmp/eds-cli/content/,
 * and the sections that differ are shown, for a person to accept with `put`.
 */
export async function contentPropose(p: string, options: ContentOptions): Promise<void> {
	const at = projectPage(p);
	if (!at) return;
	if (!options.change?.trim())
		return fail('Say what to change: eds content propose /products --change "..."');
	if (await inAem(at.root, options)) {
		const { aemContentPropose } = await import("./content-aem.js");
		return aemContentPropose(at.root, at.page, options);
	}
	const w = await inDa(at.root, at.page, options);
	if (!w) return;
	const before = await readDaPage(w.org, w.site, w.page, w.token);
	const config = await loadConfig(w.root);
	const agent = await detectAgent((options.agent as AgentType) || config.agent);
	if (!agent) return fail("No AI agent found (claude, codex, or a local Ollama / oMLX server).");
	const model = isLocalAgent(agent.type)
		? (options.model ?? agent.model)
		: (options.model ?? config.model);
	const reply = await askAgent(
		agent,
		buildContentPrompt(w.page, before, options.change),
		w.root,
		model,
		{
			contextTokens: config.local?.contextTokens,
			apiKey: config.local?.apiKey,
		},
	);
	const answer = reply === null ? null : parseContentAnswer(reply);
	if (!answer)
		return fail("The agent didn't answer with the changed page. Ask again, or say it differently.");
	const dir = path.join(w.root, "tmp", "eds-cli", "content");
	await mkdir(dir, { recursive: true });
	const file = path.join(
		dir,
		`${w.page.slice(1).replace(/[/]/g, "__") || "index"}-${Date.now()}.html`,
	);
	await writeFile(file, answer.html);
	const sections = changedSections(before, answer.html);
	const rel = path.relative(w.root, file).split(path.sep).join("/");
	events.emit({ type: "content-proposal", path: w.page, file: rel, note: answer.note, sections });
	if (!events.enabled) {
		logger.info(answer.note);
		for (const s of sections)
			logger.info(
				`\n  Section ${s.section}\n  - ${s.before || "(none)"}\n  + ${s.after || "(removed)"}`,
			);
		logger.info(`\n  Kept in ${rel}. Write it with: eds content put ${w.page} --file ${rel}`);
	}
}

/** Write a page's document to DA and preview it. The preview's result is null without a GitHub repository. */
export async function saveToDa(w: NonNullable<Awaited<ReturnType<typeof inDa>>>, html: string) {
	await pushToDa(w.org, w.site, w.page, html, w.token);
	const repo = await originRepo(w.root);
	return repo ? previewPage({ org: repo.owner, site: repo.repo }, w.page) : null;
}

/** `eds content put <path> --file <file>`: write the accepted document to DA and preview the page. */
export async function contentPut(p: string, options: ContentOptions): Promise<void> {
	const at = projectPage(p);
	if (!at) return;
	const file = options.file ? path.resolve(at.root, options.file) : "";
	if (!file || !isInside(at.root, file) || !existsSync(file))
		return fail("Name the changed page's file in the project: --file tmp/eds-cli/content/....html");
	if (await inAem(at.root, options)) {
		const { aemContentPut } = await import("./content-aem.js");
		return aemContentPut(at.root, at.page, file, options);
	}
	const w = await inDa(at.root, at.page, options);
	if (!w) return;
	const preview = await saveToDa(w, await readFile(file, "utf-8"));
	events.emit({
		type: "content-saved",
		path: w.page,
		preview: preview?.ok ? (preview.previewUrl ?? null) : null,
	});
	if (!events.enabled)
		logger.info(
			preview?.ok
				? `Saved in DA and previewed: ${preview.previewUrl}`
				: `Saved in DA. The preview didn't run${preview ? ` (${preview.message})` : ""}: preview it with eds preview ${w.page}.`,
		);
}

/** `eds content publish <path>`: publish the page from AEM. A DA page goes through `eds publish`. */
export async function contentPublish(p: string, options: ContentOptions): Promise<void> {
	const at = projectPage(p);
	if (!at) return;
	if (await inAem(at.root, options)) {
		const { aemContentPublish } = await import("./content-aem.js");
		return aemContentPublish(at.root, at.page, options);
	}
	fail(`This page is in DA: publish it with eds publish ${at.page}.`);
}
