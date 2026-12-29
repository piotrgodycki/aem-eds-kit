/**
 * Figma REST API adapter: the CLI fetches the node itself, normalizes it to a
 * compact "design spec" and hands that to the agent, so no MCP call is made.
 *
 * REST and MCP have separate budgets, set per plan and seat; REST follows the plan that owns the file
 * (https://developers.figma.com/docs/rest-api/rate-limits/). The endpoints used
 * here (file, file nodes, image) are Tier 1: up to 20 calls/month on Starter or
 * with a View/Collab seat (Figma may allow fewer under load); 10/15/20 per minute with a Dev/Full seat on Professional /
 * Organization / Enterprise. So on paid plans REST trades MCP's daily cap for a
 * per-minute one; on Starter it is just as scarce.
 */

const FIGMA_API = "https://api.figma.com/v1";

/** Longest Retry-After we wait out in-process before giving up (seconds). */
const MAX_RETRY_WAIT_SECONDS = 60;

/**
 * A Figma REST 429. Tier 1 endpoints (file, file nodes, image) are capped per
 * plan - up to 20 calls/month on Starter or with a View/Collab seat, 10-20/min with a
 * Dev/Full seat on paid plans - and the cap follows the plan that owns the file.
 */
export class FigmaRateLimitError extends Error {
	constructor(
		readonly retryAfterSeconds: number | undefined,
		readonly planTier: string | undefined,
		readonly limitType: string | undefined,
		readonly upgradeLink: string | undefined,
	) {
		const parts = [planTier && `plan tier: ${planTier}`, limitType && `limit type: ${limitType}`]
			.filter(Boolean)
			.join(", ");
		super(
			`Figma REST rate limit reached${parts ? ` (${parts})` : ""}${
				retryAfterSeconds !== undefined ? `; resets in ${formatWait(retryAfterSeconds)}` : ""
			}`,
		);
		this.name = "FigmaRateLimitError";
	}
}

/** "45 s", "12 min", "3 h 20 min", "4 d 2 h". */
export function formatWait(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	if (s < 60) return `${s} s`;
	if (s < 3600) return `${Math.round(s / 60)} min`;
	if (s < 86400) {
		const m = Math.round((s % 3600) / 60);
		return `${Math.floor(s / 3600)} h${m ? ` ${m} min` : ""}`;
	}
	const h = Math.round((s % 86400) / 3600);
	return `${Math.floor(s / 86400)} d${h ? ` ${h} h` : ""}`;
}

/** Test seam: how the retry waits. */
export const timing = {
	sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
};

/**
 * GET a Figma API URL. A 429 with a short Retry-After (≤ 60 s) is waited out
 * and retried once; a longer one (a plan cap) throws {@link FigmaRateLimitError}.
 */
async function figmaGet(
	url: string,
	token: FigmaToken,
	pace?: () => Promise<void>,
	retried = false,
): Promise<Response> {
	await pace?.();
	const res = await fetch(url, { headers: authHeader(token) });
	if (res.status !== 429) return res;
	const h = (k: string) => res.headers.get(k) ?? undefined;
	const raw = h("retry-after");
	const retryAfter = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : undefined;
	if (!retried && retryAfter !== undefined && retryAfter <= MAX_RETRY_WAIT_SECONDS) {
		await timing.sleep(retryAfter * 1000);
		return figmaGet(url, token, pace, true);
	}
	throw new FigmaRateLimitError(
		retryAfter,
		h("x-figma-plan-tier"),
		h("x-figma-rate-limit-type"),
		h("x-figma-upgrade-link"),
	);
}

/** A way into Figma REST (scope: file_content:read). Figma takes each kind in a header of its own. */
export interface FigmaToken {
	value: string;
	/** From a sign-in through a Figma app, not a Personal Access Token. */
	oauth: boolean;
}

/** `figma.token` from the config, else FIGMA_OAUTH_TOKEN, else FIGMA_TOKEN (or FIGMA_PAT). */
export function findFigmaToken(
	configured?: string,
	env: NodeJS.ProcessEnv = process.env,
): FigmaToken | undefined {
	if (configured) return { value: configured, oauth: false };
	if (env.FIGMA_OAUTH_TOKEN) return { value: env.FIGMA_OAUTH_TOKEN, oauth: true };
	const personal = env.FIGMA_TOKEN || env.FIGMA_PAT;
	return personal ? { value: personal, oauth: false } : undefined;
}

