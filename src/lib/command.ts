import { logger } from "./logger.js";
import { findProjectRoot } from "./project.js";

/** A command never calls process.exit: output still being written would be cut off. */
export function fail(message: string): undefined {
	logger.error(message);
	process.exitCode = 1;
	return undefined;
}

export function requireProject(hint?: string): string | undefined {
	const missing = "Not inside an EDS project (no EDS project markers found).";
	return findProjectRoot() ?? fail(hint ? `${missing} ${hint}` : missing);
}
