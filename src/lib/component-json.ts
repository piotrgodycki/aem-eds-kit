/**
 * The Universal Editor's `component-*.json` in a project that keeps their
 * sources in `models/` and next to each block. Such a project builds them with
 * merge-json-cli in `npm run build:json`; eds merges them itself, so a change it
 * makes never needs to run the project's scripts.
 */

import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const BUILT = ["component-definition.json", "component-models.json", "component-filters.json"];

/** A file the merge builds: whether what is there now is exactly what its sources give. */
interface BuiltFile {
	file: string;
	inSync: boolean;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const isObject = (v: Json): v is { [key: string]: Json } =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const readJson = async (file: string) => JSON.parse(await readFile(file, "utf-8")) as Json;

/** The value at `/a/b`; an array is searched by its items' id or name. */
function at(pointer: string, value: Json): Json {
	let found: Json | undefined = value;
	for (const key of pointer.split("/").filter(Boolean)) {
		if (Array.isArray(found))
			found = found.find((item) => isObject(item) && (item.id === key || item.name === key));
		else found = isObject(found ?? null) ? (found as { [key: string]: Json })[key] : undefined;
		if (!found) throw new Error(`nothing at ${pointer}`);
	}
	return found;
}

/** The files a reference names, sorted; `*` stands for part of a file or folder name. */
async function filesFor(root: string, dir: string, pattern: string): Promise<string[]> {
	let found = [dir];
	for (const part of pattern.split("/")) {
		if (!part.includes("*")) {
			found = found.map((d) => path.join(d, part));
			continue;
		}
		if (part.includes("**")) throw new Error(`can't read the pattern ${pattern}`);
		const name = new RegExp(
			`^${part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`,
		);
		const next: string[] = [];
		for (const d of found)
			for (const entry of existsSync(d) ? await readdir(d) : [])
				if (name.test(entry) && !entry.startsWith(".")) next.push(path.join(d, entry));
		found = next;
	}
	for (const f of found)
		if (path.relative(root, f).startsWith("..")) throw new Error(`${pattern} leaves the project`);
	return pattern.includes("*") ? found.filter((f) => existsSync(f)).sort() : found;
}

/** `value` with every `"..."` reference replaced by what it names, as merge-json-cli does. */
async function resolve(root: string, file: string, value: Json, self: Json): Promise<Json> {
	const named = async (ref: string): Promise<Json[]> => {
		const [target, pointer = "/"] = ref.split("#");
		if (!target) return [await resolve(root, file, at(pointer, self), self)];
		const files = await filesFor(root, path.dirname(file), target);
		return Promise.all(
			files.map(async (f) => {
				const other = await readJson(f);
				return resolve(root, f, at(pointer, other), other);
			}),
		);
	};
	/** The referenced object's keys, in place of the `"..."` key. */
	const spread = (into: { [key: string]: Json }, from: Json) =>
		Object.fromEntries(
			Object.entries(into).flatMap(([k, v]) =>
				k === "..." ? Object.entries(from ?? {}) : [[k, v]],
			),
		);

	if (Array.isArray(value)) {
		const items = await Promise.all(
			value.map(async (item): Promise<Json[]> => {
				if (!isObject(item) || typeof item["..."] !== "string")
					return [await resolve(root, file, item, self)];
				const values = await named(item["..."]);
				return Object.keys(item).length === 1 ? values.flat() : values.map((v) => spread(item, v));
			}),
		);
		return items.flat();
	}
	if (!isObject(value)) return value;
	if (typeof value["..."] === "string") return spread(value, (await named(value["..."]))[0]);
	const entries = await Promise.all(
		Object.entries(value).map(async ([k, v]) => [k, await resolve(root, file, v, self)] as const),
	);
	return Object.fromEntries(entries);
}

async function build(root: string, file: string): Promise<Json> {
	const source = path.join(root, "models", `_${file}`);
	const value = await readJson(source);
	return resolve(root, source, value, value);
}

/** The built files in this project, before a change; none when it has no sources in `models/`. */
export async function builtFiles(root: string): Promise<BuiltFile[]> {
	const files = BUILT.filter(
		(f) => existsSync(path.join(root, f)) && existsSync(path.join(root, "models", `_${f}`)),
	);
	return Promise.all(
		files.map(async (file) => {
			try {
				const [now, built] = await Promise.all([
					readJson(path.join(root, file)),
					build(root, file),
				]);
				return { file, inSync: JSON.stringify(now) === JSON.stringify(built) };
			} catch {
				return { file, inSync: false };
			}
		}),
	);
}

/**
 * Build the files again after a change. One that didn't match its sources
 * before is left alone: rebuilding it would bring in differences nobody asked
 * for. Returns what a person still has to do.
 */
export async function rebuild(
	root: string,
	before: BuiltFile[],
	changed: string[],
): Promise<string[]> {
	if (
		!changed.some(
			(f) => f.startsWith("models/") || BUILT.includes(f) || /^blocks\/.*\/_[^/]+\.json$/.test(f),
		)
	)
		return [];
	const left: string[] = [];
	for (const { file, inSync } of before) {
		if (!inSync) {
			left.push(
				`${file} didn't match its sources in models/ before this change, so it wasn't rebuilt. Run npm run build:json.`,
			);
			continue;
		}
		try {
			const target = path.join(root, file);
			const end = (await readFile(target, "utf-8")).endsWith("\n") ? "\n" : "";
			await writeFile(target, JSON.stringify(await build(root, file), null, 2) + end);
		} catch (err) {
			left.push(`${file} couldn't be rebuilt from models/: ${(err as Error).message}.`);
		}
	}
	return left;
}
