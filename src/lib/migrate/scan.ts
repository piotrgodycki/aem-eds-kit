import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
	type ComponentKind,
	isFormField,
	isFragmentPage,
	isPage,
	type Verdict,
	verdictFor,
} from "./core-components.js";

export interface ScannedComponent {
	/** Its sling:resourceType, e.g. `wknd/components/teaser`. */
	resourceType: string;
	/** The part after `components/`, e.g. `teaser` or `form/text`. */
	name: string;
	title: string;
	/** Its folder, from the scanned project's root: what `eds migrate component` takes. */
	path: string;
	/** The component outside the project it is built on, e.g. a Core Component. */
	builtOn?: string;
	dialog: "touch" | "classic" | null;
	htl: number;
	jsp: number;
	slingModel: boolean;
	/** How often the content uses it, and in how many pages, fragments and templates. */
	uses: number;
	pages: number;
	/** A component in use whose markup includes this one, so it is in use without being in the content. */
	includedBy?: string;
	kind: ComponentKind;
	becomes?: string;
	why?: string;
}

export interface MigrationScan {
	platform: "cloud" | "6.5" | "unknown";
	components: ScannedComponent[];
	pages: number;
	/** Experience Fragment variations. */
	fragments: number;
	templates: { editable: number; static: number };
	policies: number;
	/** Styles an author can pick (the Style System). */
	styles: number;
	/** SCSS and LESS files, which need compiling to CSS. */
	stylesheets: number;
	/** Rewrite and redirect rules in the dispatcher configuration. */
	redirects: number;
	backend: { slingModels: number; servlets: number; osgiConfigs: number };
}

const SKIPPED = new Set(["node_modules", "target", "dist", "build", ".git"]);

/** Every file under `dir`, as paths from it with forward slashes. */
async function filesUnder(dir: string, prefix = ""): Promise<string[]> {
	const found: string[] = [];
	for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
		const file = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			if (!SKIPPED.has(entry.name)) found.push(...(await filesUnder(dir, file)));
		} else if (entry.isFile()) found.push(file);
	}
	return found;
}

/** An attribute of the XML's first element that has it, without FileVault's `{Type}` prefix. */
function attr(xml: string, name: string): string | undefined {
	const value = new RegExp(`\\s${name}="([^"]*)"`).exec(xml)?.[1];
	return value?.replace(/^\{[^}]+\}/, "");
}

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

/** A file's node in the repository: `/apps/wknd/components/teaser` for that folder's `.content.xml`. */
function jcrPath(file: string): string | undefined {
	const at = file.indexOf("jcr_root/");
	if (at < 0) return undefined;
	return `/${path.posix.dirname(file.slice(at + "jcr_root/".length))}`;
}

