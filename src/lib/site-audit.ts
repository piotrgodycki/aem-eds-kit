import { XMLParser } from "fast-xml-parser";
import {
	isNoindex,
	namesPart,
	type PageTags,
	readTags,
	type SeoProblem,
	seoProblems,
} from "./page-seo.js";
import { blockedBy } from "./robots.js";

/**
 * One crawl of a site for QA (`eds audit site`): the status of every address and
 * who links to it, the SEO tags of every page, and the sitemap against the pages
 * found. It only sends GET requests, and only to the site itself.
 */

/** Requests at the same time: quick on a small site, polite on a large one. */
const AT_ONCE = 8;
const TIMEOUT_MS = 20_000;
/** A longer chain of redirects is a problem already, wherever it ends. */
const MAX_STEPS = 5;
/** Pages named for an address. The count says how many more there are. */
const LINKED_FROM = 20;
/** Opening one of these could end a session. */
const NOT_OPENED = /\/(log|sign)-?(out|off)(\.\w+)?\/?$/i;
/** Loaded by every page, and written like one, but not a page a visitor opens. */
const PARTS = new Set(["nav", "footer"]);

export interface AuditedAddress {
	path: string;
	/** The first answer's HTTP status, null when there was none. */
	status: number | null;
	/** Where it leads, one entry per redirect. An address on another site is whole. */
	leadsTo: string[];
	/** What is wrong with the redirect: more than one step, back to itself, or an end that doesn't open. */
	problem?: "chain" | "loop" | "broken";
	linkedFrom: string[];
	/** How many pages link to it, those in `linkedFrom` included. */
	links: number;
	inRedirects: boolean;
	inSitemap: boolean;
	/** One of the site's old addresses, which should lead somewhere (`--old`). */
	old: boolean;
}

interface AuditedPage {
	path: string;
	title: string;
	description: string;
	/** Empty when every tag is right. */
	problems: SeoProblem[];
}

interface AuditedSitemap {
	files: Array<{ path: string; status: number | null; addresses: number }>;
	/** Files with more addresses than search engines read. */
	tooLong: string[];
	/** Entries without the date of their last change. */
	undated: number;
	/** Language folders of a site whose sitemap doesn't say which pages are translations. */
	withoutHreflang: string[];
	/** The different addresses in all of them. */
	addresses: number;
	/** Pages that open and may be indexed, but aren't in it. */
	missing: string[];
	/** In it, but they redirect or don't open. */
	broken: Array<{ path: string; status: number | null }>;
	noindex: string[];
	/** In it, but parts of pages: the header, the footer, fragments. */
	parts: string[];
	/** In it, but robots.txt keeps search engines from them. */
	blocked: string[];
	/** Hosts it names other than the one visitors use, with a file that does. */
	otherHosts: Array<{ host: string; file: string }>;
	/** Whether robots.txt names a sitemap. Null on aem.page and aem.live, which serve one that blocks everything. */
	inRobots: boolean | null;
}

export interface SiteAudit {
	origin: string;
	pages: AuditedPage[];
	/** Every address asked for, the pages included. */
	addresses: AuditedAddress[];
	/** Rows of the redirects sheet that can never match an address. */
	deadRedirects: Array<{ source: string; problem: "query" | "wildcard" | "address" }>;
	sitemap: AuditedSitemap;
	/** The site has more addresses than the limit. */
	more: boolean;
}

export interface AuditOptions {
	/** Pages known from the content source, e.g. those `eds content list` calls published. */
	pages?: string[];
	/** Addresses the site had before, e.g. from a search engine's report. */
	old?: string[];
	/** The site's other hosts, e.g. its production domain when a preview is audited. */
	hosts?: string[];
	limit?: number;
	onProgress?: (done: number, found: number) => void;
	fetch?: typeof fetch;
	/** How long to wait before asking again, in ms. */
	retryAfter?: number;
}

interface Answer {
	status: number | null;
	location: string | null;
	text: string | null;
}

