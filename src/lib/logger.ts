import chalk from "chalk";
import { events, plain } from "./events.js";

type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const LEVEL_ORDER: Record<LogLevel, number> = {
	debug: 0,
	info: 1,
	warn: 2,
	error: 3,
	silent: 4,
};

function getLevel(): LogLevel {
	const env = process.env.EDS_LOG_LEVEL?.toLowerCase();
	if (env && env in LEVEL_ORDER) return env as LogLevel;
	return "info";
}

let currentLevel: LogLevel = getLevel();
let quiet = false;
let logoShown = false;

function shouldLog(level: LogLevel): boolean {
	if (quiet) return level === "error";
	return LEVEL_ORDER[level] >= LEVEL_ORDER[currentLevel];
}

/** Mirror a log line into the `--json` event stream (blank lines are layout, not news). */
function logEvent(level: "debug" | "info" | "success" | "warn" | "error", args: unknown[]) {
	if (!events.enabled) return;
	const message = plain(args).trim();
	if (message) events.emit({ type: "log", level, message });
}

export const logger = {
	setLevel(level: LogLevel) {
		currentLevel = level;
	},
	setQuiet(q: boolean) {
		quiet = q;
	},

	debug(...args: unknown[]) {
		if (shouldLog("debug")) logEvent("debug", args);
		if (shouldLog("debug")) console.error(chalk.gray("[debug]"), ...args);
	},
	info(...args: unknown[]) {
		logEvent("info", args);
		if (shouldLog("info")) console.error(...args);
	},
	/**
	 * Print the brand logo at most once per process. The interactive menu and
	 * every command call this, so running a command directly shows the logo,
	 * while picking it from the menu (which already showed it) doesn't repeat it.
	 */
	logoOnce(art: string) {
		if (logoShown) return;
		logoShown = true;
		if (shouldLog("info")) console.error(art);
	},

	success(...args: unknown[]) {
		logEvent("success", args);
		if (shouldLog("info")) console.error(chalk.green("✓"), ...args);
	},
	warn(...args: unknown[]) {
		logEvent("warn", args);
		if (shouldLog("warn")) console.error(chalk.yellow("⚠"), ...args);
	},
	error(...args: unknown[]) {
		logEvent("error", args);
		if (shouldLog("error")) console.error(chalk.red("✗"), ...args);
	},
};
