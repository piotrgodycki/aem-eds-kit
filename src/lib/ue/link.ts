/**
 * Build the deep link that opens a page in the hosted Universal Editor.
 *
 * The editor edits the page on the AEM author: only there do its elements carry
 * the attributes the editor needs, the delivered `aem.page` one has none. The
 * page's path in AEM comes from the project's `paths.json`. No network.
 */

interface Remote {
	owner: string;
	repo: string;
}

/** Parse `owner`/`repo` from a GitHub remote (SSH or HTTPS). Null if not GitHub. */
export function parseRemote(url: string): Remote | null {
	const m = url.trim().match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/i);
	return m ? { owner: m[1], repo: m[2] } : null;
}

/** The EDS preview host for a repo, e.g. `main--repo--owner.aem.page`. */
export function previewHost(owner: string, repo: string, ref = "main"): string {
	return `${ref}--${repo}--${owner}.aem.page`;
}

interface EditorLinkOptions {
	/** The AEM author's host, e.g. `author-p1-e2.adobeaemcloud.com`. */
	author: string;
	/** The page's path in AEM, e.g. `/content/site/products`. */
	contentPath: string;
	/** IMS org slug - prefixes the link so the editor skips the org picker. */
	org?: string;
}

/** The Universal Editor canvas deep link for a page on the AEM author. */
export function editorLink({ author, contentPath, org }: EditorLinkOptions): string {
	const orgSeg = org ? `@${org}/` : "";
	return `https://experience.adobe.com/#/${orgSeg}aem/editor/canvas/${author}${contentPath}.html`;
}

/** The AEM author's host in an address or a bare host. Null when it isn't one. */
export function authorHost(address: string): string | null {
	const m = address
		.trim()
		.match(/^(?:https:\/\/)?(author-[a-z0-9-]+\.adobeaemcloud\.com)(?:\/|$)/i);
	return m ? m[1].toLowerCase() : null;
}

/**
 * A site page's path in AEM, from the `paths.json` mappings (`/content/site/:/`).
 * The longest site path wins. When two AEM folders map to the same one, the
 * deeper wins: `/content/site/en/` over `/content/site/`, as that's where a
 * site with languages keeps its pages.
 */
export function contentPathOf(mappings: string[], page: string): string | null {
	const sitePath = `/${page.trim().replace(/^\/+/, "")}`.replace(/\.html$/i, "");
	const matches = mappings
		.map((mapping) => {
			const [content, site = ""] = mapping.split(":");
			return { content, site };
		})
		.filter(({ content, site }) =>
			site.endsWith("/")
				? content.endsWith("/") && sitePath.startsWith(site)
				: site !== "" && sitePath === site,
		)
		.sort((a, b) => b.site.length - a.site.length || b.content.length - a.content.length);
	const best = matches[0];
	if (!best) return null;
	if (!best.site.endsWith("/")) return best.content;
	const rest = sitePath.slice(best.site.length);
	return `${best.content}${rest === "" || rest.endsWith("/") ? `${rest}index` : rest}`;
}

/**
 * A page's path on the site, from its path in AEM: `contentPathOf` the other way.
 * Null when that path wouldn't lead back to this page, or is a file like /headers.json.
 */
export function sitePathOf(mappings: string[], contentPath: string): string | null {
	const paths = mappings.flatMap((mapping) => {
		const [content, site = ""] = mapping.split(":");
		if (content === contentPath) return [site];
		return content.endsWith("/") && site.endsWith("/") && contentPath.startsWith(content)
			? [site + contentPath.slice(content.length)]
			: [];
	});
	return paths.find((p) => !p.includes(".") && contentPathOf(mappings, p) === contentPath) ?? null;
}
