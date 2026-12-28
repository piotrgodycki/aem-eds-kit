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
	slingModel: boolean;
	/** Its own HTL holds a form, which posts to AEM. */
	form: boolean;
}

/** A Java class named in `data-sly-use`, as against another HTL file or a script. */
const USES_JAVA = /data-sly-use(?:\.\w+)?\s*=\s*"(?:\$\{\s*')?(?:[a-z_]\w*\.)+[A-Z]\w*/;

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
		slingModel: sources.some((s) => USES_JAVA.test(s)),
		form: sources.some((s) => /<form[\s>]/i.test(s)),
	};
}

const hasOwn = (c: RawComponent): boolean =>
	c.htl > 0 || c.jsp > 0 || c.slingModel || c.dialog !== null;

/** What the component adds itself, for the line that says why the agent ports it. */
function ownParts(c: RawComponent): string {
	const parts = [
		c.htl && `${c.htl} HTL ${c.htl === 1 ? "file" : "files"}`,
		c.jsp && `${c.jsp} JSP ${c.jsp === 1 ? "file" : "files"}`,
		c.slingModel && "a Sling Model",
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

function verdict(name: string, steps: RawComponent[], builtOn?: string): Verdict {
	const own = steps.find(hasOwn);
	const known = builtOn ? verdictFor(builtOn) : undefined;
	if (known?.kind === "decision") return known;
	if (steps.some((c) => c.form))
		return {
			kind: "decision",
			why: "Its form posts to AEM. On Edge Delivery it needs somewhere else to send it.",
		};
	if (builtOn && isPage(builtOn))
		return own
			? { kind: "agent", becomes: "head.html and scripts.js", why: ownParts(own) }
			: { kind: "none", becomes: "head.html" };
	if (own) return { kind: "agent", becomes: blockName(name), why: ownParts(own) };
	if (known) return known.kind === "agent" ? { ...known, becomes: blockName(name) } : known;
	return {
		kind: "agent",
		becomes: blockName(name),
		why: builtOn ? `Built on ${builtOn}, which has no standard block.` : "Has no markup to read.",
	};
}

/** Editing placeholders (`tabs/new`): AEM's own, never on a page. */
const isPlaceholder = (c: RawComponent): boolean =>
	c.resourceType.endsWith("/new") && (c.superType ?? "").endsWith("/new");

interface Usage {
	uses: Map<string, number>;
	pages: Map<string, number>;
}

function countUses(xml: string, usage: Usage): void {
	const seen = new Set<string>();
	for (const [, value] of xml.matchAll(/sling:resourceType="([^"]+)"/g)) {
		const type = relative(value);
		usage.uses.set(type, (usage.uses.get(type) ?? 0) + 1);
		seen.add(type);
	}
	for (const type of seen) usage.pages.set(type, (usage.pages.get(type) ?? 0) + 1);
}

async function platformOf(root: string, all: string[]): Promise<MigrationScan["platform"]> {
	const poms = all.filter((f) => /^([^/]+\/)?pom\.xml$/.test(f));
	const text = (await Promise.all(poms.map((f) => readFile(path.join(root, f), "utf-8")))).join();
	if (text.includes("aem-sdk-api")) return "cloud";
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
	const usage: Usage = { uses: new Map(), pages: new Map() };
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

	for (const file of all) {
		if (file.endsWith(".java") && !file.includes("/test/")) {
			const java = await read(file);
			if (/@Model\s*\(/.test(java)) scan.backend.slingModels += 1;
			if (/extends\s+Sling\w*Servlet|@SlingServlet/.test(java)) scan.backend.servlets += 1;
		} else if (!file.includes("jcr_root/") && /\.(rules|vhost|conf)$/.test(file))
			scan.redirects += count(await read(file), /^\s*(RewriteRule|Redirect(Match)?)\s/gm);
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
				slingModel: c.slingModel,
				uses: usage.uses.get(c.resourceType) ?? 0,
				pages: usage.pages.get(c.resourceType) ?? 0,
				...verdict(name, steps, builtOn),
			};
		})
		.sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
	return scan;
}
