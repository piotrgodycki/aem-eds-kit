/**
 * The domains a project is known by, which may have RUM data: its production
 * domain, read from the live site, and the repository's own aem.live and aem.page
 * addresses. Adobe has no list of domains with RUM data that can be read without
 * a domain key, so these are candidates for the person to pick from.
 */

import { hostName } from "./cdn.js";
import { githubRepo, previewUrl } from "./draft-branch.js";
import { originUrl } from "./git.js";
import { fetchText } from "./site-sample.js";

export interface RumSite {
	host: string;
	/** Where the domain is known from, in a few words. */
	from: string;
}

type Fetch = (url: string) => Promise<string | null>;

/** Adobe's own hosts for a repository, which aren't a production domain. */
const ADOBE_HOST = /\.(aem|hlx)\.(live|page)$/;

/** The hosts a page names as its own: the canonical link of a page, the first page of a sitemap. */
function namedHosts(text: string | null): string[] {
	const canonical = text?.match(/<link[^>]+rel=["']canonical["'][^>]*>/i)?.[0];
	const links = [
		canonical?.match(/href=["']([^"']+)["']/i)?.[1],
		text?.match(/<loc>([^<]+)<\/loc>/i)?.[1],
	];
	return links.map((link) => hostName(link)).filter((host): host is string => !!host);
}

/** The project's candidates, the production domain first. Empty without a GitHub remote. */
export async function rumSites(root: string, get: Fetch = fetchText): Promise<RumSite[]> {
	const url = await originUrl(root);
	const remote = url && githubRepo(url);
	if (!remote) return [];
	const preview = previewUrl(remote, "main");
	const live = preview.replace(".aem.page/", ".aem.live/");
	const pages = await Promise.all([get(live), get(new URL("sitemap.xml", live).href)]);
	const production = [...new Set(pages.flatMap(namedHosts))].filter((h) => !ADOBE_HOST.test(h));
	return [
		...production.map((host) => ({ host, from: "the live site's own address" })),
		{ host: new URL(live).host, from: "the repository on aem.live" },
		{ host: new URL(preview).host, from: "the repository's preview" },
	];
}
