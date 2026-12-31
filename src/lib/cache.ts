import { type AdminApiConfig, clearPage } from "./admin-api.js";

/**
 * Clearing published pages from the caches in front of a site, and looking at
 * what its domain serves after. The Admin API clears Edge Delivery's own cache, and the
 * CDN in front follows only where push invalidation is set up, hence the look. Adobe's CDN
 * of an AEM as a Cloud Service environment also takes a PURGE with a key, soft or for all:
 * experienceleague.adobe.com, "Purging the CDN cache".
 */

export interface ClearedPage {
	path: string;
	ok: boolean;
	status: number;
	message?: string;
	served?: "same" | "different" | "unknown";
}

/** A CDN can take a few seconds to drop its copy, and a soft one serves it once more. */
const LOOKS = 4;
const WAIT_MS = 2_000;

/**
 * A page's path from a path or from a link copied in the browser, whose query and
 * anchor aren't part of the page. Null for one that isn't a single page: what a
 * `*` would clear isn't documented, so it is never sent.
 */
export function pagePath(typed: string): string | null {
	const text = typed.trim();
	const link = /^https?:\/\//i.test(text);
	const path = link ? (URL.canParse(text) ? new URL(text).pathname : "") : text;
	if (!path.startsWith("/") || path.startsWith("//") || /[\s*?#\\%]/.test(path)) return null;
	if (path.split("/").some((part) => part === "." || part === "..")) return null;
	return path.replace(/\/index$/, "/");
}

/** The page's content. The rest of the page names the host it was asked on, so it always differs. */
async function mainOf(url: string): Promise<string | null> {
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
		return res.ok ? ((await res.text()).match(/<main[\s>][\s\S]*<\/main>/i)?.[0] ?? null) : null;
	} catch {
		return null;
	}
}

async function servedAt(
	domain: string,
	origin: string,
	path: string,
	waitMs: number,
): Promise<ClearedPage["served"]> {
	for (let look = 1; ; look++) {
		const [here, there] = await Promise.all([
			mainOf(`https://${domain}${path}`),
			mainOf(`https://${origin}${path}`),
		]);
		if (here === null || there === null) return "unknown";
		if (here === there) return "same";
		if (look === LOOKS) return "different";
		await new Promise((resolve) => setTimeout(resolve, waitMs));
	}
}

/**
 * One PURGE to Adobe's CDN in front of the domain, with the purge key set in Cloud Manager.
 * A redirect isn't followed: it would take the key to another host.
 */
async function purge(domain: string, path: string, key: string, how: "soft" | "all") {
	const res = await fetch(`https://${domain}${path}`, {
		method: "PURGE",
		headers: { "X-AEM-Purge-Key": key, "X-AEM-Purge": how },
		redirect: "manual",
		signal: AbortSignal.timeout(15_000),
	}).catch(() => null);
	if (res?.ok) return { path, ok: true, status: res.status };
	const message = !res
		? `No connection to ${domain}`
		: res.status === 401 || res.status === 403
			? `${domain} refused the purge key. It has to be the one in the CDN's settings in Cloud Manager`
			: `${domain} answered ${res.status}. Only Adobe's CDN of an AEM as a Cloud Service environment can do this`;
	return { path, ok: false, status: res?.status ?? 0, message };
}

export type Clearing =
	/** The old copy goes at once, through the Admin API: any site, any CDN with push invalidation. */
	| { how: "hard"; paths: string[]; domain?: string }
	/** The old copy is served until the new one is there. Adobe's CDN only. */
	| { how: "soft"; paths: string[]; domain: string; key: string }
	/** Everything on the domain. Adobe's CDN only. */
	| { how: "all"; domain: string; key: string };

/** Clears what was asked for and, with a domain, says whether it now serves what the live origin serves. */
export async function clearCache(
	config: AdminApiConfig,
	what: Clearing,
	waitMs = WAIT_MS,
): Promise<ClearedPage[]> {
	const { domain } = what;
	const cleared: ClearedPage[] = [];
	// One after the other: the Admin API limits how many calls a second it takes.
	for (const path of what.how === "all" ? ["/"] : what.paths) {
		if (what.how === "hard") {
			const { ok, status, message } = await clearPage(config, path);
			cleared.push({ path, ok, status, ...(message ? { message } : {}) });
		} else cleared.push(await purge(what.domain, path, what.key, what.how));
	}
	const origin = `${config.ref || "main"}--${config.site}--${config.org}.aem.live`;
	return Promise.all(
		cleared.map(async (page) =>
			page.ok && domain
				? { ...page, served: await servedAt(domain, origin, page.path, waitMs) }
				: page,
		),
	);
}
