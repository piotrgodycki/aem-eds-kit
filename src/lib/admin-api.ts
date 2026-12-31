import { logger } from "./logger.js";

const ADMIN_BASE = "https://admin.hlx.page";

export interface AdminApiConfig extends AdminSite {
	ref?: string;
}

export interface AdminApiResult {
	ok: boolean;
	status: number;
	path: string;
	previewUrl?: string;
	liveUrl?: string;
	message?: string;
}

/**
 * The person's own token, so their role on the site (author previews, publish
 * puts pages live) decides what they may do. An admin API key works too.
 * No Content-Type here: the Admin API answers 400 to a JSON request without a body.
 */
function adminHeaders(): Record<string, string> {
	const token = process.env.EDS_ADMIN_TOKEN?.trim();
	return token ? { "X-Auth-Token": token } : {};
}

export interface AdminSite {
	org: string;
	site: string;
}

/** One call to the Admin API with the person's token. */
export const adminFetch = (path: string, init: RequestInit = {}): Promise<Response> =>
	fetch(`${ADMIN_BASE}${path}`, {
		...init,
		headers: { ...adminHeaders(), ...(init.headers as Record<string, string> | undefined) },
	});

type AdminAction = "preview" | "live" | "cache";

const NOT_ALLOWED: Record<AdminAction, string> = {
	preview: "Your role on this site doesn't allow previewing. Ask for the author role",
	live: "Your role on this site doesn't allow publishing. A developer with the publish role can publish it",
	cache: "Your role on this site doesn't allow clearing the cache. Ask an admin of the site",
};

/** Why AEM said no, in words a content author can act on; null for any other failure. */
export function refusal(action: AdminAction, status: number): string | null {
	if (status === 401)
		return "AEM needs a token for this site: set EDS_ADMIN_TOKEN to your token or an admin API key";
	return status === 403 ? NOT_ALLOWED[action] : null;
}

async function adminRequest(
	action: AdminAction,
	config: AdminApiConfig,
	pagePath: string,
): Promise<AdminApiResult> {
	const ref = config.ref || "main";
	const normalizedPath = pagePath.startsWith("/") ? pagePath : `/${pagePath}`;
	const url = `${ADMIN_BASE}/${action}/${config.org}/${config.site}/${ref}${normalizedPath}`;

	logger.debug(`POST ${url}`);

	// No connection is a failed request like any other: a page just saved stays saved.
	const response = await fetch(url, { method: "POST", headers: adminHeaders() }).catch(() => null);
	if (!response)
		return {
			ok: false,
			status: 0,
			path: normalizedPath,
			message: `No connection to ${new URL(ADMIN_BASE).host}`,
		};

	const body = await response.json().catch(() => ({}));
	const data = body as Record<string, Record<string, string>>;

	if (!response.ok) {
		return {
			ok: false,
			status: response.status,
			path: normalizedPath,
			message:
				refusal(action, response.status) ??
				((body as Record<string, string>).message ||
					response.headers.get("x-error") ||
					`HTTP ${response.status}`),
		};
	}

	return {
		ok: true,
		status: response.status,
		path: normalizedPath,
		previewUrl: data.preview?.url,
		liveUrl: data.live?.url,
	};
}

export async function previewPage(
	config: AdminApiConfig,
	pagePath: string,
): Promise<AdminApiResult> {
	return adminRequest("preview", config, pagePath);
}

export async function publishPage(
	config: AdminApiConfig,
	pagePath: string,
): Promise<AdminApiResult> {
	return adminRequest("live", config, pagePath);
}

/** Clears the page from Edge Delivery's cache, and from the CDN in front of it when push invalidation is set up. */
export async function clearPage(config: AdminApiConfig, pagePath: string): Promise<AdminApiResult> {
	return adminRequest("cache", config, pagePath);
}

export async function previewPages(
	config: AdminApiConfig,
	paths: string[],
): Promise<AdminApiResult[]> {
	return Promise.all(paths.map((p) => previewPage(config, p)));
}

export async function publishPages(
	config: AdminApiConfig,
	paths: string[],
): Promise<AdminApiResult[]> {
	return Promise.all(paths.map((p) => publishPage(config, p)));
}