const relative = (resourceType: string): string => resourceType.replace(/^\/(apps|libs)\//, "");

interface RawComponent {
	resourceType: string;
	title?: string;
	dir: string;
	superType?: string;
	dialog: "touch" | "classic" | null;
	htl: number;
	jsp: number;
	/** The Java classes its HTL uses. */
	models: string[];
	/** The components its HTL includes (`data-sly-resource` with a `resourceType`). */
	includes: string[];
	/** Its own HTL holds a form, which posts to AEM. */
	form: boolean;
	/** An address in AEM its markup or its scripts call from the browser, e.g. `/libs/granite/security/currentuser.json`. */
	calls?: string;
	/** The part of AEM its markup or Sling Model depends on, which Edge Delivery doesn't have. */
	needs?: AemOnly;
}

type AemOnly = "commerce" | "communities";

const AEM_ONLY: Record<AemOnly, string> = {
	commerce:
		"Reads AEM's commerce. On Edge Delivery the store comes from the commerce drop-ins or another service.",
	communities: "AEM Communities: ratings, reviews and comments have no place on Edge Delivery.",
};

/**
 * AEM's commerce API and the CIF models that read the store. CIF's models for
 * the header, the page, a button, a teaser and the hero image only give links
 * and pictures, so a component that uses one of those is still a plain block.
 */
const COMMERCE_API =
	/com\.(adobe|day)\.cq\.commerce\.(?!core\.components\.models\.(?:(?:header|page|common|button|teaser)\.|[A-Z]))/;

/** What a Java source or an HTL file takes from AEM's commerce or Communities. */
function aemOnly(source: string): AemOnly | undefined {
	if (COMMERCE_API.test(source)) return "commerce";
	if (/com\.adobe\.cq\.social\.|resourceType\s*=\s*'social\//.test(source)) return "communities";
	return undefined;
}

/**
 * A Sling Model bound to other components (`@Model(resourceType = …)`) is not
 * this one's. The types are read as written, or from a constant of the same file.
 */
function boundElsewhere(source: string, resourceType: string): boolean {
	const bound = /@Model\s*\([^)]*resourceType\s*=\s*(\{[^}]*\}|[^,)]+)/.exec(source)?.[1] ?? "";
	const types = [...bound.matchAll(/"([^"]+)"|([A-Za-z_][\w.]*)/g)].map(
		([, text, constant]) =>
			text ?? new RegExp(`\\b${constant.split(".").pop()}\\s*=\\s*"([^"]+)"`).exec(source)?.[1],
	);
	// A type that can't be read might be this component's, so the model counts.
	return types.length > 0 && types.every((t) => t !== undefined && t !== resourceType);
}

/**
 * The same for a component's Sling Models: the class itself and the classes
 * that implement it, which import it or sit in its package.
 */
function modelNeeds(c: RawComponent, java: Map<string, string>): AemOnly | undefined {
	for (const model of c.models) {
		const [, pkg, name] = /^(.*)\.(\w+)$/.exec(model) ?? [];
		const implemented = new RegExp(`implements[^{]*\\b${name}\\b`);
		const folder = `/${pkg.replaceAll(".", "/")}/`;
		for (const [file, source] of java) {
			const itself = file.endsWith(`${folder}${name}.java`);
			const knows = source.includes(`import ${model};`) || file.includes(folder);
			const implementsIt =
				knows && implemented.test(source) && !boundElsewhere(source, c.resourceType);
			if (itself || implementsIt) {
				const needs = aemOnly(source);
				if (needs) return needs;
			}
		}
	}
	return undefined;
}

/**
 * An AEM address a page calls once it is in the browser: the signed-in user,
 * the CSRF token, a servlet under /bin, the login. Edge Delivery serves none of them.
 */
const AEM_ENDPOINT =
	/["'](\/libs\/granite\/(?:security|csrf)\/[^"'?]+|\/bin\/[\w./-]+|\/system\/sling\/(?:login|logout)|[^"']*j_security_check)/;

/** A Java class named in `data-sly-use`, as against another HTL file or a script. */
const USES_JAVA = /data-sly-use(?:\.\w+)?\s*=\s*"(?:\$\{\s*')?((?:[a-z_]\w*\.)+[A-Z]\w*)/g;

/** A component another one's HTL includes: `data-sly-resource="${… @ resourceType='…'}"`. */
const INCLUDES = /resourceType\s*=\s*'([^']+)'/g;

/**
 * A component's own scripts, its client library included. A folder inside it
 * that is a component of its own keeps its scripts.
 */
async function ownScripts(
	root: string,
	c: RawComponent,
	all: string[],
	dirs: string[],
): Promise<string> {
	const nested = dirs.filter((d) => d.startsWith(`${c.dir}/`));
	const scripts = all.filter(
		(f) =>
			f.startsWith(`${c.dir}/`) && f.endsWith(".js") && !nested.some((d) => f.startsWith(`${d}/`)),
	);
	const texts = await Promise.all(scripts.map((f) => readFile(path.join(root, f), "utf-8")));
	return texts.join("\n");
}

