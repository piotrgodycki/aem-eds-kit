import { existsSync, watch } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { githubRepo, previewUrl } from "../lib/draft-branch.js";
import { events } from "../lib/events.js";
import { originUrl } from "../lib/git.js";
import { isInside } from "../lib/inside.js";
import { logger } from "../lib/logger.js";
import { startServer } from "../lib/preview/server.js";
import { findProjectRoot } from "../lib/project.js";
import { waitForStop } from "../lib/session.js";
import { parseSpec, type TemplateSpec, templatePage } from "../lib/template/spec.js";
import * as ui from "../lib/ui.js";

interface TemplatePreviewOptions {
	port?: string;
	/** The site to take /nav, /footer and their images from, e.g. https://www.example.com. */
	site?: string;
}

/** What a page fetches from the site rather than the code: fragments, sheets, media. */
const FROM_SITE = /(\.plain\.html|\.json|\/media_[^/]+)$/;

/** Shown when the site can't be reached, so the page still has a header and a footer. */
const FALLBACK: Record<string, string> = {
	"/nav.plain.html":
		'<div><p><a href="/">Site</a></p></div><div><ul><li><a href="/">Products</a></li><li><a href="/">About</a></li></ul></div><div></div>',
	"/footer.plain.html": "<div><p>Footer from the site's /footer page.</p></div>",
};

async function mainPreview(root: string): Promise<string | null> {
	const url = await originUrl(root);
	const repo = url && githubRepo(url);
	return repo ? previewUrl(repo, "main").replace(/\/$/, "") : null;
}

/** One file from the site, as the page would get it on aem.page, or undefined. */
async function fromSite(site: string | null, urlPath: string) {
	if (site) {
		try {
			const res = await fetch(`${site}${urlPath}`, { signal: AbortSignal.timeout(10_000) });
			if (res.ok)
				return {
					body: Buffer.from(await res.arrayBuffer()),
					type: res.headers.get("content-type") ?? "application/octet-stream",
				};
		} catch {
			// the site is unreachable: fall back below
		}
	}
	const fallback = FALLBACK[urlPath];
	return fallback ? { body: fallback, type: "text/html; charset=utf-8" } : undefined;
}

/** The project and the checked spec, or null after saying what is wrong. */
export async function openSpec(specFile: string) {
	const root = findProjectRoot();
	const file = path.resolve(specFile);
	if (!root) {
		logger.error("Not inside an EDS project (no EDS project markers found).");
	} else if (!isInside(root, file)) {
		logger.error(`${specFile} is outside this project. Keep the template's spec in it.`);
	} else if (!existsSync(file)) {
		logger.error(`No template spec at ${specFile}.`);
	} else {
		return { root, file, spec: parseSpec(await readFile(file, "utf-8")) };
	}
	process.exitCode = 1;
	return null;
}

/** Serve the template's page, built from the spec on every request. `script` is added at its end. */
function serveTemplate(
	{ root, file, spec }: { root: string; file: string; spec: TemplateSpec },
	site: string | null,
	port: string | undefined,
	script = "",
) {
	return startServer(
		root,
		{},
		Number.parseInt(port ?? "8790", 10),
		"127.0.0.1",
		async (urlPath) => {
			if (urlPath === "/" || urlPath === pagePath(spec)) {
				const html = await templatePage(root, parseSpec(await readFile(file, "utf-8")));
				return {
					body: html.replace("</body>", `${script}\n</body>`),
					type: "text/html; charset=utf-8",
				};
			}
			if (!FROM_SITE.test(urlPath) || existsSync(path.join(root, urlPath))) return undefined;
			return fromSite(site, urlPath);
		},
	);
}

const pagePath = (spec: TemplateSpec) => `/templates/${spec.name}`;

const siteOf = async (root: string, options: TemplatePreviewOptions) =>
	options.site?.replace(/\/$/, "") ?? (await mainPreview(root));

/**
 * `eds template preview <spec>`: the template as a whole page, with the project's
 * own scripts, styles and blocks, and the site's header and footer. A change to
 * the spec shows on reload, and the open page reloads by itself.
 */
export async function templatePreview(
	specFile: string,
	options: TemplatePreviewOptions,
): Promise<void> {
	const opened = await openSpec(specFile);
	if (!opened) return;
	const { root, file, spec } = opened;
	const site = await siteOf(root, options);
	const reloadScript =
		"<script>try { new EventSource('/__eds_events').onmessage = () => location.reload(); } catch (e) {}</script>";
	const server = await serveTemplate(opened, site, options.port, reloadScript);
	const watcher = watch(file, () => server.reload());
	const url = `${server.url.replace(/\/$/, "")}${pagePath(spec)}`;

	logger.info(ui.heading("Template preview", spec.title));
	logger.info(`  ${chalk.bold("➜")}  ${chalk.cyan(url)}`);
	logger.info(
		ui.statusLine(
			site ? "pass" : "warn",
			"header and footer",
			site ? `from ${site}` : "the site isn't known, so a stand-in is shown (pass --site)",
		),
	);
	events.emit({ type: "preview", name: spec.name, url });

	await waitForStop(async () => {
		watcher.close();
		await server.close();
	});
}

/** `eds template shot <spec>`: a small picture of the top of the template's page, next to the spec. */
export async function templateShot(
	specFile: string,
	options: TemplatePreviewOptions,
): Promise<void> {
	const opened = await openSpec(specFile);
	if (!opened) return;
	const { root, file, spec } = opened;
	const server = await serveTemplate(opened, await siteOf(root, options), options.port);
	try {
		const { screenshotTop } = await import("../lib/preview/visual.js");
		const shot = await screenshotTop(`${server.url.replace(/\/$/, "")}${pagePath(spec)}`);
		const picture = file.replace(/(\.json)?$/, ".png");
		await writeFile(picture, shot);
		events.emit({ type: "template-shot", name: spec.name, file: picture });
		logger.success(`${spec.title} → ${path.relative(root, picture)}`);
	} catch (err) {
		logger.error((err as Error).message);
		process.exitCode = 1;
	} finally {
		await server.close();
	}
}
