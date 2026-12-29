/**
 * Visual-regression helpers: screenshot a preview route with Playwright and
 * diff two PNGs with pixelmatch. Playwright / pixelmatch / pngjs are optional
 * dependencies (heavy, and only needed for `eds block test`), loaded lazily via
 * a non-literal specifier so the build doesn't require them.
 */

import path from "node:path";
import { blockDir } from "../draft.js";
import { loadOptional } from "../optional-dep.js";

const INSTALL_HINT =
	"Visual testing needs extra tools. Install them with:\n" +
	"  npm i -D playwright pixelmatch pngjs && npx playwright install chromium";

/** Directory holding a block's committed baseline screenshots. */
export function baselineDir(projectRoot: string, blockName: string): string {
	return path.join(blockDir(projectRoot, blockName), "__snapshots__");
}

/** Path of one baseline screenshot (`blocks/<name>/__snapshots__/<name>-<width>.png`). */
export function baselinePath(projectRoot: string, blockName: string, width: number): string {
	return path.join(baselineDir(projectRoot, blockName), `${blockName}-${width}.png`);
}

/** Format a 0..1 diff ratio as a percentage string. */
export function formatRatio(ratio: number): string {
	return `${(ratio * 100).toFixed(2)}%`;
}

/**
 * Screenshot a URL at a given viewport width with headless Chromium. With a
 * `selector`, only that element is captured (a block, without the empty
 * viewport below it); without one, or if it isn't found, the full page.
 */
export async function screenshotRoute(
	url: string,
	width: number,
	selector?: string,
	viewportHeight = 900,
	/** An element to show as Select does, its box and values drawn on (the whole page is captured). */
	inspect?: string,
	/** Device pixel ratio: 2 matches a design exported at 2x. */
	scale = 1,
): Promise<Buffer> {
	const browser = await openBrowser();
	try {
		const page = await browser.newPage({
			viewport: { width, height: viewportHeight },
			deviceScaleFactor: scale,
		});
		await page.goto(url, { waitUntil: "networkidle" });
		await page.waitForTimeout(300); // let decorate() + fonts settle
		if (inspect) {
			const found = await page.evaluate(
				(sel: string) =>
					(window as unknown as { __edsInspect?: (s: string) => boolean }).__edsInspect?.(sel) ??
					false,
				inspect,
			);
			if (!found) throw new Error(`No element matches ${inspect} in the preview.`);
			return (await page.screenshot({ fullPage: true })) as Buffer;
		}
		const el = selector ? page.locator(selector).first() : null;
		if (el && (await el.count())) return (await el.screenshot()) as Buffer;
		return (await page.screenshot({ fullPage: true })) as Buffer;
	} finally {
		await browser.close();
	}
}

/** The top of a page as a small picture (640x400 of a 1920px wide page), for a list of pages. */
export async function screenshotTop(url: string): Promise<Buffer> {
	const browser = await openBrowser();
	try {
		const page = await browser.newPage({
			viewport: { width: 1920, height: 1200 },
			deviceScaleFactor: 1 / 3,
		});
		await page.goto(url, { waitUntil: "load" });
		// A site's own scripts may keep the network busy for good, so the wait for quiet has a limit.
		await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
		await page.waitForTimeout(300); // let decorate() + fonts settle
		return (await page.screenshot()) as Buffer;
	} finally {
		await browser.close();
	}
}

export async function openBrowser() {
	// biome-ignore lint/suspicious/noExplicitAny: optional dep, no types installed
	const pw = await loadOptional<{ chromium: any }>("playwright");
	if (!pw) throw new Error(INSTALL_HINT);
	return launchChromium(pw.chromium);
}

/**
 * Headless Chromium: the one EDS_CHROMIUM points at, else Playwright's own
 * build when it is installed, else the Chrome or Edge already on the computer,
 * so screenshots work without a separate browser download.
 */
