/**
 * What an AEM component becomes on Edge Delivery, for `eds migrate scan`:
 * - none: plain content in the page, nothing to build
 * - standard: a block from Adobe's block collection, only the styling is the project's
 * - agent: own markup or logic, a block the agent ports and a person reviews
 * - decision: no match on Edge Delivery, a person decides before any work starts
 */
export type ComponentKind = "none" | "standard" | "agent" | "decision";

export interface Verdict {
	kind: ComponentKind;
	/** The plain content, or the block, it turns into. */
	becomes?: string;
	/** Why it is an agent's job or a decision. */
	why?: string;
}

const none = (becomes: string): Verdict => ({ kind: "none", becomes });
const standard = (becomes: string): Verdict => ({ kind: "standard", becomes });
const agent = (why: string): Verdict => ({ kind: "agent", why });
const decision = (why: string): Verdict => ({ kind: "decision", why });

const FRAGMENTS =
	"Content Fragments have no place in documents: keep them in AEM or turn them into pages.";
const ON_THE_SERVER = "Builds its list on the server. On Edge Delivery it reads the query index.";

/** The Core Components (`core/wcm/components/<name>/v<n>/…`), by name. */
const CORE: Record<string, Verdict> = {
	title: none("Heading"),
	text: none("Text"),
	image: none("Image"),
	button: none("Link as a button"),
	separator: none("Section break"),
	container: none("Section"),
	download: none("Link to the file"),
	experiencefragment: none("Fragment"),
	teaser: standard("cards"),
	carousel: standard("carousel"),
	tabs: standard("tabs"),
	accordion: standard("accordion"),
	embed: standard("embed"),
	navigation: standard("header"),
	languagenavigation: agent("The header block has no language switch."),
	search: standard("search"),
	"form/container": standard("form"),
	"form/text": standard("form"),
	"form/hidden": standard("form"),
	"form/button": standard("form"),
	"form/options": standard("form"),
	list: agent(ON_THE_SERVER),
	breadcrumb: agent("Reads the page tree on the server. On Edge Delivery it reads the address."),
	tableofcontents: agent("Built from the page's headings on the server."),
	progressbar: agent("No standard block for it."),
	contentfragment: decision(FRAGMENTS),
	contentfragmentlist: decision(FRAGMENTS),
	sharing: decision("Social sharing loads third party scripts."),
	pdfviewer: decision("Needs the Adobe PDF Embed key and script."),
	contentaisearch: decision("Depends on an AEM service that Edge Delivery does not have."),
};

/** The foundation components AEM 6.5 projects still build on (`foundation/components/<name>`). */
const FOUNDATION: Record<string, Verdict> = {
	parsys: none("Section"),
	iparsys: none("Section"),
	responsivegrid: none("Section"),
	text: none("Text"),
	title: none("Heading"),
	image: none("Image"),
	textimage: none("Text and image"),
	download: none("Link to the file"),
	list: agent(ON_THE_SERVER),
	search: standard("search"),
};

const COMMERCE =
	"Commerce. On Edge Delivery the store comes from the commerce drop-ins or another service.";

/** The CIF Core Components that only link to a product: the rest of CIF is the store itself. */
const CIF: Record<string, Verdict> = {
	"content/button": none("Link as a button"),
	"content/teaser": standard("cards"),
	"structure/header": agent("No standard block for it."),
};

/** The page components: their markup is the site's head.html and scripts.js. */
const PAGES =
	/^(core\/wcm\/components\/page\/|core\/cif\/components\/structure\/(page|catalogpage|xfpage)\/|cq\/experience-fragments\/components\/xfpage$|(wcm\/)?foundation\/components\/(basic)?page$)/;

export const isPage = (superType: string): boolean => PAGES.test(superType);

/** The page of an Experience Fragment: on Edge Delivery a fragment is a document a page loads. */
export const isFragmentPage = (superType: string): boolean => /\/xfpage(\/|$)/.test(superType);

/** A form field of Core or foundation: it means nothing without the form it sits in. */
export const isFormField = (superType: string): boolean =>
	/^(core\/wcm|foundation)\/components\/form\/(?!container\/|start$|end$|actions\/)/.test(
		superType,
	);

/** The verdict for a component that adds nothing of its own to the one it is built on. */
export function verdictFor(superType: string): Verdict | undefined {
	const core = /^core\/wcm\/components\/(.+?)\/v\d+\//.exec(superType);
	if (core) return CORE[core[1]] ?? agent("No standard block for it.");
	const cif = /^core\/cif\/(?:components\/(.+?)\/v\d+\/)?/.exec(superType);
	if (cif) return CIF[cif[1] ?? ""] ?? decision(COMMERCE);
	if (superType.startsWith("commerce/components/")) return decision(COMMERCE);
	if (superType.startsWith("social/"))
		return decision(
			"AEM Communities: ratings, reviews and comments have no place on Edge Delivery.",
		);
	if (/^cq\/experience-fragments\/components\/xf(?!page$)/.test(superType))
		return decision(
			"An Experience Fragment variation for a social network, not a page of the site.",
		);
	const foundation = /^(?:wcm\/)?foundation\/components\/(.+)$/.exec(superType);
	if (foundation) return FOUNDATION[foundation[1]];
	return undefined;
}
