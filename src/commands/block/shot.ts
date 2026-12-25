import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { events } from "../../lib/events.js";
import { logger } from "../../lib/logger.js";
import { screenshotRoute } from "../../lib/preview/visual.js";
import { findProjectRoot } from "../../lib/project.js";
import { startBlockFrameServer } from "./preview.js";

interface ShotOptions {
	element: string;
	variant?: string;
	width?: string;
	port?: string;
}

/**
 * One element of a block, as QA sees it with Select in aem-eds-studio: a screenshot
 * at the device's width with the element's margin, padding and values drawn on. It
 * goes to tmp/eds-cli/qa/, so it never reaches the repository.
 */
export async function shootElement(
	root: string,
	name: string,
	/** The block's folder, and the draft version it is, if any. */
	from: { dir: string; version?: number },
	options: ShotOptions,
): Promise<void> {
	const number = (value: string | undefined, fallback: number) =>
		Number.parseInt(value ?? "", 10) || fallback;
	try {
		const { server, frame, block } = await startBlockFrameServer(
			root,
			name,
			from.dir,
			number(options.port, 8789),
		);
		try {
			const { element, variant } = options;
			if (variant && !block.variants.includes(variant))
				throw new Error(`"${name}" has no variant "${variant}".`);
			const shot = await screenshotRoute(
				server.url + frame.slice(1) + (variant ? `/${encodeURIComponent(variant)}` : ""),
				number(options.width, 1280),
				undefined,
				900,
				element,
			);
			const label = from.version ? `${name}-v${from.version}` : name;
			const file = path.join(root, "tmp", "eds-cli", "qa", `${label}-${Date.now()}.png`);
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, shot);
			events.emit({ type: "element-shot", name, version: from.version, element, file });
			logger.success(`${element} → ${path.relative(root, file)}`);
		} finally {
			await server.close();
		}
	} catch (err) {
		logger.error((err as Error).message);
		process.exitCode = 1;
	}
}

/** `eds block shot <name> --element <selector>`: an element of a block in blocks/. */
export async function blockShot(name: string, options: ShotOptions): Promise<void> {
	const root = findProjectRoot();
	if (!root) {
		logger.error("Not inside an EDS project (no EDS project markers found).");
		process.exitCode = 1;
		return;
	}
	if (!/^[a-z0-9-]+$/i.test(name)) {
		logger.error("A block's name has letters, digits and hyphens only.");
		process.exitCode = 1;
		return;
	}
	await shootElement(root, name, { dir: path.join(root, "blocks", name) }, options);
}
