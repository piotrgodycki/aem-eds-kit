import { type ListedPage, pageState } from "../page-list.js";
import { editorLink, sitePathOf } from "../ue/link.js";
import { PAGES, script } from "./page-texts.js";

/** Requests in one read of the list, 50 pages each: 2000 pages. */
const MAX_REQUESTS = 40;

/** A page as the script returns it, without field names: the answer passes through the agent, which cuts a long one. */
export type AemPageRow = [
	contentPath: string,
	title: string,
	modified: string | null,
	modifiedBy: string | null,
	published: string | null,
];

/** The folders in AEM the site's pages are in, from the `paths.json` mappings: no assets, and none inside another. */
export function siteRoots(mappings: string[]): string[] {
	const folders = mappings
		.map((m) => m.split(":")[0])
		.filter((content) => content.endsWith("/") && !content.startsWith("/content/dam/"))
		.sort();
	return folders
		.filter((f, i) => !folders.slice(0, i).some((above) => f.startsWith(above)))
		.map((f) => f.slice(0, -1));
}

/** Reads the pages at and under the roots. A language copy can be a site of its own in AEM, or part of one. */
export function listPagesScript(roots: string[]): string {
	return script(
		{ PAGES, roots, MAX_REQUESTS },
		`const sites = new Set();
for (const root of roots) {
	const found = await aem.get(PAGES, { authorPath: root });
	if (found.status !== 200) return { status: found.status };
	for (const page of found.body.items || []) sites.add(page.siteId);
}
if (!sites.size) return { status: 404 };
const pages = [];
let requests = 0;
let more = false;
for (const siteId of sites) {
	let cursor;
	do {
		if (requests++ >= MAX_REQUESTS) { more = true; break; }
		const got = await aem.get(PAGES, cursor ? { siteId, limit: 50, cursor } : { siteId, limit: 50 });
		if (got.status !== 200) return { status: got.status };
		for (const p of got.body.items || [])
			if (roots.some((r) => p.authorPath === r || p.authorPath.startsWith(r + "/")))
				pages.push([p.authorPath, p.title || p.name, p.modified ? p.modified.at : null, p.modified ? p.modified.by : null, p.published ? p.published.at : null]);
		cursor = got.body.cursor;
	} while (cursor);
}
return { status: 200, pages, more };`,
	);
}

/** The folder every path is in, e.g. /content/site for /content/site/en and /content/site/es. */
function commonFolder(paths: string[]): string {
	const [first = [], ...rest] = paths.map((p) => p.split("/"));
	const differs = first.findIndex((part, i) => rest.some((p) => p[i] !== part));
	return (differs < 0 ? first : first.slice(0, differs)).join("/");
}

export function aemPages(rows: AemPageRow[], mappings: string[], author: string): ListedPage[] {
	const site = commonFolder(siteRoots(mappings));
	return rows
		.filter(([contentPath]) => contentPath !== site)
		.map(([contentPath, title, modified, modifiedBy, published]) => ({
			at: contentPath.slice(site.length),
			path: sitePathOf(mappings, contentPath),
			title,
			state: pageState(modified, published),
			modified,
			modifiedBy,
			published,
			editor: editorLink({ author, contentPath }),
		}));
}
