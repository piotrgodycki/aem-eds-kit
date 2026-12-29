import { type ListedPage, pageState } from "../page-list.js";
import { daEditUrl } from "./da.js";

/** Enough for a site a person looks through, without hammering DA or the site. */
const MAX_PAGES = 2000;
const AT_ONCE = 8;

interface DaEntry {
	path: string;
	name: string;
	/** Only a file has these; a folder has neither. */
	ext?: string;
	lastModified?: number;
}

async function listFolder(folder: string, token?: string): Promise<DaEntry[]> {
	const entries: DaEntry[] = [];
	let next: string | null = null;
	do {
		const res: Response = await fetch(`https://admin.da.live/list${folder}`, {
			headers: {
				...(token ? { Authorization: `Bearer ${token}` } : {}),
				...(next ? { "da-continuation-token": next } : {}),
			},
			signal: AbortSignal.timeout(20_000),
		});
		if (res.status === 401 || res.status === 403)
			throw new Error("DA refused to list the pages. Set DA_TOKEN to a token with access.");
		if (!res.ok) throw new Error(`DA answered ${res.status} for the pages in ${folder}.`);
		entries.push(...((await res.json()) as DaEntry[]));
		next = res.headers.get("da-continuation-token");
	} while (next);
	return entries;
}

/** Runs a few at a time, keeping the order. */
async function inBatches<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = [];
	for (let i = 0; i < items.length; i += AT_ONCE)
		out.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(run))));
	return out;
}

/** Every page in a DA site, folder by folder. Sheets and media are left out. */
export async function listDaPages(
	org: string,
	site: string,
	token?: string,
): Promise<{ pages: ListedPage[]; more: boolean }> {
	const root = `/${org}/${site}`;
	const pages: ListedPage[] = [];
	let folders = [root];
	while (folders.length > 0 && pages.length < MAX_PAGES) {
		const entries = (await inBatches(folders, (f) => listFolder(f, token))).flat();
		for (const e of entries) {
			if (e.ext !== "html") continue;
			const at = e.path.slice(root.length).replace(/\.html$/, "");
			pages.push({
				at,
				path: at,
				title: null,
				state: null,
				modified: e.lastModified ? new Date(e.lastModified).toISOString() : null,
				modifiedBy: null,
				published: null,
				editor: daEditUrl(org, site, at),
			});
		}
		folders = entries.filter((e) => !e.ext).map((e) => e.path);
	}
	pages.sort((a, b) => a.at.localeCompare(b.at));
	return {
		pages: pages.slice(0, MAX_PAGES),
		more: folders.length > 0 || pages.length > MAX_PAGES,
	};
}

/** Which DA pages the live site has. One it won't say about, as on a protected site, keeps no state. */
export async function withLiveState(pages: ListedPage[], live: string): Promise<ListedPage[]> {
	return inBatches(pages, async (page) => {
		// The page's own content: the whole page's date also moves with the code.
		const res = await fetch(`${live}${page.at}.plain.html`, {
			method: "HEAD",
			signal: AbortSignal.timeout(15_000),
		}).catch(() => null);
		if (res?.status === 404) return { ...page, state: pageState(page.modified, null) };
		const date = res?.ok ? res.headers.get("last-modified") : null;
		if (!date) return page;
		const published = new Date(date).toISOString();
		return { ...page, published, state: pageState(page.modified, published) };
	});
}