function authHeader(token: FigmaToken): Record<string, string> {
	return token.oauth
		? { Authorization: `Bearer ${token.value}` }
		: { "X-Figma-Token": token.value };
}

interface FigmaRestOptions {
	fileKey: string;
	nodeId?: string;
	token: FigmaToken;
	/** Called before each API request; waits for a per-minute slot (see pacer.ts). */
	pace?: () => Promise<void>;
}

/** Fetch a node (or the whole file) via the Figma REST API. Returns raw JSON. */
export async function fetchFigmaNode(opts: FigmaRestOptions): Promise<unknown> {
	const { fileKey, nodeId, token } = opts;
	const url = nodeId
		? `${FIGMA_API}/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}`
		: `${FIGMA_API}/files/${fileKey}`;

	const res = await figmaGet(url, token, opts.pace);
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		const hint =
			res.status === 403
				? " (check the token scope: it needs file_content:read, and access to this file)"
				: res.status === 404
					? " (file or node not found: check the URL)"
					: "";
		throw new Error(
			`Figma REST ${res.status} ${res.statusText}${hint}${body ? `: ${body.slice(0, 200)}` : ""}`,
		);
	}
	return res.json();
}

/**
 * Render a Figma node to a PNG via the REST images endpoint and return the
 * image bytes. Used for the design↔render pixel diff. Requires a node id.
 */
export async function fetchFigmaImage(
	opts: FigmaRestOptions & { scale?: number },
): Promise<Buffer> {
	const { fileKey, nodeId, token, scale = 1 } = opts;
	if (!nodeId) throw new Error("A node id is required to render a Figma image.");

	const metaUrl = `${FIGMA_API}/images/${fileKey}?ids=${encodeURIComponent(nodeId)}&format=png&scale=${scale}`;
	const res = await figmaGet(metaUrl, token, opts.pace);
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		throw new Error(
			`Figma images ${res.status} ${res.statusText}${body ? `: ${body.slice(0, 200)}` : ""}`,
		);
	}
	const data = (await res.json()) as { images?: Record<string, string | null>; err?: string };
	if (data.err) throw new Error(`Figma images: ${data.err}`);
	const url = data.images?.[nodeId] ?? Object.values(data.images ?? {}).find(Boolean);
	if (!url) throw new Error("Figma returned no image URL for that node.");

	const img = await fetch(url);
	if (!img.ok)
		throw new Error(`Fetching the rendered image failed: ${img.status} ${img.statusText}`);
	return Buffer.from(await img.arrayBuffer());
}

// Normalisation: raw Figma node JSON → compact design spec

interface RawNode {
	id?: string;
	name?: string;
	type?: string;
	characters?: string;
	style?: Record<string, unknown>;
	absoluteBoundingBox?: { width?: number; height?: number };
	layoutMode?: string;
	itemSpacing?: number;
	paddingLeft?: number;
	paddingRight?: number;
	paddingTop?: number;
	paddingBottom?: number;
	primaryAxisAlignItems?: string;
	counterAxisAlignItems?: string;
	cornerRadius?: number;
	fills?: RawPaint[];
	strokes?: RawPaint[];
	strokeWeight?: number;
	effects?: RawEffect[];
	children?: RawNode[];
}
interface RawPaint {
	type?: string;
	visible?: boolean;
	opacity?: number;
	color?: { r: number; g: number; b: number; a?: number };
	gradientStops?: { color: { r: number; g: number; b: number; a?: number }; position: number }[];
}
interface RawEffect {
	type?: string;
	visible?: boolean;
	radius?: number;
	offset?: { x: number; y: number };
	color?: { r: number; g: number; b: number; a?: number };
}

const MAX_DEPTH = 12;
const MAX_CHILDREN = 60;