/** A namespace the project's scripts keep on the page: `window.site = window.site || {}`. */
const NAMESPACE = /window\.(\w+)\s*=\s*window\.\1\s*\|\|/g;

/**
 * A component whose script only works on what a component needing a decision
 * keeps in the browser (a filter over the product grid's store) has nothing to
 * show without it, so it goes with that decision.
 */
function followSharedState(
	components: ScannedComponent[],
	scripts: Map<string, string>,
	siteScripts: string,
): void {
	const all = `${siteScripts}\n${[...scripts.values()].join("\n")}`;
	const spaces = [...new Set([...all.matchAll(NAMESPACE)].map((m) => m[1]))];
	if (!spaces.length) return;
	const shared = new RegExp(`\\b(?:${spaces.join("|")})\\.\\w+`, "g");
	const users = new Map<string, ScannedComponent[]>();
	for (const c of components)
		for (const name of new Set(scripts.get(c.resourceType)?.match(shared)))
			users.set(name, [...(users.get(name) ?? []), c]);
	const decided = new Set(components.filter((c) => c.kind === "decision"));
	// What the site's own scripts use too (the app every component joins) ties nothing together.
	for (const name of siteScripts.match(shared) ?? []) users.delete(name);
	for (const [name, list] of users) {
		const owners = list.filter((c) => decided.has(c));
		if (!owners.length || owners.length !== list.length - 1) continue;
		const follower = list.find((c) => !decided.has(c)) as ScannedComponent;
		follower.kind = "decision";
		follower.becomes = undefined;
		follower.why = `Its script works on what ${owners[0].name} keeps in the browser (${name}), and that needs a decision.`;
	}
}

async function readComponent(root: string, file: string, all: string[]): Promise<RawComponent> {
	const dir = path.posix.dirname(file);
	const xml = await readFile(path.join(root, file), "utf-8");
	const own = all.filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1));
	const scripts = own.filter((f) => !f.includes("/"));
	const htl = scripts.filter((f) => f.endsWith(".html"));
	const sources = await Promise.all(htl.map((f) => readFile(path.join(root, dir, f), "utf-8")));
	const touch = own.some((f) => f === "_cq_dialog.xml" || f.startsWith("_cq_dialog/"));
	const classic = own.some((f) => f === "dialog.xml" || f.startsWith("dialog/"));
	return {
		resourceType: relative(jcrPath(file) ?? dir),
		title: attr(xml, "jcr:title"),
		dir,
		superType: attr(xml, "sling:resourceSuperType"),
		dialog: touch ? "touch" : classic ? "classic" : null,
		htl: htl.length,
		jsp: scripts.filter((f) => f.endsWith(".jsp")).length,
		models: sources.flatMap((s) => [...s.matchAll(USES_JAVA)].map((m) => m[1])),
		includes: sources.flatMap((s) => [...s.matchAll(INCLUDES)].map((m) => relative(m[1]))),
		form: sources.some((s) => /<form[\s>]/i.test(s)),
		calls: sources.map((s) => AEM_ENDPOINT.exec(s)?.[1]).find(Boolean),
		needs: sources.map(aemOnly).find(Boolean),
	};
}

/** Markup or logic of its own. A dialog alone only changes what an author fills in. */
const hasMarkup = (c: RawComponent): boolean => c.htl > 0 || c.jsp > 0;

/** What the component adds itself, for the line that says why the agent ports it. */
function ownParts(c: RawComponent): string {
	const parts = [
		c.htl && `${c.htl} HTL ${c.htl === 1 ? "file" : "files"}`,
		c.jsp && `${c.jsp} JSP ${c.jsp === 1 ? "file" : "files"}`,
		c.models.length > 0 && "a Sling Model",
		c.dialog === "touch" && "its own dialog",
		c.dialog === "classic" && "a Classic UI dialog",
	].filter(Boolean);
	return `Has ${parts.join(", ")}.`;
}

/**
 * The component's chain inside the project, ending at the first super type
 * outside it: a proxy's own files can sit on any step of that chain.
 */
