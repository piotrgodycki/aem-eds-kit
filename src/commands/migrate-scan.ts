import path from "node:path";
import chalk from "chalk";
import { fail } from "../lib/command.js";
import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import type { ComponentKind } from "../lib/migrate/core-components.js";
import { type MigrationScan, type ScannedComponent, scanAemProject } from "../lib/migrate/scan.js";
import * as ui from "../lib/ui.js";

const KINDS: Array<{ kind: ComponentKind; title: string; lead: string }> = [
	{ kind: "agent", title: "The agent ports it", lead: "own markup or logic, reviewed by a person" },
	{ kind: "standard", title: "A standard block", lead: "from the block collection, styling only" },
	{ kind: "none", title: "Nothing to build", lead: "plain content in the page" },
	{ kind: "decision", title: "Needs a decision", lead: "no match on Edge Delivery" },
];

const PLATFORMS: Record<MigrationScan["platform"], string> = {
	cloud: "AEM as a Cloud Service",
	"6.5": "AEM 6.5",
	unknown: "AEM (version not found in pom.xml)",
};

function componentLine(c: ScannedComponent, width: number): string {
	const used = c.uses
		? `${c.uses} on ${c.pages} ${c.pages === 1 ? "page" : "pages"}`
		: `in ${c.includedBy}`;
	const becomes = [c.becomes, c.why].filter(Boolean).join(". ");
	return ui.accentLine(c.name, `${used.padEnd(18)} ${chalk.dim(becomes)}`, width);
}

/** `eds migrate scan [dir]`: what an AEM project holds and what each part becomes on Edge Delivery. */
export async function migrateScan(dirArg: string | undefined): Promise<void> {
	const root = path.resolve(dirArg ?? ".");
	const scan = await scanAemProject(root);
	if (!scan)
		return fail(`No AEM project in ${root}: it has no jcr_root folder with content in it.`);
	events.emit({ type: "migration-scan", scan });

	const inUse = (c: ScannedComponent) => c.uses > 0 || c.includedBy !== undefined;
	const used = scan.components.filter(inUse);
	const unused = scan.components.filter((c) => !inUse(c));
	logger.info(ui.heading("AEM project", root));
	logger.info(ui.accentLine("Platform", PLATFORMS[scan.platform], 12));
	logger.info(
		ui.accentLine("Components", `${used.length} in use of ${scan.components.length}`, 12),
	);
	logger.info(
		ui.accentLine("Content", `${scan.pages} pages, ${scan.fragments} Experience Fragments`, 12),
	);

	const width = ui.columnWidth(used.map((c) => c.name));
	for (const { kind, title, lead } of KINDS) {
		const list = used.filter((c) => c.kind === kind);
		if (!list.length) continue;
		logger.info(ui.heading(title, `${list.length}, ${lead}`));
		for (const c of list) logger.info(componentLine(c, width));
	}
	if (unused.length) {
		logger.info(ui.heading("On no page", `${unused.length}, they can stay behind`));
		logger.info(chalk.dim(`  ${unused.map((c) => c.name).join(", ")}`));
	}

	logger.info(ui.heading("The rest of the project"));
	const { templates, backend } = scan;
	logger.info(
		ui.accentLine(
			"Templates",
			`${templates.editable} editable, ${templates.static} static, ${scan.policies} policies`,
			12,
		),
	);
	logger.info(
		ui.accentLine(
			"Styles",
			`${scan.styles} Style System styles, ${scan.stylesheets} SCSS or LESS files`,
			12,
		),
	);
	logger.info(ui.accentLine("Redirects", `${scan.redirects} dispatcher rules`, 12));
	logger.info(
		ui.accentLine(
			"Backend",
			`${backend.slingModels} Sling Models, ${backend.servlets} servlets, ${backend.osgiConfigs} OSGi configurations`,
			12,
		),
	);
}
