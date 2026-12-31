import { type AdminSite, adminFetch } from "./admin-api.js";
import type { SitemapConfig } from "./sitemap.js";

/**
 * A site's own settings, kept by Edge Delivery's configuration service. A site
 * that has them there ignores the files of the same name in its repository.
 */

/** How long to wait for the pages to be indexed again. */
const INDEXING_MS = 120_000;
const POLL_MS = 3_000;

const contentPath = ({ org, site }: AdminSite, file: string) =>
	`/config/${org}/sites/${site}/content/${file}`;

const FILES = [
	["query", "query.yaml"],
	["sitemap", "sitemap.yaml"],
] as const;

/** The site's settings, a file it doesn't have as null. Throws when they can't be read. */
export async function readSiteConfig(site: AdminSite): Promise<SitemapConfig> {
	const config: SitemapConfig = { query: null, sitemap: null };
	for (const [key, file] of FILES) {
		const res = await adminFetch(contentPath(site, file));
		if (res.ok) config[key] = await res.text();
		else if (res.status !== 404) throw new Error(refused("read", res));
	}
	return config;
}

/** Changes only the files the site keeps itself. One it lacks is read from the repository, and is right after the merge. */
export async function writeSiteConfig(
	site: AdminSite,
	before: SitemapConfig,
	next: { query: string; sitemap: string },
): Promise<void> {
	for (const [key, file] of FILES) {
		if (before[key] === null || before[key] === next[key]) continue;
		const res = await adminFetch(contentPath(site, file), {
			method: "POST",
			headers: { "Content-Type": "text/yaml" },
			body: next[key],
		});
		if (!res.ok) throw new Error(refused("change", res));
	}
}

/** Index every published page again, then make the sitemaps from that. */
export async function rebuildSitemaps(site: AdminSite, paths: string[]): Promise<void> {
	const at = `${site.org}/${site.site}/main`;
	const started = await adminFetch(`/index/${at}/*`, { method: "POST" });
	if (!started.ok) throw new Error(refused("index", started));
	const { links } = (await started.json().catch(() => ({}))) as { links?: { self?: string } };
	if (links?.self) await jobEnd(new URL(links.self).pathname);
	for (const path of paths) {
		const res = await adminFetch(`/sitemap/${at}${path}`, { method: "POST" });
		if (!res.ok) throw new Error(refused("make the sitemap of", res));
	}
}

/** A sitemap made before the pages are indexed again would hold the old ones. */
async function jobEnd(job: string): Promise<void> {
	for (const end = Date.now() + INDEXING_MS; Date.now() < end; ) {
		const res = await adminFetch(job);
		if (!res.ok) throw new Error(refused("read", res));
		if (((await res.json()) as { state?: string }).state === "stopped") return;
		await new Promise((done) => setTimeout(done, POLL_MS));
	}
	throw new Error(
		"The site has the new settings, but AEM is still indexing its pages. Run eds sitemap apply again in a few minutes.",
	);
}

function refused(what: string, res: Response): string {
	if (res.status === 401)
		return "AEM needs a token for this site: set EDS_ADMIN_TOKEN to your token or an admin API key.";
	if (res.status === 403)
		return `Your role on this site doesn't allow you to ${what} its settings. Ask for the admin role.`;
	return `AEM couldn't ${what} the site: ${res.headers.get("x-error") ?? `HTTP ${res.status}`}`;
}
