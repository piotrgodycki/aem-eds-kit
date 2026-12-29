/**
 * The CDN settings a repository holds: the rules of Adobe's own CDN, from the
 * YAML files with `kind: CDN` that Cloud Manager's config pipeline deploys, and
 * the folders `eds cdn setup` wrote. The repository is often not the site's own.
 */
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { type Document, isAlias, isMap, isSeq, LineCounter, parseDocument } from "yaml";
import { CDN_TYPES, type CdnType, hostName } from "./cdn.js";
import { isInside } from "./inside.js";

export interface CdnRule {
	name: string;
	/** Which requests it is for, in words. */
	when: string;
	/** What it does to them. */
	does: string;
	/** From the repository's root, with forward slashes. */
	file: string;
	line: number;
	/** The environment types its file is limited to. */
	env?: string[];
}

export interface CdnConfig {
	/** The YAML files the rules come from. */
	files: string[];
	/** The Edge Delivery site the rules send visitors to. */
	origin: string | null;
	redirects: CdnRule[];
	origins: CdnRule[];
	traffic: CdnRule[];
	/** Headers, paths and cookies changed on the way in or out. */
	changes: CdnRule[];
	/** Files that say `kind: CDN` but can't be read. */
	problems: Array<{ file: string; message: string }>;
	/** What `eds cdn setup` wrote: cdn/<type>/. */
	setups: Array<{ type: CdnType; host: string | null }>;
}

type Values = Record<string, unknown>;

const SKIPPED = /^(node_modules|target|dist|\..*)$/;
/** A settings file is a few kilobytes. A bigger YAML file is data. */
const MAX_BYTES = 1_000_000;
const SAYS_CDN = /^["']?kind["']?\s*:\s*["']?CDN\b/m;
const EDGE_DELIVERY = /\.(aem|hlx)\.(live|page)$/;
const SECRET_NAME = /auth|key|token|secret|pass|pwd|sig|cred|cookie/i;
const HIDDEN = "(hidden)";

const values = (v: unknown): Values =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Values) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A plain value as text, without the control characters a terminal would act on. */
const plain = (v: unknown): string =>
	v === undefined || v === null || typeof v === "object"
		? "a value eds doesn't know"
		: String(v).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");

