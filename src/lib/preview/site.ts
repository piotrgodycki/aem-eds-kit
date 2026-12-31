import { existsSync } from "node:fs";
import path from "node:path";
import { githubRepo, previewUrl } from "../draft-branch.js";
import { originUrl } from "../git.js";

/** What a page fetches from the site rather than the code: fragments, sheets, media. */
const FROM_SITE = /(\.plain\.html|\.json|\/media_[^/]+)$/;

/** Shown when the site can't be reached, so the page still has a header and a footer. */
const FALLBACK: Record<string, string> = {
	"/nav.plain.html":
		'<div><p><a href="/">Site</a></p></div><div><ul><li><a href="/">Products</a></li><li><a href="/">About</a></li></ul></div><div></div>',
	"/footer.plain.html": "<div><p>Footer from the site's /footer page.</p></div>",
};

/** The main branch's aem.page address, or null when the project has no GitHub repository. */
export async function mainPreview(root: string): Promise<string | null> {
	const url = await originUrl(root);
	const repo = url && githubRepo(url);
	return repo ? previewUrl(repo, "main").replace(/\/$/, "") : null;
}

/** A fragment, sheet or image the project doesn't hold, as the page would get it on aem.page. */
export async function siteFile(root: string, site: string | null, urlPath: string) {
	if (!FROM_SITE.test(urlPath) || existsSync(path.join(root, urlPath))) return undefined;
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
