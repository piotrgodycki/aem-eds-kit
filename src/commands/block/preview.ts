import { existsSync, watch } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { fail, requireProject } from "../../lib/command.js";
import { blockDir as blockDirOf } from "../../lib/draft.js";
import { events } from "../../lib/events.js";
import { isInside } from "../../lib/inside.js";
import { logger } from "../../lib/logger.js";
import { openUrl } from "../../lib/open-url.js";
import {
	type Breakpoint,
	buildGallery,
	buildInner,
	buildOuter,
} from "../../lib/preview/harness.js";
import {
	blockComponents,
	type PreviewNeeds,
	previewFile,
	previewNeeds,
	previewVariants,
	sampleBlock,
	withVariant,
} from "../../lib/preview/sample.js";
import { startServer } from "../../lib/preview/server.js";
import { stopHint, waitForStop } from "../../lib/session.js";
import * as ui from "../../lib/ui.js";

/** Blocks that are page chrome, not previewable content blocks. */
const CHROME_BLOCKS = new Set(["header", "footer"]);

interface PreviewOptions {
	port?: string;
	widths?: string;
	open?: boolean; // commander sets open=false for --no-open
	/** Serve the block from this folder instead of blocks/<name>/ (a draft version). */
	blockDir?: string;
	/** The draft version being served, reported in the `--json` preview event. */
	version?: number;
}

/** An iPhone, a tablet and Full HD. */
const DEFAULT_WIDTHS = [390, 768, 1920];

const TEXT_MIME: Record<string, string> = {
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".svg": "image/svg+xml",
};
const mimeFor = (file: string) => TEXT_MIME[path.extname(file).toLowerCase()] ?? "text/plain";

function labelFor(width: number): string {
	if (width <= 480) return `${width} mobile`;
	if (width <= 1024) return `${width} tablet`;
	return `${width} desktop`;
}

/** Build breakpoints from --widths, else .eds-meta.json, else sane defaults. */
function resolveBreakpoints(
	widthsFlag: string | undefined,
	meta: Record<string, unknown> | null,
): Breakpoint[] {
	if (widthsFlag) {
		const widths = widthsFlag
			.split(",")
			.map((w) => Number.parseInt(w.trim(), 10))
			.filter((w) => Number.isFinite(w) && w > 0);
		if (widths.length) return widths.map((w) => ({ width: w, label: labelFor(w), figma: false }));
	}

	const metaBps = meta?.breakpoints;
	if (Array.isArray(metaBps) && metaBps.length) {
		return metaBps
			.map((b) => ({
				width: Number(b.width),
				label: typeof b.label === "string" ? b.label : labelFor(Number(b.width)),
				// A scraped page width is a real design frame too (from-design asks for "scrape").
				figma: b.source === "figma" || b.source === "scrape",
			}))
			.filter((b) => Number.isFinite(b.width) && b.width > 0);
	}

	return DEFAULT_WIDTHS.map((w) => ({ width: w, label: labelFor(w), figma: false }));
}

function figmaUrlFromMeta(meta: Record<string, unknown> | null): string | undefined {
	if (!meta?.figmaFileKey || typeof meta.figmaFileKey !== "string") return undefined;
	const node =
		typeof meta.figmaNodeId === "string" ? meta.figmaNodeId.replace(":", "-") : undefined;
	const base = `https://www.figma.com/design/${meta.figmaFileKey}/preview`;
	return node ? `${base}?node-id=${node}` : base;
}

const readIf = async (file: string) => (existsSync(file) ? readFile(file, "utf-8") : "");

interface LoadedBlock {
	name: string;
	/** The project's head.html, or nothing. */
	head: string;
	sampleContent: string;
	breakpoints: Breakpoint[];
	figmaUrl?: string;
	/** The content is sample text for the block's fields, not its own `_<name>.preview.html`. */
	placeholder: boolean;
	/** The styles an author can pick, besides the default one. */
	variants: string[];
	/** Why the block can't be shown on its own, when it can't. */
	needs?: PreviewNeeds;
}

/**
 * Load everything the harness needs to render one block: its authored sample
 * (`_<name>.preview.html`, else sample text for its fields), its variants, and the
 * breakpoints and Figma link from `.eds-meta.json`. Returns null when the block has no css/js to preview.
 */
