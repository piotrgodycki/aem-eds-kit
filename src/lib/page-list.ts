/** The site's pages as `eds content list` gives them, the same for DA and AEM. */

/** live: published as it is now. changed: published, then changed. new: never published. */
export type PageState = "live" | "changed" | "new";

export interface ListedPage {
	/** Its place in the tree of pages, from the site's root, e.g. /en/blog/post. */
	at: string;
	/** Its path on the site, as the other `eds content` commands take it. Null when it has none. */
	path: string | null;
	/** Null in DA, whose list has only file names. */
	title: string | null;
	/** Null when the site didn't say. */
	state: PageState | null;
	/** ISO times. */
	modified: string | null;
	modifiedBy: string | null;
	published: string | null;
	/** The page in the Universal Editor or DA. */
	editor: string;
}

export interface PageList {
	source: "aem" | "da";
	pages: ListedPage[];
	/** The site has more pages than eds reads. */
	more: boolean;
}

/** A page's state from when it was last changed and published. */
export function pageState(modified: string | null, published: string | null): PageState {
	if (!published) return "new";
	return modified && Date.parse(modified) > Date.parse(published) ? "changed" : "live";
}
