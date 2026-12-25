import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import { openUrl } from "../lib/open-url.js";
import { findProjectRoot } from "../lib/project.js";
import { detectAuthoring } from "../lib/template/authoring.js";
import { assessReadiness, hasAemConnection, modelIds, UE_CONFIG_FILES } from "../lib/ue/check.js";
import { authorHost, contentPathOf, editorLink } from "../lib/ue/link.js";
import * as ui from "../lib/ui.js";

interface UeOpenOptions {
	author?: string;
	org?: string;
	open?: boolean;
}

async function readJson(file: string): Promise<unknown> {
	if (!existsSync(file)) return null;
	try {
		return JSON.parse(await readFile(file, "utf-8"));
	} catch {
		return null;
	}
}

/** Block directories under `blocks/`, each with whether a `_<name>.json` exists. */
async function scanBlocks(root: string): Promise<{ name: string; hasModelFile: boolean }[]> {
	const blocksDir = path.join(root, "blocks");
	if (!existsSync(blocksDir)) return [];
	const entries = await readdir(blocksDir, { withFileTypes: true });
	return entries
		.filter((e) => e.isDirectory())
		.map((e) => ({
			name: e.name,
			hasModelFile: existsSync(path.join(blocksDir, e.name, `_${e.name}.json`)),
		}));
}

/** `eds ue check` - report Universal Editor readiness (offline, no network). */
export async function ueCheck(): Promise<void> {
	const root = findProjectRoot();
	if (!root) {
		logger.error("Not inside an EDS project (no EDS project markers found).");
		process.exitCode = 1;
		return;
	}

	logger.logoOnce(ui.logo("Universal Editor - readiness"));

	const configPresent: Record<string, boolean> = {};
	for (const f of UE_CONFIG_FILES) configPresent[f] = existsSync(path.join(root, f));

	const componentModels = await readJson(path.join(root, "component-models.json"));
	const blocks = await scanBlocks(root);
	const { isUeProject, blocks: blockReadiness } = assessReadiness({
		configPresent,
		blocks,
		modelIds: modelIds(componentModels),
	});

	// Config files
	logger.info(ui.heading("Universal Editor config"));
	const names = [...UE_CONFIG_FILES];
	const w = ui.columnWidth(names);
	for (const f of names) {
		logger.info(ui.statusLine(configPresent[f] ? "pass" : "fail", f, undefined, w));
	}

	if (!isUeProject) {
		logger.info("");
		logger.warn(
			"This doesn't look like a Universal Editor (crosswalk) project - run `eds scaffold ue` first.",
		);
		process.exitCode = 1;
		return;
	}

	// head.html connection (informational - usually only needed for local editing)
	const headFile = path.join(root, "head.html");
	if (existsSync(headFile)) {
		const connected = hasAemConnection(await readFile(headFile, "utf-8"));
		logger.info(
			ui.statusLine(
				connected ? "pass" : "info",
				"head.html",
				connected ? "aemconnection present" : "no aemconnection (fine for cloud author)",
			),
		);
	}

	// Blocks
	logger.info(ui.heading("Blocks", `${blockReadiness.length} found`));
	if (blockReadiness.length === 0) {
		logger.info(chalk.dim("  No blocks yet."));
	} else {
		const bw = ui.columnWidth(blockReadiness.map((b) => b.name));
		for (const b of blockReadiness) {
			logger.info(ui.statusLine(b.editable ? "pass" : "warn", b.name, b.reason, bw));
		}
	}

	const editable = blockReadiness.filter((b) => b.editable).length;
	const notEditable = blockReadiness.length - editable;
	logger.info("");
	logger.info(ui.summary({ pass: editable, warn: notEditable }));
	logger.info(chalk.dim("  Open a page in the editor with `eds ue open <path>`."));
}

/** `eds ue open [path]` - build and open the Universal Editor deep link. */
export async function ueOpen(page = "/", options: UeOpenOptions = {}): Promise<void> {
	const root = findProjectRoot() ?? process.cwd();
	const address = options.author ?? (await detectAuthoring(root)).mountpoint ?? "";
	const author = authorHost(address);
	if (!author) {
		logger.error(
			options.author
				? `"${options.author}" isn't an AEM author, e.g. author-p1-e2.adobeaemcloud.com.`
				: "Name your AEM author: eds ue open <path> --author author-p1-e2.adobeaemcloud.com",
		);
		process.exitCode = 1;
		return;
	}

	const paths = (await readJson(path.join(root, "paths.json"))) as { mappings?: string[] } | null;
	const contentPath = contentPathOf(paths?.mappings ?? [], page);
	if (!contentPath) {
		logger.error(`paths.json has no mapping for ${page}, so its path in AEM isn't known.`);
		process.exitCode = 1;
		return;
	}

	const link = editorLink({ author, contentPath, org: options.org });
	events.emit({ type: "ue-link", path: page, contentPath, url: link });

	logger.info(ui.heading("Universal Editor"));
	logger.info(ui.accentLine("page", `${author}${contentPath}.html`));
	logger.info(ui.accentLine("open", link));

	if (options.open !== false) await openUrl(link);
	else logger.info(chalk.dim("  (use without --no-open to launch the browser)"));
}