function chainOf(c: RawComponent, byType: Map<string, RawComponent>) {
	const steps = [c];
	let builtOn = c.superType && relative(c.superType);
	while (builtOn && byType.has(builtOn) && steps.length < 10) {
		const parent = byType.get(builtOn) as RawComponent;
		steps.push(parent);
		builtOn = parent.superType && relative(parent.superType);
	}
	return { steps, builtOn };
}

/** The block's folder name: the component's own name, without the folders above it. */
const blockName = (name: string): string =>
	path.posix
		.basename(name)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-");

function verdict(name: string, steps: RawComponent[], builtOn?: string, action?: string): Verdict {
	const own = steps.find(hasMarkup);
	if (builtOn && isFragmentPage(builtOn))
		return {
			kind: "none",
			becomes: "a fragment",
			why: "A fragment is a document a page loads, with no page of its own.",
		};
	if (builtOn && isPage(builtOn)) {
		if (steps.some(isSinglePageApp))
			return {
				kind: "decision",
				why: "The page of a single page app, which is a build of its own.",
			};
		return own
			? { kind: "agent", becomes: "head.html and scripts.js", why: ownParts(own) }
			: { kind: "none", becomes: "head.html" };
	}
	const known = builtOn ? verdictFor(builtOn) : undefined;
	if (known?.kind === "decision") return known;
	const needs = steps.find((c) => c.needs)?.needs;
	if (needs) return { kind: "decision", why: AEM_ONLY[needs] };
	if (action)
		return { kind: "decision", why: `Its forms are sent to ${action}, which runs in AEM.` };
	if (steps.some((c) => c.form))
		return {
			kind: "decision",
			why: "Its form posts to AEM. On Edge Delivery it needs somewhere else to send it.",
		};
	const calls = steps.find((c) => c.calls)?.calls;
	if (calls)
		return {
			kind: "decision",
			why: `Calls AEM from the browser (${calls}). Edge Delivery has no such address.`,
		};
	if (own) return { kind: "agent", becomes: blockName(name), why: ownParts(own) };
	if (known) return known.kind === "agent" ? { ...known, becomes: blockName(name) } : known;
	return {
		kind: "agent",
		becomes: blockName(name),
		why: builtOn ? `Built on ${builtOn}, which has no standard block.` : "Has no markup to read.",
	};
}

/**
 * A page component for a single page app, by what it is built on or by the
 * names the AEM archetype gives them (`spa`, `remotepage`).
 */
const isSinglePageApp = (c: RawComponent): boolean =>
	/^(spa-project-core\/|core\/wcm\/components\/spa\/)/.test(relative(c.superType ?? "")) ||
	/(^|\/)(spa|remotepage)[^/]*$/i.test(c.resourceType) ||
	/\b(SPA|single page app)/i.test(c.title ?? "");

/** Editing placeholders (`tabs/new`): AEM's own, never on a page. */
const isPlaceholder = (c: RawComponent): boolean =>
	c.resourceType.endsWith("/new") && (c.superType ?? "").endsWith("/new");

interface Usage {
	uses: Map<string, number>;
	pages: Map<string, number>;
	/** A form action of the project's or AEM's own that a component's forms are sent to. */
	actions: Map<string, string>;
	/** For a component, how many of its uses sit inside each other component. */
	inside: Map<string, Map<string, number>>;
}

/** The form actions an Edge Delivery form replaces as it is: mail and store, of Core and foundation. */
const PLAIN_ACTION = /^(core\/wcm|foundation)\/components\/form\/actions\//;

