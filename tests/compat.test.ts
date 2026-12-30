import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const old = path.join(root, "compat", "aem-eds-kit");
const manifest = (dir: string) => JSON.parse(readFileSync(path.join(dir, "package.json"), "utf-8"));

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the kit's names", () => {
	it("installs edsx and eds as the same command", () => {
		const { name, bin } = manifest(root);
		expect(name).toBe("edsx-kit");
		expect(Object.keys(bin).sort()).toEqual(["eds", "edsx"]);
		expect(bin.edsx).toBe(bin.eds);
	});

	it("lets npm install the old package next to this version of the kit", () => {
		const kit = manifest(root);
		const oldKit = manifest(old);
		const lowest = /^>=(\d+\.\d+\.\d+) <1$/.exec(oldKit.dependencies[kit.name])?.[1];
		expect(lowest).toBeDefined();
		expect(lowest?.localeCompare(kit.version, undefined, { numeric: true })).toBeLessThanOrEqual(0);
		expect(oldKit.files).toContain(oldKit.bin.eds);
		expect(oldKit.type).toBe("module");
		expect(readFileSync(path.join(old, oldKit.bin.eds), "utf-8")).toMatch(
			/^#!\/usr\/bin\/env node\n/,
		);
	});

	it("keeps `eds` from the old package running the new one, with its arguments", () => {
		dir = mkdtempSync(path.join(tmpdir(), "eds-compat-"));
		const kit = manifest(root);
		const oldKit = manifest(old);
		expect(oldKit.name).toBe("aem-eds-kit");
		expect(Object.keys(oldKit.dependencies)).toEqual([kit.name]);

		// edsx-kit as npm installs it, with a stand-in for the built command.
		const installed = path.join(dir, "node_modules", kit.name);
		mkdirSync(path.join(installed, path.dirname(kit.bin.eds)), { recursive: true });
		cpSync(path.join(root, "package.json"), path.join(installed, "package.json"));
		writeFileSync(
			path.join(installed, kit.bin.eds),
			"console.log(JSON.stringify(process.argv.slice(2)));",
		);
		cpSync(old, path.join(dir, "node_modules", oldKit.name), { recursive: true });

		const command = path.join(dir, "node_modules", oldKit.name, oldKit.bin.eds);
		const out = execFileSync(process.execPath, [command, "doctor", "--json"], {
			encoding: "utf-8",
		});
		expect(JSON.parse(out)).toEqual(["doctor", "--json"]);
	});
});
