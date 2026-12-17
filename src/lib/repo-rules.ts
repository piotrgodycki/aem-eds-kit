import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { DoctorCheckResult } from "../types/index.js";

/**
 * Who can change a site's `main`: the default branch's rules on GitHub and the
 * CODEOWNERS file. A team where everyone opens pull requests but only
 * developers merge depends on these, so `eds repo check` reads them.
 */

const API = "https://api.github.com";

/** Where GitHub looks for CODEOWNERS, in its own order. */
export const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

/** What protects the default branch, from rulesets and classic branch protection together. */
export interface BranchRules {
	pullRequest: boolean;
	approvals: number;
	codeOwnerReview: boolean;
	statusChecks: string[];
	blocksForcePush: boolean;
	blocksDeletion: boolean;
	/** Classic protection is on but only an admin can read its details. */
	unreadable: boolean;
}

interface RulesetRule {
	type: string;
	parameters?: {
		required_approving_review_count?: number;
		require_code_owner_review?: boolean;
		required_status_checks?: Array<{ context: string }>;
	};
}

interface ClassicProtection {
	required_pull_request_reviews?: {
		required_approving_review_count?: number;
		require_code_owner_reviews?: boolean;
	};
	required_status_checks?: { contexts?: string[] };
	allow_force_pushes?: { enabled: boolean };
	allow_deletions?: { enabled: boolean };
}

const NO_RULES: BranchRules = {
	pullRequest: false,
	approvals: 0,
	codeOwnerReview: false,
	statusChecks: [],
	blocksForcePush: false,
	blocksDeletion: false,
	unreadable: false,
};

/** Fold the rules of every active ruleset on the branch into one picture. */
export function fromRulesets(rules: RulesetRule[], into: BranchRules = NO_RULES): BranchRules {
	const out = { ...into, statusChecks: [...into.statusChecks] };
	for (const rule of rules) {
		const p = rule.parameters ?? {};
		if (rule.type === "pull_request") {
			out.pullRequest = true;
			out.approvals = Math.max(out.approvals, p.required_approving_review_count ?? 0);
			out.codeOwnerReview ||= !!p.require_code_owner_review;
		}
		if (rule.type === "required_status_checks")
			out.statusChecks.push(...(p.required_status_checks ?? []).map((c) => c.context));
		if (rule.type === "non_fast_forward") out.blocksForcePush = true;
		if (rule.type === "deletion") out.blocksDeletion = true;
	}
	return out;
}

/** Add classic branch protection (Settings, Branches) to what the rulesets say. */
export function fromClassic(p: ClassicProtection, into: BranchRules = NO_RULES): BranchRules {
	const reviews = p.required_pull_request_reviews;
	return {
		...into,
		pullRequest: into.pullRequest || !!reviews,
		approvals: Math.max(into.approvals, reviews?.required_approving_review_count ?? 0),
		codeOwnerReview: into.codeOwnerReview || !!reviews?.require_code_owner_reviews,
		statusChecks: [...into.statusChecks, ...(p.required_status_checks?.contexts ?? [])],
		blocksForcePush: into.blocksForcePush || !p.allow_force_pushes?.enabled,
		blocksDeletion: into.blocksDeletion || !p.allow_deletions?.enabled,
	};
}