// biome-ignore lint/suspicious/noExplicitAny: optional dep, no types installed
async function launchChromium(chromium: any) {
	const tries = [
		...(process.env.EDS_CHROMIUM ? [{ executablePath: process.env.EDS_CHROMIUM }] : []),
		{},
		{ channel: "chrome" },
		{ channel: "msedge" },
	];
	let first: unknown;
	for (const options of tries) {
		try {
			return await chromium.launch(options);
		} catch (err) {
			first ??= err;
		}
	}
	throw new Error(
		`No Chromium to take screenshots with (${(first as Error).message.split("\n")[0]}). Install Chrome, or run: npx playwright install chromium`,
	);
}

interface DiffResult {
	diffPixels: number;
	totalPixels: number;
	ratio: number;
	width: number;
	height: number;
	/** True when the two images differ in dimensions (not comparable pixel-wise). */
	sizeMismatch?: boolean;
	/** Dimensions of the second image, when they differ from the first. */
	otherWidth?: number;
	otherHeight?: number;
	/** The rendered diff image (only when dimensions match). */
	diffPng?: Buffer;
}

// biome-ignore lint/suspicious/noExplicitAny: optional deps, no types installed
async function loadImgLibs(): Promise<{ PNG: any; pixelmatch: any }> {
	// biome-ignore lint/suspicious/noExplicitAny: optional deps, no types installed
	const png = await loadOptional<{ PNG: any }>("pngjs");
	// biome-ignore lint/suspicious/noExplicitAny: optional deps, no types installed
	const pm = await loadOptional<{ default: any }>("pixelmatch");
	if (!png || !pm) throw new Error(INSTALL_HINT);
	return { PNG: png.PNG, pixelmatch: pm.default };
}

/** Pixel-diff two PNG buffers. Different dimensions → `sizeMismatch` (ratio 1). */
export async function comparePng(a: Buffer, b: Buffer): Promise<DiffResult> {
	const { PNG, pixelmatch } = await loadImgLibs();
	const imgA = PNG.sync.read(a);
	const imgB = PNG.sync.read(b);
	if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
		return {
			diffPixels: -1,
			totalPixels: 0,
			ratio: 1,
			sizeMismatch: true,
			width: imgA.width,
			height: imgA.height,
			otherWidth: imgB.width,
			otherHeight: imgB.height,
		};
	}
	const { width, height } = imgA;
	const diff = new PNG({ width, height });
	const diffPixels = pixelmatch(imgA.data, imgB.data, diff.data, width, height, { threshold: 0.1 });
	const totalPixels = width * height;
	return {
		diffPixels,
		totalPixels,
		ratio: totalPixels ? diffPixels / totalPixels : 0,
		width,
		height,
		diffPng: PNG.sync.write(diff),
	};
}

/**
 * Diff the common top-left region of two PNGs that may differ in size (crops
 * both to the smaller width × height). Used for the design↔render comparison,
 * where the Figma frame and the rendered block rarely match exactly - so the
 * result is **approximate** (placeholders vs real content, responsive height).
 */
export async function compareOverlap(a: Buffer, b: Buffer): Promise<DiffResult> {
	const { PNG, pixelmatch } = await loadImgLibs();
	const imgA = PNG.sync.read(a);
	const imgB = PNG.sync.read(b);
	const width = Math.min(imgA.width, imgB.width);
	const height = Math.min(imgA.height, imgB.height);

	const cropA = new PNG({ width, height });
	const cropB = new PNG({ width, height });
	// `PNG.sync.read` returns plain image data, not a PNG instance - use the static blit.
	PNG.bitblt(imgA, cropA, 0, 0, width, height, 0, 0);
	PNG.bitblt(imgB, cropB, 0, 0, width, height, 0, 0);

	const diff = new PNG({ width, height });
	const diffPixels = pixelmatch(cropA.data, cropB.data, diff.data, width, height, {
		threshold: 0.1,
	});
	const totalPixels = width * height;
	return {
		diffPixels,
		totalPixels,
		ratio: totalPixels ? diffPixels / totalPixels : 0,
		width,
		height,
		diffPng: PNG.sync.write(diff),
	};
}