function hex(c?: { r: number; g: number; b: number; a?: number }): string | undefined {
	if (!c) return undefined;
	const to = (n: number) =>
		Math.round(Math.max(0, Math.min(1, n)) * 255)
			.toString(16)
			.padStart(2, "0");
	const base = `#${to(c.r)}${to(c.g)}${to(c.b)}`;
	return c.a !== undefined && c.a < 1 ? `${base}${to(c.a)}` : base;
}

function paint(p?: RawPaint[]): string | undefined {
	const first = p?.find((x) => x.visible !== false);
	if (!first) return undefined;
	if (first.type === "SOLID") return hex(first.color);
	if (first.type?.startsWith("GRADIENT")) {
		const stops = (first.gradientStops ?? []).map((s) => hex(s.color)).filter(Boolean);
		return stops.length ? `gradient(${stops.join(" → ")})` : "gradient";
	}
	if (first.type === "IMAGE") return "image(placeholder)";
	return first.type?.toLowerCase();
}

/** Recursively trim a Figma node to the values that matter for codegen. */
function trim(node: RawNode, depth: number): Record<string, unknown> | null {
	if (!node || typeof node !== "object") return null;
	const out: Record<string, unknown> = { name: node.name, type: node.type };

	if (node.absoluteBoundingBox) {
		const { width, height } = node.absoluteBoundingBox;
		if (width != null && height != null) out.size = { w: Math.round(width), h: Math.round(height) };
	}
	if (node.layoutMode && node.layoutMode !== "NONE") {
		out.layout = {
			direction: node.layoutMode === "HORIZONTAL" ? "row" : "column",
			gap: node.itemSpacing,
			padding: [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft],
			align: [node.primaryAxisAlignItems, node.counterAxisAlignItems].filter(Boolean).join("/"),
		};
	}
	const fill = paint(node.fills);
	if (fill) out.fill = fill;
	const stroke = paint(node.strokes);
	if (stroke) out.stroke = { color: stroke, weight: node.strokeWeight };
	if (node.cornerRadius) out.radius = node.cornerRadius;

	const shadows = (node.effects ?? [])
		.filter((e) => e.visible !== false && (e.type === "DROP_SHADOW" || e.type === "INNER_SHADOW"))
		.map((e) =>
			`${e.type === "INNER_SHADOW" ? "inset " : ""}${e.offset?.x ?? 0} ${e.offset?.y ?? 0} ${e.radius ?? 0} ${hex(e.color) ?? ""}`.trim(),
		);
	if (shadows.length) out.shadows = shadows;

	if (node.type === "TEXT" && node.characters !== undefined) {
		out.text = node.characters;
		const s = node.style ?? {};
		out.font = {
			family: s.fontFamily,
			size: s.fontSize,
			weight: s.fontWeight,
			lineHeight: s.lineHeightPx,
			letterSpacing: s.letterSpacing,
			align: s.textAlignHorizontal,
		};
	}

	if (node.children?.length && depth < MAX_DEPTH) {
		const kids = node.children
			.slice(0, MAX_CHILDREN)
			.map((c) => trim(c, depth + 1))
			.filter(Boolean);
		if (kids.length) out.children = kids;
		if (node.children.length > MAX_CHILDREN) out.childrenTruncated = node.children.length;
	}
	return out;
}

/**
 * Normalize the raw REST response (from `fetchFigmaNode`) into a compact JSON
 * string: the target node's trimmed tree. Vector geometry and other noise are
 * dropped so the spec stays small enough to embed in the prompt.
 */
export function serializeDesign(raw: unknown, nodeId?: string): string {
	const r = raw as {
		nodes?: Record<string, { document?: RawNode }>;
		document?: RawNode;
		name?: string;
	};

	let root: RawNode | undefined;
	if (nodeId && r.nodes) {
		// The nodes endpoint keys by the id with a ":" (the URL uses "-").
		const key = Object.keys(r.nodes)[0];
		root = key ? r.nodes[key]?.document : undefined;
	}
	root ??= r.document;
	if (!root) throw new Error("Figma REST response had no document node to serialize.");

	const spec = { source: "figma-rest", file: r.name, root: trim(root, 0) };
	return JSON.stringify(spec, null, 2);
}
