/**
 * What an EDS page runs in each of its three loading phases, read from
 * scripts/scripts.js (loadEager, loadLazy, loadDelayed) and scripts/delayed.js:
 *
 *   eager    before the first paint: decides LCP, so it holds only what the page needs to show
 *   lazy     right after: the rest of the page (header, footer, sections, lazy styles)
 *   delayed  about 3 s after load: martech, tag managers, chat and the rest
 *
 * A third party in eager or lazy is flagged, since it slows the page down.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";

interface PhaseCall {
	name: string;
	/** Where it comes from: the file that defines it, e.g. aem.js. */
	file: string;
	/** The file in the project to open for it, e.g. scripts/aem.js. */
	path: string;
	/** The line in `path` that defines it, or that calls it when the project doesn't define it. */
	line: number;
	warn?: string;
}

export interface Phases {
	eager: PhaseCall[];
	lazy: PhaseCall[];
	delayed: PhaseCall[];
}

/** Names that look like a third party: tag managers, analytics, consent, chat, pixels. */
const THIRD_PARTY =
	/consent|onetrust|cookiebot|cookie|gtm|gtag|tagmanager|analytics|launch|martech|pixel|hotjar|clarity|chat|intercom|zendesk|loadScript/i;

/** Calls that are language or DOM plumbing, not a step of the page. */
const IGNORED = new Set([
	"if",
	"for",
	"while",
	"switch",
	"catch",
	"function",
	"return",
	"typeof",
	"import",
	"require",
	"setTimeout",
	"setInterval",
	"Promise",
	"Array",
	"Object",
	"String",
	"Number",
	"Boolean",
	"JSON",
	"Math",
	"Date",
	"URL",
	"URLSearchParams",
	"fetch",
	"then",
	"resolve",
	"reject",
	"await",
	"async",
]);

