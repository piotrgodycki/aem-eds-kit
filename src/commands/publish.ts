import ora from "ora";
import { publishPage, publishPages } from "../lib/admin-api.js";
import { loadConfig } from "../lib/config.js";
import { findProjectRoot } from "../lib/project.js";
import { report, resolveAdminConfig } from "./preview.js";

interface PublishOptions {
	org?: string;
	site?: string;
	ref?: string;
}

export async function publish(paths: string[], options: PublishOptions): Promise<void> {
	const projectRoot = findProjectRoot();
	const config = await loadConfig(projectRoot);
	const adminConfig = resolveAdminConfig(config, options);

	if (!adminConfig) return;

	const spinner = ora(`Publishing ${paths.length} path(s)...`).start();

	const results =
		paths.length === 1
			? [await publishPage(adminConfig, paths[0])]
			: await publishPages(adminConfig, paths);

	spinner.stop();
	report("live", results);
}
