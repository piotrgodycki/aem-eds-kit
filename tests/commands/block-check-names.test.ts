import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ root: "" }));
vi.mock("../../src/lib/project.js", () => ({ findProjectRoot: () => h.root }));

import { blockCheck } from "../../src/commands/block/check.js";
import { blocksToCheck } from "../../src/commands/block/preview.js";
import { visualTest } from "../../src/commands/block/test.js";
import { logger } from "../../src/lib/logger.js";

describe("the blocks a check runs on", () => {
	let errors: string[] = [];

	beforeEach(async () => {
		h.root = await mkdtemp(path.join(os.tmpdir(), "eds-check-"));
		for (const name of ["hero", "cards"]) {
			await mkdir(path.join(h.root, "blocks", name), { recursive: true });
			await writeFile(path.join(h.root, "blocks", name, `${name}.css`), `.${name} {}`);
		}
		errors = [];
		vi.spyOn(logger, "error").mockImplementation((m) => void errors.push(String(m)));
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		process.exitCode = undefined;
		await rm(h.root, { recursive: true, force: true });
	});

	it("are all of them without a name, and the named one with it", async () => {
		expect(await blocksToCheck(h.root)).toEqual(["cards", "hero"]);
		expect(await blocksToCheck(h.root, "hero")).toEqual(["hero"]);
	});

	it("take the header when it is named, and leave it out otherwise", async () => {
		await mkdir(path.join(h.root, "blocks/header"), { recursive: true });
		await writeFile(path.join(h.root, "blocks/header/header.js"), "export default () => {};");

		expect(await blocksToCheck(h.root, "header")).toEqual(["header"]);
		expect(await blocksToCheck(h.root)).toEqual(["cards", "hero"]);
	});

	it("refuse a folder with no code in it", async () => {
		await mkdir(path.join(h.root, "blocks/empty"), { recursive: true });
		await expect(blocksToCheck(h.root, "empty")).rejects.toThrow("with a .css or .js file");
	});

	it("never include a name that is not a folder in blocks/", async () => {
		await expect(blocksToCheck(h.root, "nope")).rejects.toThrow(
			'No block "nope" with a .css or .js file in blocks/.',
		);
		await expect(blocksToCheck(h.root, "../blocks/hero")).rejects.toThrow("No block");
	});

	it("block check fails for a block that does not exist", async () => {
		await blockCheck("nope");
		expect(process.exitCode).toBe(1);
		expect(errors).toEqual(['No block "nope" with a .css or .js file in blocks/.']);
	});

	it("block test fails for a block that does not exist", async () => {
		await visualTest("nope");
		expect(process.exitCode).toBe(1);
		expect(errors).toEqual(['No block "nope" with a .css or .js file in blocks/.']);
	});

	it.each(["abc", "1%", "-0.1", "2", "", " "])(
		"block test refuses --threshold %s",
		async (threshold) => {
			await visualTest("hero", { threshold });
			expect(process.exitCode).toBe(1);
			expect(errors).toEqual([
				`--threshold is a ratio from 0 to 1, such as 0.01. Got "${threshold}".`,
			]);
		},
	);
});