/** The body of `function <name>(…) { … }` (async or not); null when it isn't there. */
export function functionBody(js: string, name: string): string | null {
	const m = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\([^)]*\\)\\s*\\{`).exec(js);
	if (!m) return null;
	let depth = 0;
	for (let i = m.index + m[0].length - 1; i < js.length; i++) {
		if (js[i] === "{") depth++;
		else if (js[i] === "}" && --depth === 0) return js.slice(m.index + m[0].length, i);
	}
	return null;
}

/** The functions a piece of code runs by name (not methods), in order, each once. */
export function callsIn(code: string): string[] {
	const out: string[] = [];
	// A call, or a function handed on to run next: .then(loadGTM).
	for (const m of code.matchAll(
		/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(|\.then\(\s*([A-Za-z_$][\w$]*)\s*\)/g,
	)) {
		const name = m[1] ?? m[2];
		if (!IGNORED.has(name) && !out.includes(name)) out.push(name);
	}
	return out;
}

/** What each imported name is imported from, as written, e.g. { loadHeader: "./aem.js" }. */
function importSources(js: string): Record<string, string> {
	const from: Record<string, string> = {};
	for (const m of js.matchAll(/import\s+([^'"]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
		const names = m[1].replace(/[{}]/g, ",").split(",");
		for (const n of names) {
			const local = n
				.trim()
				.split(/\s+as\s+/)
				.pop()
				?.trim();
			if (local && /^[A-Za-z_$][\w$]*$/.test(local)) from[local] = m[2];
		}
	}
	return from;
}

/** Which file each imported name comes from, e.g. { loadHeader: "aem.js" }. */
export function importsOf(js: string): Record<string, string> {
	return Object.fromEntries(
		Object.entries(importSources(js)).map(([name, source]) => [name, path.posix.basename(source)]),
	);
}

/** The line of the first match, counted from 1, or 0 when there is none. */
function lineOf(js: string, pattern: RegExp): number {
	const m = pattern.exec(js);
	return m ? js.slice(0, m.index).split("\n").length : 0;
}

/** A name as a pattern that matches only itself: `$` is allowed in a name. */
function literal(name: string): string {
	return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The line that defines `name` as a function or a variable, or 0 when the file doesn't. */
function definitionLine(js: string, name: string): number {
	const n = literal(name);
	return lineOf(js, new RegExp(`\\bfunction\\s+${n}\\s*\\(|\\b(?:const|let|var)\\s+${n}\\s*=`));
}

/** The first line that runs `name`, or 0. */
function callLine(js: string, name: string): number {
	const n = literal(name);
	return lineOf(js, new RegExp(`(?<![.\\w$])${n}\\s*\\(|\\.then\\(\\s*${n}\\s*\\)`));
}

/** Top-level code: the file without its function declarations, which only run when called. */
function topLevel(js: string): string {
	let out = js;
	for (;;) {
		const m = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/.exec(out);
		if (!m) return out;
		const body = functionBody(out.slice(m.index), m[1]);
		const end = m.index + m[0].length + (body?.length ?? 0) + 1;
		out = out.slice(0, m.index) + out.slice(body === null ? m.index + m[0].length : end);
	}
}

/** One file of the project as the phases read it. */
interface Source {
	/** Its path in the project, e.g. scripts/scripts.js. */
	path: string;
	js: string;
}

type Read = (rel: string) => Promise<string>;

/**
 * Where to open `name`: the line that defines it, in the file it is imported from or in
 * the calling file. What the project doesn't define (a global, a package, a default
 * import under another name) points at the line that calls it.
 */
async function placeOf(name: string, own: Source, read: Read) {
	const source = importSources(own.js)[name];
	if (source?.startsWith(".")) {
		const target = path.posix.join(path.posix.dirname(own.path), source);
		const line = definitionLine(await read(target), name);
		if (line) return { path: target, line };
	}
	const line = definitionLine(own.js, name) || callLine(own.js, name) || 1;
	return { path: own.path, line };
}

function describe(calls: string[], own: Source, phase: keyof Phases, read: Read) {
	const from = importsOf(own.js);
	return Promise.all(
		calls.map(async (name): Promise<PhaseCall> => {
			const file = from[name] ?? path.posix.basename(own.path);
			const third = THIRD_PARTY.test(name) || THIRD_PARTY.test(file);
			const warn =
				third && phase === "eager"
					? "A third party here slows LCP: move it to Delayed."
					: third && phase === "lazy"
						? "Third parties belong in Delayed, after the page has loaded."
						: undefined;
			return { name, file, ...(await placeOf(name, own, read)), ...(warn ? { warn } : {}) };
		}),
	);
}

/** The project's three phases; null when scripts/scripts.js has none of them. */
export async function readPhases(root: string): Promise<Phases | null> {
	const read: Read = (rel) => readFile(path.join(root, rel), "utf-8").catch(() => "");
	const scripts: Source = { path: "scripts/scripts.js", js: await read("scripts/scripts.js") };
	const eager = functionBody(scripts.js, "loadEager");
	const lazy = functionBody(scripts.js, "loadLazy");
	const delayedFn = functionBody(scripts.js, "loadDelayed");
	if (eager === null && lazy === null && delayedFn === null) return null;
	const delayedJs: Source = {
		path: "scripts/delayed.js",
		js: /delayed\.js/.test(delayedFn ?? "") ? await read("scripts/delayed.js") : "",
	};
	const delayed = [
		...(await describe(callsIn(delayedFn ?? ""), scripts, "delayed", read)),
		...(await describe(callsIn(topLevel(delayedJs.js)), delayedJs, "delayed", read)),
	];
	return {
		eager: await describe(callsIn(eager ?? ""), scripts, "eager", read),
		lazy: await describe(callsIn(lazy ?? ""), scripts, "lazy", read),
		delayed: delayed.filter((c, i) => delayed.findIndex((d) => d.name === c.name) === i),
	};
}
