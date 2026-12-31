import { type Document, isAlias, isScalar, parseDocument, visit } from "yaml";

/**
 * The two files that decide what a site's sitemap holds: helix-query.yaml (the
 * index of its pages) and helix-sitemap.yaml (the sitemaps made from an index).
 * Without them Edge Delivery lists every published document, the header and the
 * footer included.
 */

export const QUERY_FILE = "helix-query.yaml";
export const SITEMAP_FILE = "helix-sitemap.yaml";
/** Written by hand and served as they are, so they hide the ones Edge Delivery makes. */
export const STATIC_FILES = ["sitemap.xml", "sitemap-index.xml"];

export type ConfigSource = "site" | "repository" | "none";

export interface SitemapConfig {
	/** The YAML as written, or null without a file. */
	query: string | null;
	sitemap: string | null;
}

export interface SitemapChanges {
	/** Paths and patterns to leave out, e.g. /nav or /fragments/**. */
	exclude: string[];
	/** Pages that must be in it. */
	include: string[];
	/** The host its addresses use, when the site's own setting isn't right. */
	domain?: string;
	/** Have Edge Delivery write /sitemap-index.xml too. */
	index?: boolean;
}

interface QueryIndex {
	include?: string | string[];
	exclude?: string | string[];
	target?: string;
	properties?: Record<string, unknown>;
}
interface Feed {
	source?: string;
	destination?: string;
}
interface Sitemaps {
	sitemaps?: Record<string, Feed & { lastmod?: string; languages?: Record<string, Feed> }>;
}

/** Edge Delivery leaves noindex pages out of a sitemap only when the index has this property. */
const ROBOTS = {
	select: 'head > meta[name="robots"]',
	value: 'attribute(el, "content")',
};
const DATE_FORMAT = "YYYY-MM-DD";
const LAST_MODIFIED = {
	select: "none",
	value: 'parseTimestamp(headers["last-modified"], "ddd, DD MMM YYYY hh:mm:ss GMT")',
};
/** Published like pages on almost every site, but only shown inside them. */
const NEVER_LISTED = ["/nav", "/footer", "/fragments/**"];
/** Keys written with nothing after them are the same as left out, but nothing can be added under them. */
const OPTIONAL_KEYS = new Set([
	"target",
	"indices",
	"sitemaps",
	"properties",
	"include",
	"exclude",
	"languages",
]);
const DEFAULT_TARGET = "/query-index.json";

const asList = (v: string | string[] | undefined) =>
	v === undefined ? [] : Array.isArray(v) ? v : [v];

/** An index with no include holds every page. */
const included = (index: QueryIndex) => (index.include ? asList(index.include) : ["/**"]);

/** Whether a pattern of the index matches a path. `*` stays inside one folder, `**` doesn't. */
const matches = (pattern: string, path: string) =>
	new RegExp(
		`^${pattern
			.split(/(\*+)/)
			.map((part) =>
				part === "*"
					? "[^/*]*"
					: part[0] === "*"
						? ".*"
						: part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"),
			)
			.join("")}$`,
	).test(path);

/** Whether two patterns may match the same page, judged by what comes before their first `*`. */
function mayMeet(one: string, other: string): boolean {
	const [a, b] = [one, other].map((p) => p.split("*")[0]);
	return a.startsWith(b) || b.startsWith(a);
}

const holds = (index: QueryIndex, path: string) =>
	included(index).some((p) => matches(p, path)) &&
	!asList(index.exclude).some((p) => matches(p, path));

/** An index's target may be written with or without its .json. */
const sameTarget = (a = "", b = "") => a.replace(/\.json$/, "") === b.replace(/\.json$/, "");
const folderOf = (target: string) => target.slice(0, target.lastIndexOf("/") + 1);

function parse(file: string, text: string | null): Document {
	const doc = parseDocument(text?.trim() ? text : "version: 1\n", { merge: true });
	if (doc.errors.length) throw new Error(`${file} isn't valid YAML: ${doc.errors[0].message}`);
	visit(doc, {
		Pair: (_, { key, value }) => {
			const empty = value === null || (isScalar(value) && value.value === null);
			return empty && OPTIONAL_KEYS.has(String(key)) ? visit.REMOVE : undefined;
		},
	});
	return doc;
}

/** What each sitemap is made from and where it goes, one entry per language. */
function feeds(doc: Document): Feed[] {
	const { sitemaps } = doc.toJS() as Sitemaps;
	return Object.values(sitemaps ?? {}).flatMap((s) => Object.values(s.languages ?? { all: s }));
}

/** The addresses of the sitemaps the settings make, each once. */
export const destinations = (sitemap: string): string[] => [
	...new Set(feeds(parse(SITEMAP_FILE, sitemap)).flatMap((f) => f.destination ?? [])),
];

const indices = (doc: Document): Array<[string, QueryIndex]> =>
	Object.entries((doc.toJS() as { indices?: Record<string, QueryIndex | null> }).indices ?? {}).map(
		([name, index]) => [name, index ?? {}],
	);

/** The parts of pages in each folder an index holds: /en/nav for /en/**. */
const partsIn = (index: QueryIndex) =>
	included(index)
		.filter((p) => /^[^*]*\/\*\*$/.test(p))
		.flatMap((p) => NEVER_LISTED.map((part) => `${p.slice(0, -3)}${part}`));