export async function loadBlockForPreview(
	projectRoot: string,
	name: string,
	widths?: string,
	/** Where the block's files are, when not in blocks/<name>/ (a draft version). */
	dir?: string,
): Promise<LoadedBlock | null> {
	const blockDir = dir ?? blockDirOf(projectRoot, name);
	if (
		!existsSync(path.join(blockDir, `${name}.css`)) &&
		!existsSync(path.join(blockDir, `${name}.js`))
	) {
		return null;
	}

	let meta: Record<string, unknown> | null = null;
	const metaPath = path.join(blockDir, ".eds-meta.json");
	if (existsSync(metaPath)) {
		try {
			meta = JSON.parse(await readFile(metaPath, "utf-8"));
		} catch {
			// ignore malformed meta
		}
	}

	const [head, authored, css, js, components] = await Promise.all([
		readIf(path.join(projectRoot, "head.html")),
		readIf(path.join(blockDir, `_${name}.preview.html`)),
		readIf(path.join(blockDir, `${name}.css`)),
		readIf(path.join(blockDir, `${name}.js`)),
		blockComponents(projectRoot, name, blockDir),
	]);

	return {
		name,
		head,
		sampleContent: authored || sampleBlock(name, components),
		breakpoints: resolveBreakpoints(widths, meta),
		figmaUrl: figmaUrlFromMeta(meta),
		placeholder: !authored,
		variants: previewVariants(name, components, css, js),
		needs: previewNeeds(name, js),
	};
}

/** Route prefix for a block's in-iframe render, `/__eds_frame/<name>[/<variant>]`. */
export const FRAME_PREFIX = "/__eds_frame/";

/** The one block's frame on `eds block preview <name>`, the address aem-eds-studio's review frames. */
const SINGLE_FRAME = "/__eds_preview_frame";

/** Route prefix for one block's own page, with its menus, in the gallery's server. */
const BLOCK_PREFIX = "/__eds_block/";

const html = (body: string) => ({ body, type: "text/html; charset=utf-8" });

/** The block alone in its frame, in one of its variants or as its content has it. */
const innerPage = (block: LoadedBlock, variant?: string) =>
	html(
		buildInner(
			block.name,
			variant ? withVariant(block.sampleContent, block.name, variant) : block.sampleContent,
			block.head,
		),
	);

/** The block with the width and variant menus around it. */
const outerPage = (block: LoadedBlock, frameRoute: string) =>
	html(
		buildOuter({
			blockName: block.name,
			breakpoints: block.breakpoints,
			variants: block.variants,
			figmaUrl: block.figmaUrl,
			frameRoute,
			placeholder: block.placeholder,
		}),
	);

/** The frame a path asks for: `<prefix><name>` or `<prefix><name>/<variant>`. */
async function blockFrame(projectRoot: string, urlPath: string, widths?: string, dir?: string) {
	if (!urlPath.startsWith(FRAME_PREFIX)) return undefined;
	const [name, variant] = urlPath.slice(FRAME_PREFIX.length).split("/");
	if (!/^[a-z0-9-]+$/i.test(name)) return undefined;
	const block = await loadBlockForPreview(projectRoot, name, widths, dir);
	if (!block || (variant && !block.variants.includes(variant))) return undefined;
	return innerPage(block, variant);
}

/**
 * A draft lives outside blocks/, so its files are served under the block's
 * usual /blocks/<name>/ URLs from the draft folder instead.
 */
function serveBlockFrom(name: string, dir: string) {
	return async (urlPath: string) => {
		const prefix = `/blocks/${name}/`;
		if (!urlPath.startsWith(prefix)) return undefined;
		const file = path.join(dir, urlPath.slice(prefix.length));
		if (!isInside(dir, file) || !existsSync(file)) return undefined;
		return { body: await readFile(file, "utf-8"), type: mimeFor(file) };
	};
}

/** The preview frame of one block whose files sit in `dir` (a draft version), for screenshots. */
export async function startBlockFrameServer(
	projectRoot: string,
	name: string,
	dir: string,
	port: number,
): Promise<{ server: Awaited<ReturnType<typeof startServer>>; frame: string; block: LoadedBlock }> {
	const block = await loadBlockForPreview(projectRoot, name, undefined, dir);
	if (!block) throw new Error(`"${name}" has no ${name}.js or ${name}.css to show.`);
	const fromDraft = serveBlockFrom(name, dir);
	const server = await startServer(
		projectRoot,
		{},
		port,
		"127.0.0.1",
		async (urlPath) =>
			(await blockFrame(projectRoot, urlPath, undefined, dir)) ??
			(await fromDraft(urlPath)) ??
			(await previewFile(projectRoot, urlPath)),
	);
	return { server, frame: FRAME_PREFIX + name, block };
}

/**
 * Start a preview server that serves `/__eds_frame/<name>` (the harness render
 * of any block) on demand, for visual tests and content checks.
 */
