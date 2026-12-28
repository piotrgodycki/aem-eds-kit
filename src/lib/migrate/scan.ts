import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { type ComponentKind, isPage, type Verdict, verdictFor } from "./core-components.js";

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
	/** Its own HTL holds a form, which posts to AEM. */
	form: boolean;
	/** An address in AEM its markup calls from the browser, e.g. `/libs/granite/security/currentuser.json`. */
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
}

/** The form actions an Edge Delivery form replaces as it is: mail and store, of Core and foundation. */
const PLAIN_ACTION = /^(core\/wcm|foundation)\/components\/form\/actions\//;

function countUses(xml: string, usage: Usage): void {
	const seen = new Set<string>();
	for (const [, value] of xml.matchAll(/sling:resourceType="([^"]+)"/g)) {
		const type = relative(value);
		usage.uses.set(type, (usage.uses.get(type) ?? 0) + 1);
		seen.add(type);
	}
	for (const type of seen) usage.pages.set(type, (usage.pages.get(type) ?? 0) + 1);
	for (const [node] of xml.matchAll(/<[^<>]*\sactionType="[^<>]*>/g)) {
		const type = attr(node, "sling:resourceType");
		const action = relative(attr(node, "actionType") ?? "");
		if (type && action && !PLAIN_ACTION.test(action)) usage.actions.set(relative(type), action);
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
	const usage: Usage = { uses: new Map(), pages: new Map(), actions: new Map() };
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
	// The same template can sit in two content packages (WKND: ui.content and ui.content.sample).
	const templates = new Set<string>();

	for (const file of nodes) {
		const node = jcrPath(file) as string;
		const xml = await read(file);
		const type = attr(xml, "jcr:primaryType");
		if (node.startsWith("/apps/")) {
			if (type === "cq:Component") raw.push(await readComponent(root, file, all));
			if (type === "cq:Template") scan.templates.static += 1;
			continue;
		}
		if (!node.startsWith("/content/") && !node.startsWith("/conf/")) continue;
		countUses(xml, usage);
		if (node.startsWith("/conf/")) {
			if (type === "cq:Template" && node.includes("/settings/wcm/templates/")) templates.add(node);
			scan.policies += count(xml, /sling:resourceType="wcm\/core\/components\/policy\/policy"/g);
			scan.styles += count(xml, /\scq:styleId="/g);
		} else if (type === "cq:Page") {
			if (!node.startsWith("/content/experience-fragments/")) scan.pages += 1;
			else if (xml.includes("cq:xfVariantType=")) scan.fragments += 1;
		}
	}
	scan.templates.editable = templates.size;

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

	for (const c of raw) c.needs ??= modelNeeds(c, sources);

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
	return scan;
}
