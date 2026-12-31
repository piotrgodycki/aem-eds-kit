import { existsSync, watch } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { fail, requireProject } from "../lib/command.js";
import { events } from "../lib/events.js";
import { isInside } from "../lib/inside.js";
import { logger } from "../lib/logger.js";
import { startServer } from "../lib/preview/server.js";
import { mainPreview, siteFile } from "../lib/preview/site.js";
import { waitForStop } from "../lib/session.js";
import { parseSpec, type TemplateSpec, templatePage } from "../lib/template/spec.js";
import * as ui from "../lib/ui.js";

interface TemplatePreviewOptions {
	port?: string;
	/** The site to take /nav, /footer and their images from, e.g. https://www.example.com. */
	site?: string;
}

/** The project and the checked spec, or nothing after saying what is wrong. */
export async function openSpec(specFile: string) {
	const root = requireProject();
	if (!root) return undefined;
	const file = path.resolve(specFile);
	if (!isInside(root, file))
		return fail(`${specFile} is outside this project. Keep the template's spec in it.`);
	if (!existsSync(file)) return fail(`No template spec at ${specFile}.`);
	return { root, file, spec: parseSpec(await readFile(file, "utf-8")) };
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
			return siteFile(root, site, urlPath);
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
		fail((err as Error).message);
	} finally {
		await server.close();
	}
}
