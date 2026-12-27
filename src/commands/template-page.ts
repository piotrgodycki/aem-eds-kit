import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { daEditUrl, daPageExists } from "../lib/template/da.js";
import { templateDocument } from "../lib/template/spec.js";
import { inAem, inDa, saveToDa } from "./content.js";
import { openSpec } from "./template-preview.js";

interface TemplatePageOptions {
	path: string;
	title: string;
	description?: string;
	org?: string;
	site?: string;
}

/** A new page's address: lower case, as EDS serves it, and not a folder. */
const PAGE = /^(\/[a-z0-9]+(-[a-z0-9]+)*)+$/;

function fail(message: string): void {
	logger.error(message);
	process.exitCode = 1;
}

/**
 * `eds template page <spec>`: a new page in DA that starts as the template, with
 * its blocks and starting content, and its preview. It never writes over a page
 * that exists, and publishing stays a separate step.
 */
export async function templatePageNew(
	specFile: string,
	options: TemplatePageOptions,
): Promise<void> {
	const opened = await openSpec(specFile);
	if (!opened) return;
	const { root, spec } = opened;
	const { path: page, description } = options;
	const title = options.title.trim();
	if (!title) return fail("Give the page a title.");
	if (!PAGE.test(page))
		return fail(
			`"${page}" isn't an address for a new page. Use lower case letters, digits and dashes, e.g. /campaigns/summer-sale.`,
		);
	if (await inAem(root, options))
		return fail(
			"This site's pages are in AEM. Starting a page from a template works with DA (da.live) for now.",
		);
	const da = await inDa(root, page, options);
	if (!da) return;
	if (await daPageExists(da.org, da.site, page, da.token))
		return fail(`There is a page at ${page} already. Pick another address.`);

	const preview = await saveToDa(da, await templateDocument(root, spec, { title, description }));
	const url = preview?.ok ? (preview.previewUrl ?? null) : null;
	const editor = daEditUrl(da.org, da.site, page);
	events.emit({ type: "page-created", path: page, editor, preview: url });
	logger.success(`${title} → ${editor}`);
	logger.info(
		url
			? `  Previewed: ${url}`
			: `  The preview didn't run${preview?.message ? ` (${preview.message})` : ""}: run eds preview ${page}.`,
	);
}