export async function startFrameServer(
	projectRoot: string,
	widths: string | undefined,
	port: number,
): ReturnType<typeof startServer> {
	return startServer(
		projectRoot,
		{},
		port,
		"127.0.0.1",
		async (urlPath) =>
			(await blockFrame(projectRoot, urlPath, widths)) ?? (await previewFile(projectRoot, urlPath)),
	);
}

/** Content blocks that can be previewed (has css/js, not header/footer), sorted. */
async function listPreviewableBlocks(projectRoot: string): Promise<string[]> {
	return (await listBlocksWithCode(projectRoot)).filter((name) => !CHROME_BLOCKS.has(name));
}

/** The blocks a check runs on: the one named, which has to be in blocks/, or all of them. */
export async function blocksToCheck(projectRoot: string, name?: string): Promise<string[]> {
	if (!name) return listPreviewableBlocks(projectRoot);
	// The header and footer are checked only when named.
	if (!(await listBlocksWithCode(projectRoot)).includes(name))
		throw new Error(`No block "${name}" with a .css or .js file in blocks/.`);
	return [name];
}

async function listBlocksWithCode(projectRoot: string): Promise<string[]> {
	const blocksDir = path.join(projectRoot, "blocks");
	if (!existsSync(blocksDir)) return [];
	const entries = await readdir(blocksDir, { withFileTypes: true });
	const names: string[] = [];
	for (const e of entries) {
		if (!e.isDirectory()) continue;
		const dir = path.join(blocksDir, e.name);
		if (existsSync(path.join(dir, `${e.name}.css`)) || existsSync(path.join(dir, `${e.name}.js`))) {
			names.push(e.name);
		}
	}
	return names.sort();
}

/** A running preview: its URL and a way to tear it down (server + watcher). */
interface PreviewHandle {
	url: string;
	close: () => Promise<void>;
}

/**
 * Start the live preview server for a block **without blocking**: boots the
 * HTTP server, installs the live-reload file watcher, opens the browser and
 * prints the usual info, then returns a handle. The caller decides whether to
 * keep running (e.g. `previewBlock` waits for Ctrl+C) or to keep the preview up
 * in the background while doing more work (e.g. the `from-design` refine loop).
 * Returns null if the block can't be previewed.
 */
export async function startPreview(
	name: string,
	options: PreviewOptions = {},
): Promise<PreviewHandle | null> {
	const projectRoot = requireProject();
	if (!projectRoot) return null;

	const blockDir = options.blockDir ?? blockDirOf(projectRoot, name);
	if (!existsSync(blockDir)) {
		fail(`Block "${name}" not found at ${path.relative(projectRoot, blockDir)}/.`);
		return null;
	}
	if (
		!existsSync(path.join(blockDir, `${name}.css`)) &&
		!existsSync(path.join(blockDir, `${name}.js`))
	) {
		fail(`Block "${name}" has no ${name}.css / ${name}.js to preview.`);
		return null;
	}

	// header/footer are page chrome, not content blocks: their JS fetches the
	// nav/footer fragment (/nav.plain.html → 404 here) and expects the full page
	// runtime, so they can't render standalone. Warn rather than pretend.
	if (name === "header" || name === "footer") {
		logger.warn(`"${name}" is page chrome, not a content block: it won't render standalone here.`);
		logger.info(
			chalk.dim(
				`  It fetches the ${name === "header" ? "nav" : "footer"} fragment and needs the full page runtime.`,
			),
		);
		logger.info(
			chalk.dim("  Preview a content block instead (e.g. a block generated from a design)."),
		);
	}

	const block = await loadBlockForPreview(projectRoot, name, options.widths, options.blockDir);
	if (!block) return null;
	const { breakpoints, placeholder } = block;

	const port = Number.parseInt(options.port ?? "8777", 10);
	const fromDraft = options.blockDir ? serveBlockFrom(name, options.blockDir) : undefined;
	const server = await startServer(
		projectRoot,
		{ "/": outerPage(block, FRAME_PREFIX + name) },
		Number.isFinite(port) ? port : 8777,
		undefined,
		async (urlPath) =>
			(await blockFrame(
				projectRoot,
				urlPath === SINGLE_FRAME ? FRAME_PREFIX + name : urlPath,
				options.widths,
				options.blockDir,
			)) ??
			(await fromDraft?.(urlPath)) ??
			(await previewFile(projectRoot, urlPath)),
	);

	logger.logoOnce(ui.logo(`Preview: ${name}`));
	logger.info(ui.heading("Live preview", server.url));
	logger.info(
		ui.statusLine(
			"pass",
			"breakpoints",
			`${breakpoints.map((b) => `${b.width}${b.figma ? "✓" : ""}`).join(", ")}, Full`,
		),
	);
	if (placeholder) {
		logger.info(
			ui.statusLine(
				"warn",
				"content",
				`sample text: add blocks/${name}/_${name}.preview.html for your own`,
			),
		);
	}
	// Live reload: watch the block folder and push a browser refresh on change.
	let reloadTimer: NodeJS.Timeout | undefined;
	const watcher = watch(blockDir, { recursive: true }, () => {
		clearTimeout(reloadTimer);
		reloadTimer = setTimeout(() => server.reload(), 150);
	});

	logger.info("");
	logger.info(`  ${chalk.bold("➜")}  ${chalk.cyan(server.url)}`);
	logger.info(ui.statusLine("pass", "live reload", "edits to the block refresh the browser"));

	events.emit({
		type: "preview",
		name,
		url: server.url,
		...(options.version ? { version: options.version } : {}),
	});
	// A tool reading --json shows the page itself; don't pop a browser window.
	if (options.open !== false && !events.enabled) await openUrl(server.url);

	return {
		url: server.url,
		close: async () => {
			watcher.close();
			await server.close();
		},
	};
}

