import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { fail, requireProject } from "../lib/command.js";
import { blockDir } from "../lib/draft.js";
import { logger } from "../lib/logger.js";
import { injectJsonLd, SCHEMA_TYPES, schemaTypeById } from "../lib/schema/jsonld.js";
import * as ui from "../lib/ui.js";

interface SchemaOptions {
	/** schema.org type id (e.g. Article, FAQPage). Prompted when omitted. */
	type?: string;
	yes?: boolean;
}

/**
 * `eds schema block <name>` - inject a JSON-LD (schema.org) builder into a
 * block's `decorate()`, appending structured data to the document head.
 */
export async function schemaBlock(blockName: string, options: SchemaOptions = {}): Promise<void> {
	const projectRoot = requireProject();
	if (!projectRoot) return;

	logger.logoOnce(ui.logo("Schema - JSON-LD"));

	const jsPath = path.join(blockDir(projectRoot, blockName), `${blockName}.js`);
	if (!existsSync(jsPath))
		return fail(`Block "${blockName}" not found (no blocks/${blockName}/${blockName}.js).`);

	let typeId = options.type;
	if (!typeId && !options.yes) {
		const { select } = await import("../lib/prompts.js");
		typeId = await select({
			message: "Which schema.org type?",
			choices: SCHEMA_TYPES.map((t) => ({ name: `${t.id} - ${t.label}`, value: t.id })),
		});
	}
	const type = typeId ? schemaTypeById(typeId) : undefined;
	if (!type)
		return fail(
			`Unknown schema type "${typeId}". Options: ${SCHEMA_TYPES.map((t) => t.id).join(", ")}`,
		);

	const res = injectJsonLd(await readFile(jsPath, "utf-8"), type);
	if (!res.changed) {
		logger.warn(`Not added: ${res.reason}.`);
		return;
	}
	await writeFile(jsPath, res.js);

	logger.info(ui.heading("JSON-LD added"));
	logger.info(ui.accentLine(`blocks/${blockName}/${blockName}.js`, `${type.id} (${type.label})`));
	logger.info("");
	logger.info(
		chalk.dim(
			"  Review the generated object - some fields are heuristic or TODO. Validate at search.google.com/test/rich-results.",
		),
	);
}
