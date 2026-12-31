import { type AdminApiConfig, clearPage } from "./admin-api.js";

/**
 * Clearing published pages from the caches in front of a site, and looking at
 * what its domain serves after. A page is cleared from Edge Delivery's own cache.
 * The CDN in front follows only where push invalidation is set up, hence the look.
 */

export interface ClearedPage {
	path: string;
	ok: boolean;
	status: number;
	message?: string;
	served?: "same" | "different" | "unknown";
}

/** A CDN can take a few seconds to drop its copy. */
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

/** Clears each page and, with a domain, says whether it now serves what the live origin serves. */
export function clearPages(
	config: AdminApiConfig,
	paths: string[],
	domain?: string,
	waitMs = WAIT_MS,
): Promise<ClearedPage[]> {
	const origin = `${config.ref || "main"}--${config.site}--${config.org}.aem.live`;
	return Promise.all(
		paths.map(async (path) => {
			const { ok, status, message } = await clearPage(config, path);
			const page = { path, ok, status, ...(message ? { message } : {}) };
			return ok && domain
				? { ...page, served: await servedAt(domain, origin, path, waitMs) }
				: page;
		}),
	);
}