/**
 * The `eds block preview` command: start the preview and block until the user
 * stops it with Ctrl+C.
 */
export async function previewBlock(name: string, options: PreviewOptions = {}): Promise<void> {
	const handle = await startPreview(name, options);
	if (!handle) return;

	logger.info(chalk.dim(`  ${stopHint()}\n`));
	await waitForStop(handle.close);
}

/**
 * The `eds block preview` command with no block name: a live gallery of every
 * previewable block, each in its own width-honest iframe. Routes are computed
 * per request, so a block generated while the gallery is open shows up on the
 * next reload (the watcher refreshes the browser automatically).
 */
export async function galleryPreview(options: PreviewOptions = {}): Promise<void> {
	const projectRoot = requireProject();
	if (!projectRoot) return;

	const load = async (names: string[]) => {
		const blocks = await Promise.all(
			names.map((name) => loadBlockForPreview(projectRoot, name, options.widths)),
		);
		return blocks.filter((b): b is LoadedBlock => b !== null);
	};
	const dynamic = async (urlPath: string) => {
		if (urlPath === "/") {
			const blocks = await load(await listPreviewableBlocks(projectRoot));
			return html(
				buildGallery(
					blocks.map(({ name, ...b }) => ({
						...b,
						blockName: name,
						frameRoute: FRAME_PREFIX + name,
					})),
				),
			);
		}
		if (urlPath.startsWith(BLOCK_PREFIX)) {
			const name = urlPath.slice(BLOCK_PREFIX.length);
			if (!/^[a-z0-9-]+$/i.test(name)) return undefined;
			const [block] = await load([name]);
			return block && outerPage(block, FRAME_PREFIX + name);
		}
		return (
			(await blockFrame(projectRoot, urlPath, options.widths)) ??
			(await previewFile(projectRoot, urlPath))
		);
	};

	const port = Number.parseInt(options.port ?? "8777", 10);
	const server = await startServer(
		projectRoot,
		{},
		Number.isFinite(port) ? port : 8777,
		"127.0.0.1",
		dynamic,
	);

	const names = await listPreviewableBlocks(projectRoot);
	logger.logoOnce(ui.logo("Preview: gallery"));
	logger.info(ui.heading("Live gallery", server.url));
	logger.info(
		ui.statusLine(
			names.length ? "pass" : "warn",
			"blocks",
			names.length ? names.join(", ") : "none yet: generate one with eds block from-design",
		),
	);

	// Live reload: watch the whole blocks/ tree: new or edited blocks refresh.
	let reloadTimer: NodeJS.Timeout | undefined;
	const watcher = watch(path.join(projectRoot, "blocks"), { recursive: true }, () => {
		clearTimeout(reloadTimer);
		reloadTimer = setTimeout(() => server.reload(), 150);
	});

	logger.info("");
	logger.info(`  ${chalk.bold("➜")}  ${chalk.cyan(server.url)}`);
	logger.info(ui.statusLine("pass", "live reload", "new & edited blocks refresh the browser"));
	logger.info(chalk.dim(`  ${stopHint()}\n`));

	const blocks = await load(await listBlocksWithCode(projectRoot));
	events.emit({
		type: "preview",
		name: "gallery",
		url: server.url,
		blocks: blocks.map(({ name, variants, placeholder, needs }) => ({
			name,
			variants,
			sample: placeholder,
			frame: FRAME_PREFIX + name,
			page: BLOCK_PREFIX + name,
			...(needs ? { needs } : {}),
		})),
	});
	if (options.open !== false && !events.enabled) await openUrl(server.url);

	await waitForStop(async () => {
		watcher.close();
		await server.close();
	});
}
