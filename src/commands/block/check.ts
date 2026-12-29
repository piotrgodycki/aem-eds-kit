import chalk from "chalk";
import { fail, requireProject } from "../../lib/command.js";
import { logger } from "../../lib/logger.js";
import { auditRoute, type Finding } from "../../lib/preview/content-check.js";
import * as ui from "../../lib/ui.js";
import {
	blocksToCheck,
	FRAME_PREFIX,
	loadBlockForPreview,
	startBlockFrameServer,
	startFrameServer,
} from "./preview.js";

interface CheckOptions {
	widths?: string;
	port?: string;
	/** Fail (exit non-zero) on warnings too, not just errors. */
	strict?: boolean;
}

/** The widest breakpoint is enough for content / a11y / CLS checks. */
const widest = (breakpoints: Array<{ width: number }>) =>
	Math.max(...breakpoints.map((b) => b.width));

function printFindings(name: string, width: number, findings: Finding[]): void {
	logger.info(ui.heading(name, `${width}px`));
	if (!findings.length) logger.info(ui.statusLine("pass", "clean", "no issues"));
	for (const f of findings)
		logger.info(ui.statusLine(f.level === "error" ? "fail" : "warn", f.rule, f.detail));
}

/** The same check on a block whose files sit in `dir` (a draft version). */
export async function checkBlockIn(
	projectRoot: string,
	name: string,
	dir: string,
	port: number,
): Promise<Finding[]> {
	const { server, frame, block } = await startBlockFrameServer(projectRoot, name, dir, port);
	try {
		const width = widest(block.breakpoints);
		const findings = await auditRoute(
			`${server.url}${frame.slice(1)}`,
			width,
			block.placeholder ? undefined : block.sampleContent,
		);
		printFindings(name, width, findings);
		return findings;
	} finally {
		await server.close();
	}
}

/**
 * Content / link / a11y check: render each block (after decorate) and flag
 * missing image alt, missing image dimensions (CLS), links/buttons with no
 * accessible name, empty hrefs and inline handlers. No name → all blocks.
 * Exits non-zero on any error (or any warning with --strict).
 */
export async function blockCheck(
	name: string | undefined,
	options: CheckOptions = {},
): Promise<void> {
	const projectRoot = requireProject();
	if (!projectRoot) return;

	let names: string[];
	try {
		names = await blocksToCheck(projectRoot, name);
	} catch (err) {
		return fail((err as Error).message);
	}
	if (!names.length) {
		logger.warn("No previewable blocks to check.");
		return;
	}

	const port = Number.parseInt(options.port ?? "8789", 10);
	const server = await startFrameServer(
		projectRoot,
		options.widths,
		Number.isFinite(port) ? port : 8789,
	);

	logger.logoOnce(ui.logo("Content check"));
	let errors = 0;
	let warnings = 0;
	let clean = 0;

	try {
		for (const n of names) {
			const b = await loadBlockForPreview(projectRoot, n, options.widths);
			if (!b) continue;
			const width = widest(b.breakpoints);
			const findings = await auditRoute(
				`${server.url}${FRAME_PREFIX.slice(1)}${n}`,
				width,
				b.placeholder ? undefined : b.sampleContent,
			);

			printFindings(n, width, findings);
			if (!findings.length) clean++;
			for (const f of findings) {
				if (f.level === "error") errors++;
				else warnings++;
			}
		}
	} catch (err) {
		return fail(err instanceof Error ? err.message : String(err));
	} finally {
		await server.close();
	}

	logger.info("");
	logger.info(
		`${chalk.green(`${clean} clean`)} · ${chalk.red(`${errors} error(s)`)} · ${chalk.yellow(`${warnings} warning(s)`)}`,
	);
	if (errors > 0 || (options.strict && warnings > 0)) process.exitCode = 1;
}