/** An XML tag: closing, opening or both, with its attributes. */
const TAG = /<(\/)?[\w:.-]+((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/)?>/g;

const add = (counts: Map<string, number>, key: string): void => {
	counts.set(key, (counts.get(key) ?? 0) + 1);
};

function countUses(xml: string, usage: Usage): void {
	const seen = new Set<string>();
	// The component of every open node, down to the one being read.
	const open: Array<string | undefined> = [];
	for (const [, closing, attributes, empty] of xml.matchAll(TAG)) {
		if (closing) {
			open.pop();
			continue;
		}
		const value = attr(attributes, "sling:resourceType");
		const type = value && relative(value);
		if (type) {
			add(usage.uses, type);
			seen.add(type);
			const around = usage.inside.get(type) ?? new Map<string, number>();
			for (const outer of new Set(open)) if (outer && outer !== type) add(around, outer);
			usage.inside.set(type, around);
			const action = relative(attr(attributes, "actionType") ?? "");
			if (action && !PLAIN_ACTION.test(action)) usage.actions.set(type, action);
		}
		if (!empty) open.push(type);
	}
	for (const type of seen) add(usage.pages, type);
}

/**
 * Give each component that isn't in the content the component in use that
 * includes it: the cart a header's HTL puts on every page is in use too.
 */
function markIncluded(components: ScannedComponent[], raw: RawComponent[]): void {
	const byType = new Map(components.map((c) => [c.resourceType, c]));
	for (let changed = true; changed; ) {
		changed = false;
		for (const outer of raw) {
			const from = byType.get(outer.resourceType);
			if (!from || (from.uses === 0 && !from.includedBy)) continue;
			for (const type of outer.includes) {
				const inner = byType.get(type);
				if (!inner || inner === from || inner.uses > 0 || inner.includedBy) continue;
				inner.includedBy = from.name;
				changed = true;
			}
		}
	}
}

/**
 * A form field that only ever sits inside forms that need a decision goes with
 * them: it is part of that decision, not a block to style.
 */
function fieldsFollowForms(components: ScannedComponent[], usage: Usage): void {
	const decisions = components.filter((c) => c.kind === "decision");
	for (const field of components) {
		if (field.kind !== "standard" || !field.builtOn || !isFormField(field.builtOn)) continue;
		const around = usage.inside.get(field.resourceType);
		const forms = decisions.filter((d) => around?.has(d.resourceType));
		const covered = forms.reduce((sum, d) => sum + (around?.get(d.resourceType) ?? 0), 0);
		if (field.uses === 0 || covered < field.uses) continue;
		field.kind = "decision";
		field.becomes = undefined;
		field.why = `Only used in ${forms.map((d) => d.name).join(", ")}, which needs a decision.`;
	}
}

async function platformOf(root: string, all: string[]): Promise<MigrationScan["platform"]> {
	const poms = all.filter((f) => /^([^/]+\/)?pom\.xml$/.test(f));
	const text = (await Promise.all(poms.map((f) => readFile(path.join(root, f), "utf-8")))).join();
	if (/aem[-.]sdk[-.]api/.test(text)) return "cloud";
	if (text.includes("uber-jar")) return "6.5";
	return "unknown";
}

/** OSGi configurations, one per service whatever the run mode. */
const OSGI_CONFIG = /jcr_root\/apps\/.+\/(?:osgi)?config[^/]*\/([^/]+)\.(?:cfg\.json|config|cfg)$/;

/**
 * Read an AEM project's source (every `jcr_root`, the Java and the dispatcher
 * configuration) and say what each part becomes on Edge Delivery. No agent, no
 * network. Null when the folder holds no `jcr_root`.
 */
export async function scanAemProject(root: string): Promise<MigrationScan | null> {
	const all = await filesUnder(root);
	const nodes = all.filter((f) => f.endsWith("/.content.xml") && f.includes("jcr_root/"));
	if (!nodes.length) return null;
	const read = (file: string) => readFile(path.join(root, file), "utf-8");

	const raw: RawComponent[] = [];
	const usage: Usage = { uses: new Map(), pages: new Map(), actions: new Map(), inside: new Map() };
	const scan: MigrationScan = {
		platform: await platformOf(root, all),
		components: [],
		pages: 0,
		fragments: 0,
		templates: { editable: 0, static: 0 },
		policies: 0,
		styles: 0,
		stylesheets: all.filter((f) => /\.(scss|less)$/.test(f)).length,
		redirects: 0,
		backend: {
			slingModels: 0,
			servlets: 0,
			osgiConfigs: new Set(all.map((f) => OSGI_CONFIG.exec(f)?.[1]).filter(Boolean)).size,
		},
	};
	// The same node can sit in two content packages (WKND: ui.content and ui.content.sample).
	// It counts once, as the fuller of its copies.
	const content = new Map<string, string>();

	for (const file of nodes) {
		const node = jcrPath(file) as string;
		const xml = await read(file);
		if (!node.startsWith("/apps/")) {
			if (xml.length > (content.get(node)?.length ?? 0)) content.set(node, xml);
			continue;
		}
		const type = attr(xml, "jcr:primaryType");
		if (type === "cq:Component") raw.push(await readComponent(root, file, all));
		if (type === "cq:Template") scan.templates.static += 1;
	}

	for (const [node, xml] of content) {
		const type = attr(xml, "jcr:primaryType");
		if (!node.startsWith("/content/") && !node.startsWith("/conf/")) continue;
		countUses(xml, usage);
		if (node.startsWith("/conf/")) {
			if (type === "cq:Template" && node.includes("/settings/wcm/templates/"))
				scan.templates.editable += 1;
			scan.policies += count(xml, /sling:resourceType="wcm\/core\/components\/policy\/policy"/g);
			scan.styles += count(xml, /\scq:styleId="/g);
		} else if (type === "cq:Page") {
			if (!node.startsWith("/content/experience-fragments/")) scan.pages += 1;
			else if (xml.includes("cq:xfVariantType=")) scan.fragments += 1;
		}
	}

	const sources = new Map<string, string>();
	for (const file of all) {
		if (file.endsWith(".java") && !file.includes("/test/")) {
			const java = await read(file);
			sources.set(file, java);
			if (/@Model\s*\(/.test(java)) scan.backend.slingModels += 1;
			if (/extends\s+Sling\w*Servlet|@SlingServlet/.test(java)) scan.backend.servlets += 1;
		} else if (!file.includes("jcr_root/") && /\.(rules|vhost|conf)$/.test(file))
			scan.redirects += count(await read(file), /^\s*(RewriteRule|Redirect(Match)?)\s/gm);
	}

	const dirs = raw.map((c) => c.dir);
	const scripts = new Map<string, string>();
	const siteFiles = all.filter(
		(f) =>
			f.includes("jcr_root/apps/") && f.endsWith(".js") && !dirs.some((d) => f.startsWith(`${d}/`)),
	);
	const siteScripts = (await Promise.all(siteFiles.map(read))).join("\n");
	for (const c of raw) {
		const script = await ownScripts(root, c, all, dirs);
		scripts.set(c.resourceType, script);
		c.needs ??= modelNeeds(c, sources);
		c.calls ??= AEM_ENDPOINT.exec(script)?.[1];
	}

	const byType = new Map(raw.map((c) => [c.resourceType, c]));
	scan.components = raw
		.filter((c) => !isPlaceholder(c))
		.map((c) => {
			const { steps, builtOn } = chainOf(c, byType);
			const name = c.resourceType.split("/components/")[1] ?? c.resourceType;
			return {
				resourceType: c.resourceType,
				name,
				title: c.title ?? name,
				path: c.dir,
				builtOn,
				dialog: c.dialog,
				htl: c.htl,
				jsp: c.jsp,
				slingModel: c.models.length > 0,
				uses: usage.uses.get(c.resourceType) ?? 0,
				pages: usage.pages.get(c.resourceType) ?? 0,
				...verdict(name, steps, builtOn, usage.actions.get(c.resourceType)),
			};
		})
		.sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
	markIncluded(scan.components, raw);
	fieldsFollowForms(scan.components, usage);
	followSharedState(scan.components, scripts, siteScripts);
	return scan;
}
