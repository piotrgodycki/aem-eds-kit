import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { previewPage } from "../lib/admin-api.js";
import { callAem, canReachAem } from "../lib/aem/call.js";
import { type AemPageRow, aemPages, listPagesScript, siteRoots } from "../lib/aem/page-list.js";
import {
	aemProblem,
	buildTextsPrompt,
	type PageText,
	parseTextsAnswer,
	publishScript,
	readTextsScript,
	type TextProposal,
	writeTextsScript,
} from "../lib/aem/page-texts.js";
import { askAgent } from "../lib/agents/ask.js";
import { detectAgent } from "../lib/agents/detect.js";
import { fail } from "../lib/command.js";
import { loadConfig } from "../lib/config.js";
import { type SectionChange, sectionText } from "../lib/content.js";
import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import type { PageList } from "../lib/page-list.js";
import type { EdsConfig } from "../lib/schemas.js";
import { originRepo } from "../lib/site-pages.js";
import { detectAuthoring } from "../lib/template/authoring.js";
import { authorHost, contentPathOf } from "../lib/ue/link.js";
import type { AgentInfo, AgentType } from "../types/index.js";
import type { ContentOptions } from "./content.js";

/** `eds content` for a site whose pages are in AEM (the Universal Editor). */

/** The project's AEM author, reached through the person's agent. */
interface AemAccess {
	author: string;
	mappings: string[];
	config: EdsConfig;
	agent: AgentInfo;
	call: (tool: "read-api" | "write-api", code: string) => Promise<Record<string, unknown>>;
}

interface AemPage extends AemAccess {
	root: string;
	page: string;
	contentPath: string;
}

async function pathMappings(root: string): Promise<string[]> {
	const file = path.join(root, "paths.json");
	if (!existsSync(file)) return [];
	return (JSON.parse(await readFile(file, "utf-8")) as { mappings?: string[] }).mappings ?? [];
}

/** The way to the project's AEM author, or nothing with the reason logged. */
async function aemAccess(root: string, options: ContentOptions): Promise<AemAccess | undefined> {
	const author = authorHost(options.author ?? (await detectAuthoring(root)).mountpoint ?? "");
	if (!author) return fail("Name your AEM author: --author author-p1-e2.adobeaemcloud.com");
	const config = await loadConfig(root);
	const agent = await detectAgent((options.agent as AgentType) || config.agent);
	if (!agent || !canReachAem(agent.type))
		return fail(
			"Adobe lets only some agents into AEM: use Claude Code or Codex, or change the page in the Universal Editor (eds ue open).",
		);
	return {
		author,
		mappings: await pathMappings(root),
		config,
		agent,
		call: (tool, code) =>
			callAem(
				agent,
				options.connection ?? "aem",
				{ tool, aemUrl: `https://${author}`, code },
				root,
			),
	};
}

/** The page in AEM and the agent that reaches it, or nothing with the reason logged. */
async function aemPage(
	root: string,
	page: string,
	options: ContentOptions,
): Promise<AemPage | undefined> {
	const access = await aemAccess(root, options);
	if (!access) return;
	const contentPath = contentPathOf(access.mappings, page);
	if (!contentPath)
		return fail(`paths.json has no mapping for ${page}, so its path in AEM isn't known.`);
	return { ...access, root, page, contentPath };
}

/** The site's pages from AEM, or nothing with the reason logged. */
export async function aemPageList(
	root: string,
	options: ContentOptions,
): Promise<PageList | undefined> {
	const access = await aemAccess(root, options);
	if (!access) return;
	const { author, mappings } = access;
	const roots = siteRoots(mappings);
	if (roots.length === 0)
		return fail("paths.json maps no folder in AEM, so the site's pages aren't known.");
	const answer = await access.call("read-api", listPagesScript(roots));
	if (answer.status === 404)
		return fail(`AEM has no page at ${roots.join(" or ")}. Check the mappings in paths.json.`);
	if (answer.status !== 200)
		return fail(
			answer.status === 401 || answer.status === 403
				? "AEM refused: your Adobe ID isn't allowed to read this site's pages."
				: `AEM didn't give the site's pages (${answer.status ?? "no answer"}). Try again.`,
		);
	return {
		source: "aem",
		pages: aemPages(answer.pages as AemPageRow[], mappings, author),
		more: answer.more === true,
	};
}

