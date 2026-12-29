import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { logger } from "./logger.js";
import { type EdsConfig, edsConfigSchema } from "./schemas.js";

const GLOBAL_CONFIG_DIR = path.join(homedir(), ".eds");
const GLOBAL_CONFIG_PATH = path.join(GLOBAL_CONFIG_DIR, "config.json");
const PROJECT_CONFIG_NAME = ".edsrc.json";

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/** {} when there is no file, or an empty one. Anything else that isn't a JSON object is an error, never an empty config. */
async function loadJsonFile(filePath: string): Promise<Raw> {
	let text: string;
	try {
		text = await readFile(filePath, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw new Error(`Couldn't read ${filePath}: ${(err as Error).message}`);
	}
	if (!text.trim()) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (err) {
		throw new Error(`${filePath} isn't valid JSON: ${(err as Error).message}`);
	}
	if (!isObject(parsed)) throw new Error(`${filePath} isn't a JSON object.`);
	return parsed;
}

/**
 * .edsrc.json as written, unchecked, and {} when there is none. For the keys
 * the schema doesn't hold (pageMeta, events) and for saving one key without
 * dropping the others: it throws on a file it can't read, so a save never
 * writes over one. Settings the CLI acts on come from loadConfig.
 */
export const readProjectConfig = (projectRoot: string) =>
	loadJsonFile(path.join(projectRoot, PROJECT_CONFIG_NAME));

export const saveProjectConfig = (projectRoot: string, config: Raw) =>
	writeFile(path.join(projectRoot, PROJECT_CONFIG_NAME), `${JSON.stringify(config, null, 2)}\n`);

/**
 * The project's own DA org and site, as written. The global config is left out
 * here: it must not outrank the project's fstab.yaml.
 */
export async function projectAdmin(projectRoot: string): Promise<{ org?: string; site?: string }> {
	const { admin } = await readProjectConfig(projectRoot);
	if (!isObject(admin)) return {};
	const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
	return { org: text(admin.org), site: text(admin.site) };
}

const warned = new Set<string>();
function warnOnce(message: string) {
	if (warned.has(message)) return;
	warned.add(message);
	logger.warn(message);
}

/** One file's settings. A bad value costs its own section, not the token and the agent beside it. */
async function checked(filePath: string): Promise<EdsConfig> {
	let raw: Raw;
	try {
		raw = await loadJsonFile(filePath);
	} catch (err) {
		warnOnce(`Ignoring the config: ${(err as Error).message}`);
		return {};
	}
	const result = edsConfigSchema.safeParse(raw);
	if (result.success) return result.data;
	const bad = new Set(result.error.issues.map((issue) => String(issue.path[0])));
	warnOnce(`Ignoring ${[...bad].join(", ")} in ${filePath}: not what eds expects there.`);
	return edsConfigSchema.parse(
		Object.fromEntries(Object.entries(raw).filter(([key]) => !bad.has(key))),
	);
}

/**
 * The global config with the project's on top. A section the project sets
 * replaces the global one whole: a repository must not be able to point a
 * global key (local.apiKey) at a server of its own choosing.
 */
export async function loadConfig(projectRoot?: string): Promise<EdsConfig> {
	const global = await checked(GLOBAL_CONFIG_PATH);
	const project = projectRoot ? await checked(path.join(projectRoot, PROJECT_CONFIG_NAME)) : {};
	return { ...global, ...project };
}

export function globalConfigDir(): string {
	return GLOBAL_CONFIG_DIR;
}

export function globalConfigPath(): string {
	return GLOBAL_CONFIG_PATH;
}

export function globalConfigExists(): boolean {
	return existsSync(GLOBAL_CONFIG_PATH);
}