/** The owners a CODEOWNERS file names, without comments. */
export function codeOwners(text: string): string[] {
	const owners = new Set<string>();
	for (const line of text.split("\n")) {
		const [pattern, ...names] = line.replace(/#.*/, "").trim().split(/\s+/);
		if (pattern) for (const n of names) if (n.startsWith("@") || n.includes("@")) owners.add(n);
	}
	return [...owners];
}

/** The project's CODEOWNERS file and the owners it names, or null when there is none. */
export async function readCodeOwners(
	root: string,
): Promise<{ path: string; owners: string[] } | null> {
	for (const p of CODEOWNERS_PATHS) {
		const file = path.join(root, p);
		if (existsSync(file)) return { path: p, owners: codeOwners(await readFile(file, "utf-8")) };
	}
	return null;
}

/** The checks `eds repo check` reports, from the branch's rules and the CODEOWNERS file. */
export function assess(
	branch: string,
	rules: BranchRules,
	owners: { path: string; owners: string[] } | null,
): DoctorCheckResult[] {
	const out: DoctorCheckResult[] = [];
	if (rules.unreadable)
		out.push({
			name: "Branch protection readable",
			status: "warn",
			message: `${branch} has classic branch protection, but only a repository admin can read it. Run this with an admin's token`,
		});
	out.push({
		name: "Pull request before merging",
		status: rules.pullRequest ? "pass" : "fail",
		message: rules.pullRequest
			? "Changes reach the branch through a pull request"
			: `Anyone with write access can push straight to ${branch}`,
	});
	out.push({
		name: "Approval required",
		status: rules.approvals > 0 ? "pass" : "warn",
		message:
			rules.approvals > 0
				? `${rules.approvals} approving review${rules.approvals > 1 ? "s" : ""} before merging`
				: "A pull request can be merged without anyone approving it",
	});
	const codeOwnerMessage = !rules.codeOwnerReview
		? "Any approval counts, not only a developer's. Turn on Require review from Code Owners"
		: owners?.owners.length
			? `A code owner approves: ${owners.owners.join(", ")}`
			: "Code owner review is required, but no CODEOWNERS file names an owner. Run eds scaffold codeowners";
	out.push({
		name: "Code owner review",
		status: !rules.codeOwnerReview ? "warn" : owners?.owners.length ? "pass" : "fail",
		message: codeOwnerMessage,
	});
	if (!rules.codeOwnerReview)
		out.push({
			name: "CODEOWNERS",
			status: owners?.owners.length ? "pass" : "warn",
			message: owners?.owners.length
				? `${owners.path} names ${owners.owners.join(", ")}`
				: "No CODEOWNERS file. Run eds scaffold codeowners",
		});
	out.push({
		name: "Required checks",
		status: rules.statusChecks.length ? "pass" : "warn",
		message: rules.statusChecks.length
			? rules.statusChecks.join(", ")
			: "A pull request can be merged with failing or missing CI",
	});
	const locked = rules.blocksForcePush && rules.blocksDeletion;
	out.push({
		name: "Force push and deletion blocked",
		status: locked ? "pass" : "warn",
		message: locked
			? "History can't be rewritten and the branch can't be deleted"
			: [
					!rules.blocksForcePush && "force pushes are allowed",
					!rules.blocksDeletion && "the branch can be deleted",
				]
					.filter(Boolean)
					.join(", "),
	});
	return out;
}

function headers(token: string | null): Record<string, string> {
	return {
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "aem-eds-kit",
		...(token ? { Authorization: `Bearer ${token}` } : {}),
	};
}

async function getJson<T>(url: string, token: string | null): Promise<{ status: number; body: T }> {
	const res = await fetch(url, { headers: headers(token) });
	return { status: res.status, body: (res.ok ? await res.json() : null) as T };
}

/** Read the default branch and what protects it. Throws when the repository can't be read. */
export async function fetchBranchRules(
	owner: string,
	repo: string,
	token: string | null,
): Promise<{ branch: string; rules: BranchRules }> {
	const base = `${API}/repos/${owner}/${repo}`;
	const info = await getJson<{ default_branch: string }>(base, token);
	if (info.status !== 200)
		throw new Error(
			`Can't read ${owner}/${repo} on GitHub (${info.status}). Set GITHUB_TOKEN or run eds sandbox login`,
		);
	const branch = info.body.default_branch;
	const enc = encodeURIComponent(branch);

	const rulesets = await getJson<RulesetRule[]>(`${base}/rules/branches/${enc}`, token);
	let rules = fromRulesets(rulesets.status === 200 ? rulesets.body : []);

	const summary = await getJson<{ protected: boolean }>(`${base}/branches/${enc}`, token);
	if (summary.body?.protected) {
		const classic = await getJson<ClassicProtection>(`${base}/branches/${enc}/protection`, token);
		// A 404 here means the branch is protected by rulesets only.
		if (classic.status === 200) rules = fromClassic(classic.body, rules);
		else if (classic.status !== 404 && !rules.pullRequest) rules = { ...rules, unreadable: true };
	}
	return { branch, rules };
}