interface Found {
	answer: Answer | null;
	tags: PageTags | null;
	linkedFrom: Set<string>;
	inRedirects: boolean;
	inSitemap: boolean;
	old: boolean;
}

/** Search engines read no more of one file. */
const SITEMAP_LIMIT = 50_000;
/** A folder that may be a language or a country: /en, /pt-br, /us. */
const LANGUAGE_FOLDER = /^\/([a-z]{2}(?:-[a-z]{2})?)(?:\/|$)/i;
const languageNames = new Intl.DisplayNames("en", { type: "language", fallback: "none" });
const countryNames = new Intl.DisplayNames("en", { type: "region", fallback: "none" });

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const isRedirect = (status: number | null) => status !== null && status >= 300 && status < 400;
const isAemHost = (host: string) => /\.(aem|hlx)\.(page|live)$/.test(host);

/** /en/ and /en are different addresses in Edge Delivery, but /index and /index.html are the folder's page. */
const pagePath = (path: string) => path.replace(/\/index(\.html)?$/, "/");

function isPart(path: string, named: Set<string>): boolean {
	const names = path.split("/");
	const name = names.at(-1) ?? "";
	return PARTS.has(name) || named.has(name) || names.includes("fragments");
}

export async function auditSite(site: string, options: AuditOptions = {}): Promise<SiteAudit> {
	const { origin, host } = new URL(site);
	const ownHosts = new Set([host, ...(options.hosts ?? [])]);
	// A branch's preview and its live site are the same site.
	if (isAemHost(host))
		ownHosts.add(host.replace(/page$/, "live")).add(host.replace(/live$/, "page"));
	const production = [...ownHosts].filter((h) => !isAemHost(h));
	/** Whether search engines should be sent there. Without a known production domain, a preview can't tell. */
	const isRightHost = (h: string) => (production.length ? production.includes(h) : ownHosts.has(h));
	const limit = options.limit ?? 2000;
	const request = options.fetch ?? fetch;
	const found = new Map<string, Found>();
	const queue: string[] = [];
	let done = 0;
	let more = false;

	/** The path of an address on this site, or null for another site's. */
	const ownPath = (address: string, from: string): string | null => {
		if (!URL.canParse(address, `${origin}${from}`)) return null;
		const url = new URL(address, `${origin}${from}`);
		return /^https?:$/.test(url.protocol) && ownHosts.has(url.host) ? url.pathname : null;
	};

	/** The same for a redirect. One to the same path elsewhere (another host, a query added) is no loop, so it counts as leaving. */
	const redirectPath = (location: string, from: string): string | null => {
		const to = ownPath(location, from);
		if (to === null) return null;
		const samePage = new URL(location, `${origin}${from}`).href === `${origin}${from}`;
		return to !== from || samePage ? to : null;
	};

	const add = (path: string): Found | null => {
		const known = found.get(path);
		if (known) return known;
		if (NOT_OPENED.test(path)) return null;
		if (found.size >= limit) {
			more = true;
			return null;
		}
		const entry: Found = {
			answer: null,
			tags: null,
			linkedFrom: new Set(),
			inRedirects: false,
			inSitemap: false,
			old: false,
		};
		found.set(path, entry);
		queue.push(path);
		return entry;
	};

	const askOnce = async (path: string): Promise<Answer & { retryAfter: number | null }> => {
		try {
			const res = await request(`${origin}${path}`, {
				redirect: "manual",
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			const readable = /text\/html|xml|json|text\/plain/.test(
				res.headers.get("content-type") ?? "",
			);
			if (!readable) await res.body?.cancel();
			return {
				status: res.status,
				location: res.headers.get("location"),
				text: readable ? await res.text() : null,
				retryAfter: Number(res.headers.get("retry-after")) * 1000 || null,
			};
		} catch {
			return { status: null, location: null, text: null, retryAfter: null };
		}
	};
	/** An error is asked about once more: one failure alone may be the network's. "Too many requests" is no answer yet. */
	const ask = async (path: string): Promise<Answer> => {
		let answer = await askOnce(path);
		for (let tries = 1; ; tries++) {
			const { status, retryAfter } = answer;
			const more = status === 429 ? tries < 5 : (status === null || status >= 500) && tries < 2;
			if (!more) return answer;
			await wait(Math.min(retryAfter ?? options.retryAfter ?? 2000, 30_000));
			answer = await askOnce(path);
		}
	};

	const visit = async (path: string) => {
		const entry = found.get(path) as Found;
		const answer = await ask(path);
		entry.answer = { ...answer, text: null };
		done++;
		if (isRedirect(answer.status) && answer.location) {
			const next = redirectPath(answer.location, path);
			if (next) add(next);
		}
		if (answer.status === 200 && !path.includes("?") && /<html[\s>]/i.test(answer.text ?? "")) {
			entry.tags = readTags(answer.text ?? "");
			for (const link of entry.tags.links) {
				const to = ownPath(link, path);
				if (to && to !== path) add(to)?.linkedFrom.add(path);
			}
		}
		options.onProgress?.(done, found.size);
	};

	const home = await ask("/");
	if (home.status === null) throw new Error(`${origin} doesn't answer.`);
	if (home.status === 401 || home.status === 403)
		throw new Error(`${origin} asks to sign in (${home.status}), so it can't be crawled.`);

	add("/");
	const sitemap = await readSitemaps(ask, isRightHost);
	const robotsFile = isAemHost(host) ? null : await ask("/robots.txt");
	const robots = robotsFile && (robotsFile.status === 200 ? (robotsFile.text ?? "") : "");
	const isBlocked = blockedBy(robots ?? "");
	for (const page of options.pages ?? []) {
		const path = ownPath(page, "/");
		if (path) add(pagePath(path));
	}
	for (const path of sitemap.paths) {
		const entry = add(path);
		if (entry) entry.inSitemap = true;
	}
	const redirects = await readRedirects(ask);
	for (const path of redirects.sources) {
		const entry = add(path);
		if (entry) entry.inRedirects = true;
	}
	for (const address of options.old ?? []) {
		if (!ownPath(address, "/")) continue;
		// An old address may differ only in its query: /?p=123.
		const { pathname, search } = new URL(address, origin);
		const entry = add(pathname + search);
		if (entry) entry.old = true;
	}
	// The links most visitors use are in these two, and no page's own HTML has them.
	for (const path of ["/nav", "/footer"]) if ((await ask(path)).status === 200) add(path);

	const worker = async () => {
		for (let path = queue.shift(); path !== undefined; path = queue.shift()) await visit(path);
	};
	// A round ends when the queue is empty, but its last answers may have added more.
	while (queue.length) await Promise.all(Array.from({ length: AT_ONCE }, worker));

	const named = new Set([...found.values()].flatMap((e) => e.tags?.parts ?? []));
	for (const row of await sheetRows(ask, "/metadata.json"))
		for (const [key, value] of Object.entries(row)) if (namesPart(key, value)) named.add(key);
	const pages = [...found].filter(
		(e): e is [string, Found & { tags: PageTags }] =>
			!!e[1].tags &&
			!isPart(e[0], named) &&
			// A link to /index opens the page that / is, which is judged once.
			(pagePath(e[0]) === e[0] || !found.has(pagePath(e[0]))),
	);
	const titles = new Map<string, number>();
	for (const [, { tags }] of pages) titles.set(tags.title, (titles.get(tags.title) ?? 0) + 1);
	const canonicalOf = (path: string, tags: PageTags) =>
		URL.canParse(tags.canonical, `${origin}${path}`)
			? new URL(tags.canonical, `${origin}${path}`)
			: null;
	const isOwnCanonical = (path: string, tags: PageTags) => {
		const canonical = canonicalOf(path, tags);
		return !!canonical && pagePath(canonical.pathname) === pagePath(path);
	};
	const canonicalPath = (path: string, tags: PageTags) => {
		const canonical = canonicalOf(path, tags);
		// A preview may name a production domain that isn't known here.
		const isRight =
			canonical && (isRightHost(canonical.host) || (isAemHost(host) && !production.length));
		return isRight ? pagePath(canonical.pathname) : null;
	};
	const status = (path: string) => found.get(path)?.answer?.status ?? null;
	const visited = sitemap.paths.filter((path) => found.has(path));

	return {
		origin,
		pages: pages.map(([path, { tags }]) => ({
			path,
			title: tags.title,
			description: tags.description,
			problems: seoProblems(tags, {
				path: pagePath(path),
				canonicalPath: canonicalPath(path, tags),
				sameTitle: titles.get(tags.title) ?? 1,
				blocked: isBlocked(path),
			}),
		})),
		addresses: [...found].map(([path, entry]) => ({
			path,
			status: entry.answer?.status ?? null,
			...followed(path, found, redirectPath),
			linkedFrom: [...entry.linkedFrom].slice(0, LINKED_FROM),
			links: entry.linkedFrom.size,
			inRedirects: entry.inRedirects,
			inSitemap: entry.inSitemap,
			old: entry.old,
		})),
		deadRedirects: redirects.dead,
		sitemap: {
			files: sitemap.files,
			tooLong: sitemap.files.filter((f) => f.addresses > SITEMAP_LIMIT).map((f) => f.path),
			undated: sitemap.undated,
			withoutHreflang:
				sitemap.hreflang || !sitemap.files.length
					? []
					: languageFolders(pages.map(([path]) => path)),
			addresses: sitemap.paths.length,
			missing: pages
				.filter(
					([path, { tags, inSitemap }]) =>
						!inSitemap &&
						!isNoindex(tags.robots) &&
						!isBlocked(path) &&
						// Another page's copy doesn't belong in a sitemap.
						(!tags.canonical || isOwnCanonical(path, tags)),
				)
				.map(([path]) => path),
			broken: visited
				.filter((path) => status(path) !== 200)
				.map((path) => ({ path, status: status(path) })),
			noindex: visited.filter((path) => isNoindex(found.get(path)?.tags?.robots ?? "")),
			parts: visited.filter((path) => isPart(path, named)),
			blocked: sitemap.paths.filter(isBlocked),
			otherHosts: sitemap.otherHosts,
			inRobots: robots === null ? null : /^\s*sitemap:/im.test(robots),
		},
		more,
	};
}

/** The folders of a site in several languages. Two must be languages: /ai or /js alone say nothing. */
function languageFolders(paths: string[]): string[] {
	const folders = new Set(
		paths.flatMap((path) => LANGUAGE_FOLDER.exec(path)?.[1].toLowerCase() ?? []),
	);
	const isLanguage = (name: string) => !!languageNames.of(name);
	const isCountry = (name: string) => name.length === 2 && !!countryNames.of(name.toUpperCase());
	if ([...folders].filter(isLanguage).length < 2) return [];
	return [...folders]
		.filter((name) => isLanguage(name) || isCountry(name))
		.sort()
		.map((name) => `/${name}`);
}

/** Where a redirect leads, step by step, and what is wrong with that. */
function followed(
	start: string,
	found: Map<string, Found>,
	redirectPath: (address: string, from: string) => string | null,
): Pick<AuditedAddress, "leadsTo" | "problem"> {
	const leadsTo: string[] = [];
	for (let path = start; ; ) {
		const answer = found.get(path)?.answer;
		if (!answer) return { leadsTo, ...(leadsTo.length > 1 ? { problem: "chain" } : {}) };
		if (!isRedirect(answer.status) || !answer.location) {
			if (leadsTo.length && (answer.status === null || answer.status >= 400))
				return { leadsTo, problem: "broken" };
			return { leadsTo, ...(leadsTo.length > 1 ? { problem: "chain" } : {}) };
		}
		const next = redirectPath(answer.location, path);
		leadsTo.push(next ?? answer.location);
		if (next === null) return { leadsTo, ...(leadsTo.length > 1 ? { problem: "chain" } : {}) };
		if (next === start || leadsTo.indexOf(next) < leadsTo.length - 1)
			return { leadsTo, problem: "loop" };
		if (leadsTo.length >= MAX_STEPS) return { leadsTo, problem: "chain" };
		path = next;
	}
}

type Ask = (path: string) => Promise<Answer>;

/** A published sheet's rows, none when the site has no such sheet. */
async function sheetRows(ask: Ask, path: string): Promise<Array<Record<string, unknown>>> {
	const sheet = await ask(`${path}?limit=5000`);
	if (sheet.status !== 200) return [];
	try {
		const { data } = JSON.parse(sheet.text ?? "") as { data?: unknown };
		return Array.isArray(data) ? data.filter((row) => row && typeof row === "object") : [];
	} catch {
		return [];
	}
}

/** The redirects sheet: the paths Edge Delivery answers with a 301, and the rows it can't use. */
async function readRedirects(ask: Ask) {
	const sources: string[] = [];
	const dead: SiteAudit["deadRedirects"] = [];
	for (const row of await sheetRows(ask, "/redirects.json")) {
		const source = row.Source ?? row.source;
		if (typeof source !== "string" || !source.trim()) continue;
		// Only whole paths are compared. Patterns belong in the CDN, and a query is never looked at.
		if (!source.startsWith("/") || !URL.canParse(source, "https://site"))
			dead.push({ source, problem: "address" });
		else if (source.includes("*")) dead.push({ source, problem: "wildcard" });
		else if (source.includes("?")) dead.push({ source, problem: "query" });
		else sources.push(new URL(source, "https://site").pathname);
	}
	return { sources, dead };
}

const asList = <T>(v: T | T[] | undefined): T[] =>
	v === undefined ? [] : Array.isArray(v) ? v : [v];

/** Asked for without being named anywhere, so a site without one of them has nothing wrong. */
const WELL_KNOWN = ["/sitemap-index.xml", "/sitemap.xml"];

/**
 * The sitemaps and the paths in them. Their addresses may name the production
 * domain while a preview is audited, so they are compared by path, and a host
 * visitors don't use is reported.
 */
async function readSitemaps(ask: Ask, isRightHost: (host: string) => boolean) {
	const parser = new XMLParser();
	const files: AuditedSitemap["files"] = [];
	const paths = new Set<string>();
	const otherHosts = new Map<string, string>();
	const queue = [...WELL_KNOWN];
	const seen = new Set(queue);
	let undated = 0;
	let hreflang = false;

	for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
		const { status, text } = await ask(file);
		if (status !== 200) {
			if (!WELL_KNOWN.includes(file) || status !== 404)
				files.push({ path: file, status, addresses: 0 });
			continue;
		}
		let xml: {
			urlset?: { url?: Array<{ loc?: unknown; lastmod?: unknown; "xhtml:link"?: unknown }> };
			sitemapindex?: { sitemap?: Array<{ loc?: unknown }> };
		} = {};
		try {
			xml = parser.parse(text ?? "");
		} catch {
			// Not XML: it counts as a sitemap with nothing in it.
		}
		const locations = (list: Array<{ loc?: unknown }> | undefined) =>
			asList(list).flatMap(({ loc }) => {
				if (typeof loc !== "string" || !URL.canParse(loc)) return [];
				const url = new URL(loc);
				if (!isRightHost(url.host) && !otherHosts.has(url.host)) otherHosts.set(url.host, file);
				return [url.pathname];
			});
		for (const child of locations(xml.sitemapindex?.sitemap))
			if (!seen.has(child)) {
				seen.add(child);
				queue.push(child);
			}
		for (const entry of asList(xml.urlset?.url)) {
			if (!entry.lastmod) undated++;
			if (entry["xhtml:link"] !== undefined) hreflang = true;
		}
		const listed = locations(xml.urlset?.url);
		for (const path of listed) paths.add(path);
		files.push({ path: file, status, addresses: listed.length });
	}
	return {
		files,
		paths: [...paths],
		undated,
		hreflang,
		otherHosts: [...otherHosts].map(([host, file]) => ({ host, file })),
	};
}