/** An address without the parts that can carry a password: the user before the host, and what follows ? or #. */
const address = (v: unknown): string =>
	plain(v)
		.replace(/[?#].*$/s, "?…")
		.replace(/(^|\/\/)[^/\s]*@/g, "$1");

/** Every YAML file under a folder. Links aren't followed, so nothing outside it is read. */
async function yamlFiles(root: string, dir = ""): Promise<string[]> {
	const found: string[] = [];
	const entries = await readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		const file = path.posix.join(dir, entry.name);
		if (entry.isDirectory() && !SKIPPED.test(entry.name))
			found.push(...(await yamlFiles(root, file)));
		else if (entry.isFile() && /^\P{Cc}+\.ya?ml$/iu.test(entry.name)) found.push(file);
	}
	return found.sort();
}

/** What a condition or an action reads or sets, by the key that names it. */
const TARGETS: Record<string, string> = {
	reqProperty: "",
	respProperty: "response ",
	reqHeader: "request header ",
	respHeader: "response header ",
	queryParam: "query parameter ",
	reqCookie: "request cookie ",
	respCookie: "response cookie ",
	postParam: "form field ",
	logProperty: "log property ",
	var: "variable ",
};

/**
 * Headers, cookies and parameters are where a site keeps what only the origin may
 * know, whatever they are called. So only properties and response headers show a value.
 */
const SHOWN = ["reqProperty", "respProperty", "respHeader"];

function target(v: Values): { words: string; name: string; secret: boolean } | null {
	const kind = Object.keys(TARGETS).find((k) => k in v);
	if (!kind) return null;
	const name = plain(v[kind]);
	const secret =
		!SHOWN.includes(kind) ||
		(kind === "respHeader" && SECRET_NAME.test(name)) ||
		name === "queryString";
	return { words: `${TARGETS[kind]}${name}`, name, secret };
}

const OPERATORS: Record<string, string> = {
	equals: "is",
	doesNotEqual: "is not",
	like: "is like",
	notLike: "is not like",
	matches: "matches",
	doesNotMatch: "does not match",
	in: "is one of",
	notIn: "is not one of",
};

const PATHS = ["path", "originalPath", "url", "originalUrl"];

/** `parents` stops a condition that points back at itself through a YAML alias. */
function conditionText(v: unknown, parents: unknown[] = []): string {
	if (v === "*") return "every request";
	if (parents.includes(v)) return "…";
	const c = values(v);
	for (const [group, word] of [
		["allOf", " and "],
		["anyOf", " or "],
	]) {
		if (!(group in c)) continue;
		const parts = list(c[group]).map((x) => conditionText(x, [...parents, v]));
		if (!parts.length) break;
		const text = parts.join(word);
		return parents.length > 0 && parts.length > 1 ? `(${text})` : text;
	}
	const what = target(c);
	if (!what) return "a condition eds doesn't know";
	if ("exists" in c) return `${what.words} is ${c.exists === false ? "missing" : "present"}`;
	const operator = Object.keys(OPERATORS).find((k) => k in c);
	if (!operator) return what.words;
	const show = what.name.toLowerCase().includes("url") ? address : plain;
	const value = what.secret ? HIDDEN : [c[operator]].flat().map(show).join(", ");
	if (PATHS.includes(what.name) && (operator === "equals" || operator === "like")) return value;
	return `${what.words} ${OPERATORS[operator]} ${value}`;
}

function redirectText(rule: Values): string {
	const action = values(rule.action);
	const location =
		typeof action.location === "string"
			? address(action.location)
			: `the ${target(values(action.location))?.name ?? "address"}, rewritten`;
	return `${plain(action.status ?? 301)} to ${location}`;
}

function originText(rule: Values, data: Values): string {
	const action = values(rule.action);
	const cache = action.skipCache === true ? ", not cached" : "";
	if (action.type === "selectAemOrigin") return `AEM ${plain(action.originName)}${cache}`;
	const origin = list(values(data.originSelectors).origins)
		.map(values)
		.find((o) => o.name === action.originName);
	return `${address(origin?.domain ?? action.originName)}${cache}`;
}

/** What a rate limit counts, when it isn't every request. */
const COUNTED: Record<string, string> = { fetches: "requests to the origin", errors: "errors" };

function trafficText(rule: Values): string {
	const action = typeof rule.action === "string" ? { type: rule.action } : values(rule.action);
	const flags = list(action.wafFlags);
	const text = [
		`${plain(action.type ?? "log")}${flags.length ? ` ${flags.map(plain).join(", ")}` : ""}`,
		...(action.status ? [`with ${plain(action.status)}`] : []),
	];
	if (rule.rateLimit) {
		const limit = values(rule.rateLimit);
		const by = list(limit.groupBy).map((g) => target(values(g))?.words ?? "");
		text.push(
			`over ${plain(limit.limit)} ${COUNTED[plain(limit.count)] ?? "requests"} a second${by.length ? ` per ${by.join(" and ")}` : ""}, for ${plain(limit.penalty ?? 300)} seconds`,
		);
	}
	return text.join(" ");
}

function changeText(rule: Values): string {
	return list(rule.actions)
		.map((a) => {
			const action = values(a);
			const what = target(action);
			if (!what) return "a change eds doesn't know";
			if (action.type === "set")
				return `set ${what.words} to ${what.secret ? HIDDEN : address(action.value)}`;
			if (action.type === "unset") return `remove ${what.words}`;
			return `rewrite ${what.words}`;
		})
		.join(", ");
}

/** Where each kind of rule is under `data`, and how to say what it does. */
const SECTIONS: Array<{
	key: string;
	group: "redirects" | "origins" | "traffic" | "changes";
	does: (rule: Values, data: Values) => string;
}> = [
	{ key: "redirects", group: "redirects", does: redirectText },
	{ key: "originSelectors", group: "origins", does: originText },
	{ key: "trafficFilters", group: "traffic", does: trafficText },
	{ key: "requestTransformations", group: "changes", does: changeText },
	{ key: "responseTransformations", group: "changes", does: changeText },
];

/** The value under a key, with a YAML alias followed to what it stands for. */
function child(doc: Document, node: unknown, key: string): unknown {
	const found = isMap(node) ? node.get(key, true) : undefined;
	return isAlias(found) ? found.resolve(doc) : found;
}

/** Adds one file's rules to the result, and says whether it is a CDN file. Throws when it can't be read. */
function addRules(config: CdnConfig, file: string, text: string): boolean {
	const lines = new LineCounter();
	const doc = parseDocument(text, { lineCounter: lines, logLevel: "error" });
	const error = doc.errors[0];
	// The parser's own message quotes the file, and with it maybe a secret.
	if (error) throw new Error(`Not valid YAML, line ${lines.linePos(error.pos[0]).line}.`);
	let settings: Values;
	try {
		settings = values(doc.toJS());
	} catch {
		throw new Error("It has a YAML alias that can't be followed.");
	}
	if (settings.kind !== "CDN") return false;
	const data = values(settings.data);
	const metadata = values(settings.metadata);
	// Adobe's own examples spell it both ways.
	const env = [metadata.envTypes ?? metadata.envType ?? []].flat().map(plain);
	const dataNode = child(doc, doc.contents, "data");
	for (const { key, group, does } of SECTIONS) {
		const nodes = child(doc, child(doc, dataNode, key), "rules");
		if (!isSeq(nodes)) continue;
		list(values(data[key]).rules).forEach((r, i) => {
			const rule = values(r);
			const start = (nodes.items[i] as { range?: number[] }).range?.[0] ?? 0;
			config[group].push({
				name: rule.name === undefined ? "" : plain(rule.name),
				when: conditionText(rule.when),
				does: does(rule, data),
				file,
				line: lines.linePos(start).line,
				...(env.length ? { env } : {}),
			});
		});
	}
	const site = list(values(data.originSelectors).origins)
		.map((o) => address(values(o).domain))
		.find((domain) => EDGE_DELIVERY.test(domain));
	config.origin ??= site ?? null;
	return true;
}

async function setupsIn(root: string): Promise<CdnConfig["setups"]> {
	const found: CdnConfig["setups"] = [];
	for (const type of CDN_TYPES) {
		const file = path.join("cdn", type, "push-invalidation.example.json");
		const full = path.join(root, file);
		const itself = await lstat(full).catch(() => null);
		if (!itself?.isFile() || !isInside(root, file)) continue;
		const text = await readFile(full, "utf-8").catch(() => "");
		const host = hostName(text.match(/"host":\s*"([^"]+)"/)?.[1]);
		found.push({ type, host });
	}
	return found;
}

/** Reads a repository's CDN settings. It only reads, and never runs anything in there. */
export async function readCdnConfig(root: string): Promise<CdnConfig> {
	const config: CdnConfig = {
		files: [],
		origin: null,
		redirects: [],
		origins: [],
		traffic: [],
		changes: [],
		problems: [],
		setups: await setupsIn(root),
	};
	for (const file of await yamlFiles(root)) {
		const full = path.join(root, file);
		let text = "";
		try {
			if ((await stat(full)).size > MAX_BYTES) continue;
			text = await readFile(full, "utf-8");
			if (text.includes("CDN") && addRules(config, file, text)) config.files.push(file);
		} catch (e) {
			// Other tools' YAML may be templates that don't parse. Only a CDN file is our business.
			const unread = !text;
			if (unread || SAYS_CDN.test(text))
				config.problems.push({
					file,
					message: unread ? "The file can't be opened." : (e as Error).message,
				});
		}
	}
	return config;
}
