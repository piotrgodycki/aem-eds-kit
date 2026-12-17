import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	assess,
	type BranchRules,
	codeOwners,
	fromClassic,
	fromRulesets,
	readCodeOwners,
} from "../../src/lib/repo-rules.js";
import {
	codeOwnersFile,
	invalidOwners,
	writeCodeOwners,
} from "../../src/lib/scaffold/codeowners.js";

const dirs: string[] = [];
async function freshProject(): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), "eds-repo-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const status = (checks: ReturnType<typeof assess>, name: string) =>
	checks.find((c) => c.name === name)?.status;

describe("fromRulesets", () => {
	it("reads a pull request rule, checks, force push and deletion", () => {
		const rules = fromRulesets([
			{ type: "deletion" },
			{ type: "non_fast_forward" },
			{
				type: "pull_request",
				parameters: { required_approving_review_count: 1, require_code_owner_review: true },
			},
			{
				type: "required_status_checks",
				parameters: { required_status_checks: [{ context: "test" }] },
			},
		]);
		expect(rules).toMatchObject({
			pullRequest: true,
			approvals: 1,
			codeOwnerReview: true,
			statusChecks: ["test"],
			blocksForcePush: true,
			blocksDeletion: true,
		});
	});

	it("keeps the strictest of several rulesets", () => {
		const rules = fromRulesets([
			{ type: "pull_request", parameters: { required_approving_review_count: 2 } },
			{ type: "pull_request", parameters: { required_approving_review_count: 0 } },
		]);
		expect(rules.approvals).toBe(2);
	});
});

describe("fromClassic", () => {
	it("adds classic protection, which blocks force pushes unless allowed", () => {
		const rules = fromClassic({
			required_pull_request_reviews: {
				required_approving_review_count: 1,
				require_code_owner_reviews: true,
			},
			required_status_checks: { contexts: ["ci"] },
			allow_force_pushes: { enabled: false },
			allow_deletions: { enabled: true },
		});
		expect(rules).toMatchObject({
			pullRequest: true,
			approvals: 1,
			codeOwnerReview: true,
			statusChecks: ["ci"],
			blocksForcePush: true,
			blocksDeletion: false,
		});
	});
});

describe("codeOwners", () => {
	it("lists the owners and skips comments", () => {
		expect(codeOwners("# devs\n* @acme/eds-devs\n/blocks/ @ana @acme/eds-devs # blocks\n")).toEqual(
			["@acme/eds-devs", "@ana"],
		);
	});
});

describe("assess", () => {
	const open: BranchRules = fromRulesets([]);
	const strict: BranchRules = fromRulesets([
		{ type: "deletion" },
		{ type: "non_fast_forward" },
		{
			type: "pull_request",
			parameters: { required_approving_review_count: 1, require_code_owner_review: true },
		},
		{
			type: "required_status_checks",
			parameters: { required_status_checks: [{ context: "test" }] },
		},
	]);

	it("fails an unprotected branch", () => {
		const checks = assess("main", open, null);
		expect(status(checks, "Pull request before merging")).toBe("fail");
		expect(status(checks, "Approval required")).toBe("warn");
		expect(status(checks, "CODEOWNERS")).toBe("warn");
	});

	it("passes a branch where only a code owner approves", () => {
		const checks = assess("main", strict, {
			path: ".github/CODEOWNERS",
			owners: ["@acme/eds-devs"],
		});
		expect(checks.every((c) => c.status === "pass")).toBe(true);
	});

	it("fails code owner review without anyone named", () => {
		expect(status(assess("main", strict, null), "Code owner review")).toBe("fail");
	});

	it("warns when classic protection can't be read", () => {
		const checks = assess("main", { ...open, unreadable: true }, null);
		expect(status(checks, "Branch protection readable")).toBe("warn");
	});
});

describe("writeCodeOwners", () => {
	it("writes .github/CODEOWNERS once and reads it back", async () => {
		const root = await freshProject();
		expect(await writeCodeOwners(root, ["@acme/eds-devs"])).toEqual({
			path: ".github/CODEOWNERS",
			created: true,
		});
		expect(await readFile(path.join(root, ".github/CODEOWNERS"), "utf-8")).toBe(
			codeOwnersFile(["@acme/eds-devs"]),
		);
		expect(await readCodeOwners(root)).toEqual({
			path: ".github/CODEOWNERS",
			owners: ["@acme/eds-devs"],
		});
	});

	it("leaves a CODEOWNERS file elsewhere untouched", async () => {
		const root = await freshProject();
		await writeFile(path.join(root, "CODEOWNERS"), "* @ana\n");
		expect(await writeCodeOwners(root, ["@acme/eds-devs"])).toEqual({
			path: "CODEOWNERS",
			created: false,
		});
	});

	it("names owners that aren't a GitHub user or team", () => {
		expect(invalidOwners(["@acme/eds-devs", "@ana", "ana", "@a b"])).toEqual(["ana", "@a b"]);
	});
});