/** Which index the only sitemap is made from: one that holds every page, or a new one. */
function mainSource(query: Document): string {
	const all = indices(query).map(([, index]) => index);
	const main =
		all.find((i) => sameTarget(i.target, DEFAULT_TARGET)) ??
		all.find((i) => i.target && included(i).includes("/**"));
	return main?.target ?? DEFAULT_TARGET;
}

/**
 * Both files with the changes in them. What was there stays, comments included.
 * `leftOut` names the pages asked for that the settings still keep out.
 */
export function changeSitemap(
	config: SitemapConfig,
	changes: SitemapChanges,
): { query: string; sitemap: string; leftOut: string[] } {
	const query = parse(QUERY_FILE, config.query);
	const sitemap = parse(SITEMAP_FILE, config.sitemap);
	for (const [file, doc] of [
		[QUERY_FILE, query],
		[SITEMAP_FILE, sitemap],
	] as const)
		visit(doc, {
			Node: (_, node) => {
				// A change to one index would also reach, or cut off, the ones that share its settings.
				if (isAlias(node))
					throw new Error(`${file} repeats settings with *${node.source}. Write them out first.`);
			},
		});

	if (!feeds(sitemap).length) {
		sitemap.setIn(
			["sitemaps", "default"],
			sitemap.createNode({
				source: mainSource(query),
				destination: "/sitemap.xml",
				lastmod: DATE_FORMAT,
			}),
		);
	}
	// A source can also be another site's sitemap, which has no index here.
	const sources = new Set(
		feeds(sitemap).flatMap((f) =>
			f.source?.startsWith("/") && !f.source.endsWith(".xml") ? f.source : [],
		),
	);
	for (const source of sources) {
		if (indices(query).some(([, index]) => sameTarget(index.target, source))) continue;
		const taken = new Set(indices(query).map(([name]) => name));
		const wanted = folderOf(source).split("/").filter(Boolean).join("-") || "default";
		query.setIn(
			["indices", taken.has(wanted) ? `${wanted}-sitemap` : wanted],
			query.createNode({
				include: [`${folderOf(source)}**`],
				target: source,
				properties: { lastModified: LAST_MODIFIED, robots: ROBOTS },
			}),
		);
	}

	const used = () =>
		indices(query).filter(([, index]) => [...sources].some((s) => sameTarget(index.target, s)));
	const sitemapNames = () => Object.entries((sitemap.toJS() as Sitemaps).sitemaps ?? {});
	for (const [name, { lastmod }] of sitemapNames())
		if (!lastmod) sitemap.setIn(["sitemaps", name, "lastmod"], DATE_FORMAT);
	for (const [name, index] of used()) {
		// The sitemap's dates come from here.
		if (!index.properties?.lastModified)
			query.setIn(["indices", name, "properties", "lastModified"], query.createNode(LAST_MODIFIED));
		if (!index.properties?.robots)
			query.setIn(["indices", name, "properties", "robots"], query.createNode(ROBOTS));
		const exclude = asList(index.exclude);
		const added = [...new Set([...partsIn(index), ...changes.exclude])].filter(
			(path) =>
				included(index).some((p) => mayMeet(p, path)) && !exclude.some((p) => matches(p, path)),
		);
		if (added.length)
			query.setIn(["indices", name, "exclude"], query.createNode([...exclude, ...added]));
	}
	for (const path of changes.include) {
		if (used().some(([, index]) => included(index).some((p) => matches(p, path)))) continue;
		// With an index for each language, the page belongs to the one of its own folder.
		const [name, index] =
			used()
				.filter(([, i]) => path.startsWith(folderOf(i.target ?? "/")))
				.sort(([, a], [, b]) => (b.target ?? "").length - (a.target ?? "").length)[0] ?? [];
		if (name)
			query.setIn(
				["indices", name, "include"],
				query.createNode([...asList(index?.include), path]),
			);
	}

	if (changes.domain)
		for (const [name] of sitemapNames())
			sitemap.setIn(["sitemaps", name, "origin"], `https://${changes.domain}`);
	if (changes.index)
		sitemap.setIn(
			["index"],
			sitemap.createNode([...new Set(feeds(sitemap).flatMap((f) => f.destination ?? []))]),
		);

	return {
		query: written(query, config.query),
		sitemap: written(sitemap, config.sitemap),
		leftOut: changes.include.filter((path) => !used().some(([, index]) => holds(index, path))),
	};
}

/** Unchanged settings keep the exact text they had, so they don't show as a change. */
function written(doc: Document, before: string | null): string {
	const text = doc.toString({ lineWidth: 0 });
	return before && text === parseDocument(before).toString({ lineWidth: 0 }) ? before : text;
}

/** What each index leaves out and records, and each sitemap's languages, by name. */
function namesIn({ query, sitemap }: SitemapConfig): string[] {
	const { sitemaps } = parse(SITEMAP_FILE, sitemap).toJS() as Sitemaps;
	return [
		...indices(parse(QUERY_FILE, query)).flatMap(([name, { exclude, properties }]) => [
			`index ${name}`,
			...asList(exclude).map((path) => `index ${name} without ${path}`),
			...Object.keys(properties ?? {}).map((property) => `${property} in index ${name}`),
		]),
		...Object.entries(sitemaps ?? {}).flatMap(([name, { languages }]) => [
			`sitemap ${name}`,
			...Object.keys(languages ?? {}).map((language) => `sitemap ${name} in ${language}`),
		]),
	];
}

/** What the site has that the new settings lack, and would lose. */
export function lostNames(site: SitemapConfig, next: SitemapConfig): string[] {
	const kept = new Set(namesIn(next));
	return namesIn(site).filter((name) => !kept.has(name));
}
