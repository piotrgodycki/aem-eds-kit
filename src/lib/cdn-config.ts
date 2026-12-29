/**
 * The CDN settings a repository holds: the rules of Adobe's own CDN, from the
 * YAML files with `kind: CDN` that Cloud Manager's config pipeline deploys, and
 * the folders `eds cdn setup` wrote. The repository is often not the site's own.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isMap, isSeq, LineCounter, parseDocument } from "yaml";
import { CDN_TYPES, type CdnType } from "./cdn.js";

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
const IS_CDN = /^\s*["']?kind["']?\s*:\s*["']?CDN["']?\s*(#.*)?$/m;
const EDGE_DELIVERY = /\.(aem|hlx)\.(live|page)$/;
/** A value that may be a password: its rule is shown without it. */
const SECRET_NAME = /auth|key|token|secret|password|cookie/i;

const values = (v: unknown): Values =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Values) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Every YAML file under a folder. Links aren't followed, so nothing outside it is read. */
async function yamlFiles(root: string, dir = ""): Promise<string[]> {
	const found: string[] = [];
	const entries = await readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		const file = path.posix.join(dir, entry.name);
		if (entry.isDirectory() && !SKIPPED.test(entry.name))
			found.push(...(await yamlFiles(root, file)));
		else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) found.push(file);
	}
	return found.sort();
}

/** What a condition or an action reads or sets, e.g. ["reqHeader", "x-forwarded-host"]. */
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

function target(v: Values): { words: string; name: string; secret: boolean } | null {
	const kind = Object.keys(TARGETS).find((k) => k in v);
	if (!kind) return null;
	const name = String(v[kind]);
	const secret = /cookie/i.test(kind) || (kind !== "reqProperty" && SECRET_NAME.test(name));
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

function conditionText(v: unknown, nested = false): string {
	if (v === "*") return "every request";
	const c = values(v);
	for (const [group, word] of [
		["allOf", " and "],
		["anyOf", " or "],
	]) {
		if (!(group in c)) continue;
		const parts = list(c[group]).map((x) => conditionText(x, true));
		const text = parts.join(word);
		return nested && parts.length > 1 ? `(${text})` : text;
	}
	const what = target(c);
	if (!what) return "a condition eds doesn't know";
	if ("exists" in c) return `${what.words} is ${c.exists === false ? "missing" : "present"}`;
	const operator = Object.keys(OPERATORS).find((k) => k in c);
	if (!operator) return what.words;
	const value = what.secret ? "(hidden)" : [c[operator]].flat().join(", ");
	if (PATHS.includes(what.name) && (operator === "equals" || operator === "like")) return value;
	return `${what.words} ${OPERATORS[operator]} ${value}`;
}

function redirectText(rule: Values): string {
	const action = values(rule.action);
	const location =
		typeof action.location === "string"
			? action.location
			: `the ${target(values(action.location))?.name ?? "address"}, rewritten`;
	return `${action.status ?? 301} to ${location}`;
}

function originText(rule: Values, data: Values): string {
	const action = values(rule.action);
	const cache = action.skipCache === true ? ", not cached" : "";
	if (action.type === "selectAemOrigin") return `AEM ${action.originName}${cache}`;
	const origin = list(values(data.originSelectors).origins)
		.map(values)
		.find((o) => o.name === action.originName);
	return `${origin?.domain ?? action.originName}${cache}`;
}

function trafficText(rule: Values): string {
	const action = typeof rule.action === "string" ? { type: rule.action } : values(rule.action);
	const flags = list(action.wafFlags);
	const text = [
		`${action.type ?? "log"}${flags.length ? ` ${flags.join(", ")}` : ""}`,
		...(action.status ? [`with ${action.status}`] : []),
	];
	if (rule.rateLimit) {
		const limit = values(rule.rateLimit);
		const by = list(limit.groupBy).map((g) => target(values(g))?.words ?? "");
		text.push(
			`over ${limit.limit} requests a second${by.length ? ` per ${by.join(" and ")}` : ""}, for ${limit.penalty ?? 300} seconds`,
		);
	}
	return text.join(" ");
}

function changeText(rule: Values): string {
	return list(rule.actions)
		.map((a) => {
			const action = values(a);
			const what = target(action);
			if (!what) return String(action.type ?? "");
			if (action.type === "set")
				return `set ${what.words} to ${what.secret ? "(hidden)" : action.value}`;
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

/** Adds one file's rules to the result. Throws when it isn't valid YAML. */
function addRules(config: CdnConfig, file: string, text: string): void {
	const lines = new LineCounter();
	const doc = parseDocument(text, { lineCounter: lines });
	if (doc.errors.length) throw new Error(doc.errors[0].message.split("\n")[0]);
	const settings = values(doc.toJS());
	const data = values(settings.data);
	const metadata = values(settings.metadata);
	// Adobe's own examples spell it both ways.
	const env = list(metadata.envTypes ?? metadata.envType).map(String);
	for (const { key, group, does } of SECTIONS) {
		const nodes = doc.getIn(["data", key, "rules"]);
		if (!isSeq(nodes)) continue;
		list(values(data[key]).rules).forEach((r, i) => {
			const rule = values(r);
			const node = nodes.items[i];
			const start = isMap(node) ? (node.range?.[0] ?? 0) : 0;
			config[group].push({
				name: String(rule.name ?? ""),
				when: conditionText(rule.when),
				does: does(rule, data),
				file,
				line: lines.linePos(start).line,
				...(env.length ? { env } : {}),
			});
		});
	}
	const site = list(values(data.originSelectors).origins)
		.map((o) => String(values(o).domain ?? ""))
		.find((domain) => EDGE_DELIVERY.test(domain));
	config.origin ??= site ?? null;
}

async function setupsIn(root: string): Promise<CdnConfig["setups"]> {
	const found: CdnConfig["setups"] = [];
	for (const type of CDN_TYPES) {
		const file = path.join(root, "cdn", type, "push-invalidation.example.json");
		const text = await readFile(file, "utf-8").catch(() => null);
		if (text === null) continue;
		const host = text.match(/"host":\s*"([^"]+)"/)?.[1] ?? null;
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
		if ((await stat(full)).size > MAX_BYTES) continue;
		const text = await readFile(full, "utf-8");
		if (!IS_CDN.test(text)) continue;
		try {
			addRules(config, file, text);
			config.files.push(file);
		} catch (e) {
			config.problems.push({ file, message: (e as Error).message });
		}
	}
	return config;
}