/** `eds content get`: the page's texts, one per line. */
export async function aemContentGet(root: string, p: string, options: ContentOptions) {
	const page = await aemPage(root, p, options);
	const texts = page && (await readTexts(page));
	if (!texts) return;
	events.emit({ type: "content-texts", path: p, texts });
	if (!events.enabled)
		for (const t of texts) process.stdout.write(`${t.section} ${t.block} ${t.field}: ${t.text}\n`);
}

async function readTexts(page: AemPage): Promise<PageText[] | undefined> {
	const answer = await page.call("read-api", readTextsScript(page.contentPath));
	const problem = aemProblem(answer.status, page.page);
	return problem ? fail(problem) : (answer.texts as PageText[]);
}

/** `eds content propose`: the agent changes the texts asked for; nothing is written to AEM. */
export async function aemContentPropose(root: string, p: string, options: ContentOptions) {
	const page = await aemPage(root, p, options);
	const texts = page && (await readTexts(page));
	if (!page || !texts) return;
	// The project's model belongs to its own agent, so another agent uses its default one.
	const ownAgent = !options.agent || options.agent === page.config.agent;
	const reply = await askAgent(
		page.agent,
		buildTextsPrompt(p, texts, options.change ?? ""),
		root,
		options.model ?? (ownAgent ? page.config.model : undefined),
	);
	const answer = reply === null ? null : parseTextsAnswer(reply, texts);
	if (!answer)
		return fail(
			"The agent didn't answer with the changed texts. Ask again, or say it differently.",
		);
	const dir = path.join(root, "tmp", "eds-cli", "content");
	await mkdir(dir, { recursive: true });
	const file = path.join(dir, `${p.slice(1).replace(/[/]/g, "__") || "index"}-${Date.now()}.json`);
	const proposal: TextProposal = {
		contentPath: page.contentPath,
		changes: answer.changes.map((c) => ({ pointer: c.pointer, before: c.text, after: c.after })),
	};
	await writeFile(file, `${JSON.stringify(proposal, null, 2)}\n`);
	const sections: SectionChange[] = answer.changes.map((c) => ({
		section: c.section,
		before: `[${c.block}] ${sectionText(c.text)}`,
		after: `[${c.block}] ${sectionText(c.after)}`,
	}));
	const rel = path.relative(root, file).split(path.sep).join("/");
	events.emit({ type: "content-proposal", path: p, file: rel, note: answer.note, sections });
	if (events.enabled) return;
	logger.info(answer.note);
	for (const s of sections)
		logger.info(`\n  Section ${s.section}\n  - ${s.before}\n  + ${s.after}`);
	logger.info(`\n  Kept in ${rel}. Write it with: eds content put ${p} --file ${rel}`);
}

/** `eds content put`: writes the accepted texts to AEM and previews the page. */
export async function aemContentPut(
	root: string,
	p: string,
	file: string,
	options: ContentOptions,
) {
	const page = await aemPage(root, p, options);
	if (!page) return;
	const proposal = JSON.parse(await readFile(file, "utf-8")) as TextProposal;
	if (proposal.contentPath !== page.contentPath)
		return fail(`That change is for another page than ${p}.`);
	if (proposal.changes.length === 0)
		return fail("There is nothing to write: the change has no texts.");
	const { status } = await page.call("write-api", writeTextsScript(proposal));
	const problem = aemProblem(status, p);
	if (problem) return fail(problem);
	const repo = await originRepo(root);
	// Two AEM environments can share the repository, each with its own site.
	const org = options.org ?? repo?.owner;
	const site = options.site ?? repo?.repo;
	const preview = org && site ? await previewPage({ org, site }, p) : null;
	const url = preview?.ok ? (preview.previewUrl ?? null) : null;
	events.emit({ type: "content-saved", path: p, preview: url });
	if (!events.enabled)
		logger.info(url ? `Saved in AEM and previewed: ${url}` : "Saved in AEM. It isn't live yet.");
}

/** `eds content publish`: publishes the page from AEM, as Publish in the Universal Editor does. */
export async function aemContentPublish(root: string, p: string, options: ContentOptions) {
	const page = await aemPage(root, p, options);
	if (!page) return;
	const { status } = await page.call("write-api", publishScript(page.contentPath));
	const problem = aemProblem(status, p);
	events.emit({
		type: "admin",
		action: "live",
		path: p,
		ok: !problem,
		status: Number(status) || 0,
		url: null,
		...(problem ? { message: problem } : {}),
	});
	if (problem) fail(problem);
	else if (!events.enabled) logger.info(`Published ${p} from AEM.`);
}
