/**
 * Machine-readable event stream for `--json` on `block from-design`, the
 * `draft` commands, `ask` and `agents`: one JSON object per line on stdout, while the usual human
 * output stays on stderr. Tools (EDSX Studio) spawn the CLI and read these.
 *
 * Every event carries `v` (the schema version, bumped only on a breaking
 * change) and `type`. The stream always ends with one `result` event.
 */

import { stripVTControlCharacters } from "node:util";
import type { DoctorCheckResult } from "../types/index.js";
import type { PageText } from "./aem/page-texts.js";
import type { AskAction } from "./agents/ask.js";
import type { BlockDocs } from "./block-docs.js";
import type { CdnConfig } from "./cdn-config.js";
import type { ChangedFile } from "./change.js";
import type { LivePage } from "./live-check.js";
import type { MigrationScan } from "./migrate/scan.js";
import type { PageList } from "./page-list.js";
import type { Finding } from "./preview/content-check.js";
import type { LintResult } from "./project-lint.js";
import type { SiteAudit } from "./site-audit.js";
import type { ConfigSource } from "./sitemap.js";

const EVENTS_VERSION = 1;

export interface TokenUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/** One usage window of the agent's plan, e.g. Claude's 5-hour or weekly limit. */
export interface PlanLimit {
	/** As the agent names it: five_hour, seven_day, seven_day_opus, … */
	window: string;
	usedPercent: number;
	/** ISO time the window resets. */
	resetsAt?: string;
	/** allowed, allowed_warning (past a warning threshold) or rejected (limit reached). */
	status?: string;
}

type EdsEvent =
	| { type: "start"; command: string; cli: string }
	| { type: "log"; level: "debug" | "info" | "success" | "warn" | "error"; message: string }
	| { type: "agent"; tool: string; label: string; durationMs?: number; failed?: boolean }
	| {
			type: "agent-result";
			durationMs?: number;
			/** What the run would cost on the API (Claude Code reports it on any plan). */
			costUsd?: number;
			agent?: string;
			models?: string[];
			tokens?: TokenUsage;
			/** The plan's usage windows, as the agent last reported them. */
			limits?: PlanLimit[];
	  }
	| { type: "prompt"; file: string; block: string }
	| {
			type: "draft";
			name: string;
			version: number;
			ok: boolean;
			dir: string;
			files: string[];
			feedback?: string;
	  }
	| { type: "drafts"; drafts: unknown[] }
	| { type: "inventory"; inventory: unknown }
	| { type: "migration-scan"; scan: MigrationScan }
	| { type: "agents"; agents: unknown[] }
	| {
			type: "preview";
			name: string;
			url: string;
			version?: number;
			/** The gallery's blocks (eds block preview without a name), to frame each on its own. */
			blocks?: Array<{
				name: string;
				variants: string[];
				/** Shown with sample text for its fields, as it has no `_<name>.preview.html`. */
				sample: boolean;
				/** Its frame on `url`; `/<variant>` after it shows that variant. */
				frame: string;
				/** Its own page on `url`, with the width and variant menus. */
				page: string;
				/** Can't be shown on its own: it needs the store's data. */
				needs?: "store";
			}>;
	  }
	| {
			type: "accepted";
			name: string;
			version: number;
			commit?: string;
			branch?: string;
			/** Accepted on its branch: its aem.page preview, and a pull request's title and body. */
			preview?: string;
			title?: string;
			body?: string;
	  }
	| { type: "reopened"; name: string; version: number }
	/** The latest change taken back (eds draft undo): `version` is the draft now. */
	| { type: "undone"; name: string; version: number }
	| {
			/** The default branch's newer commits merged into draft/<name> (eds draft update). */
			type: "updated";
			name: string;
			branch: string;
			commit: string;
			/** How many commits came in; 0 when it was up to date. */
			merged: number;
			preview?: string;
			pushed: boolean;
	  }
	| {
			/** A pull request's title and description for a draft version (eds draft describe). */
			type: "description";
			name: string;
			version: number;
			title: string;
			body: string;
	  }
	| {
			/** A draft version's sample content as a table to paste into a document (eds draft content). */
			type: "content";
			name: string;
			version: number;
			/** False when the version has no sample content: the table is the name over an empty row. */
			sample: boolean;
			/** The agent wrote the sample content just now (it had none); it stays with the draft. */
			wrote: boolean;
			/** The styles the block's CSS has (e.g. "dark" for `.hero.dark`), to pick with --variant. */
			variants: string[];
			html: string;
			text: string;
	  }
	| {
			/** Screenshots of a draft version, one per breakpoint (eds draft shot). */
			type: "shots";
			name: string;
			version: number;
			/** Paths in the block's folder, e.g. __snapshots__/hero-1440.png. */
			files: string[];
			widths: number[];
	  }
	| {
			/** What the checks say about a draft version (eds draft check). */
			type: "draft-check";
			name: string;
			version: number;
			/** The content, link and accessibility problems in the rendered block; empty when clean. */
			findings: Finding[];
			/** The project's own linters; empty when it has none set up. */
			lint: LintResult[];
	  }
	| {
			/** A picture of a template's page (eds template shot). */
			type: "template-shot";
			name: string;
			/** The PNG, next to the spec. */
			file: string;
	  }
	| {
			/** A page_meta function the agent wrote (eds track page-function). */
			type: "page-function";
			name: string;
			/** Path in the project, scripts/page-meta-custom.js. */
			file: string;
			code: string;
	  }
	| {
			/** The project's own events and the blocks that push each one (eds track events). */
			type: "events";
			defs: Record<
				string,
				{ fields: Array<{ name: string; from: string; key?: string; value?: string }> }
			>;
			uses: Record<string, string[]>;
	  }
	| {
			/** The site's pages against pageMeta's rules (eds track page-check). */
			type: "page-meta-check";
			base: string;
			checked: number;
			/** Only the pages with problems. */
			pages: Array<{ path: string; problems: string[] }>;
	  }
	| {
			/** How far a draft version is from its design (eds draft fidelity). */
			type: "fidelity";
			name: string;
			version: number;
			/** Percent of pixels that differ, one decimal. */
			percent: number;
			target: number;
			width: number;
			scale: number;
			design: { file: string; width: number; height: number };
			render: { width: number; height: number };
			/** Design, render and diff images, project-relative. */
			files: string[];
	  }
	| {
			/** The CDN settings written from Adobe's guides (eds cdn setup). */
			type: "cdn-setup";
			cdn: string;
			host: string;
			origin: string;
			files: string[];
	  }
	| {
			/** The CDN settings a repository holds (eds cdn show). */
			type: "cdn-config";
			config: CdnConfig;
	  }
	| {
			/** The live domain against the BYO CDN and go-live guides (eds cdn check). */
			type: "cdn-check";
			host: string;
			checks: Array<{
				id: string;
				status: "pass" | "fail" | "warn";
				what: string;
				detail: string;
				fix?: string;
			}>;
	  }
	| {
			/** Pages cleared from the cache, and what the domain serves for each now (eds cache clear). */
			type: "cache-clear";
			/** all: the whole site, whose one page here is its home page. */
			how: "soft" | "hard" | "all";
			/** The domain that was looked at after, when one was given. */
			domain?: string;
			pages: Array<{
				path: string;
				ok: boolean;
				/** The HTTP status: 401 and 403 when the token, the role or the purge key doesn't allow it. */
				status: number;
				message?: string;
				/** Whether the domain has the page as the live origin has it. Missing when it wasn't looked at. */
				served?: "same" | "different" | "unknown";
			}>;
	  }
	| {
			/** Live pages opened as a phone would (eds audit live). */
			type: "live-check";
			origin: string;
			pages: LivePage[];
	  }
	/** How far a crawl is: addresses asked for, and found so far (eds audit site). */
	| { type: "site-audit-progress"; done: number; found: number }
	/** Every address, the pages' SEO tags and the sitemap (eds audit site). */
	| ({ type: "site-audit" } & SiteAudit)
	| {
			/** The sitemap's settings that change (eds sitemap setup). Both lists empty when they are right already. */
			type: "sitemap-setup";
			/** What they were made from: the site's own settings, the repository's files, or none. */
			from: ConfigSource;
			files: string[];
			/** Sitemaps written by hand, which would hide the ones Edge Delivery makes. */
			removed: string[];
			/** Pages asked for that the settings already there keep out. */
			leftOut: string[];
	  }
	| {
			/** The repository's settings sent to the site's configuration (eds sitemap apply). */
			type: "sitemap-applied";
			org: string;
			site: string;
	  }
	| {
			/** The Universal Editor's address for a page (eds ue open). */
			type: "ue-link";
			path: string;
			/** The page's path in AEM, e.g. /content/site/products. */
			contentPath: string;
			url: string;
	  }
	| {
			/** A page's document from DA (eds content get). */
			type: "content";
			path: string;
			html: string;
	  }
	| {
			/** A page's texts from AEM (eds content get). */
			type: "content-texts";
			path: string;
			texts: PageText[];
	  }
	/** The site's pages, from DA or AEM (eds content list). */
	| ({ type: "site-pages" } & PageList)
	| {
			/** A change to a page the agent made, kept for a person to accept (eds content propose). */
			type: "content-proposal";
			path: string;
			/** The changed document (DA) or texts (AEM), in the project. */
			file: string;
			/** What the agent says it changed. */
			note: string;
			sections: Array<{ section: number; before: string; after: string }>;
	  }
	| {
			/** An accepted change written to DA or AEM, and the page's preview when it ran (eds content put). */
			type: "content-saved";
			path: string;
			preview: string | null;
	  }
	| {
			/** A new page in DA made from a template (eds template page). */
			type: "page-created";
			path: string;
			/** The page's address in the DA editor. */
			editor: string;
			/** Its aem.page preview, or null when the preview didn't run. */
			preview: string | null;
	  }
	| {
			/** An issue the agent wrote from a person's notes, for them to edit and accept (eds issue write). */
			type: "issue-draft";
			kind: "epic" | "feature" | "bug" | "task";
			title: string;
			/** Markdown. */
			body: string;
	  }
	| {
			/** What to test once a bug in a block is fixed, for a person to pick from (eds issue tests). */
			type: "test-cases";
			block: string;
			cases: Array<{ kind: "scenario" | "edge"; text: string }>;
	  }
	| {
			/** What a branch changes, for its pull request's "What to test" (eds pr scope). */
			type: "pr-scope";
			base: string;
			head: string;
			blocks: Array<{ name: string; pages: number | null; examples: string[] }>;
			shared: string[];
			authoring: string[];
			other: string[];
			/** The branch's aem.page preview, or null. */
			preview: string | null;
			/** The "What to test" section, ready for a pull request's description. */
			markdown: string;
	  }
	| {
			/** One page previewed or published through the AEM Admin API (eds preview, eds publish) or from AEM (eds content publish). */
			type: "admin";
			action: "preview" | "live";
			path: string;
			ok: boolean;
			/** The Admin API's HTTP status: 401 without a token, 403 when the person's role doesn't allow it. */
			status: number;
			url: string | null;
			message?: string;
	  }
	| {
			/** Who can merge into the default branch (eds repo check). */
			type: "repo-check";
			/** owner/repo on GitHub. */
			repo: string;
			branch: string;
			checks: DoctorCheckResult[];
	  }
	| {
			/** Each block's documentation, read from its code (eds block docs). */
			type: "block-docs";
			blocks: BlockDocs[];
	  }
	| {
			/** Pages, views and clicks per block (eds block usage). */
			type: "block-usage";
			/** Where the pages were read from, or null when they couldn't be. */
			site: string | null;
			pagesRead: number;
			/** Days of RUM data, or null when RUM wasn't read. */
			days: number | null;
			blocks: Array<{
				name: string;
				pages: number | null;
				/** The path of one of those pages on `site`, or null. */
				page: string | null;
				views: number | null;
				clickRate: number | null;
				lastChange: string | null;
			}>;
	  }
	| {
			/** The domains the project is known by, which may have RUM data (eds rum --sites). */
			type: "rum-sites";
			sites: Array<{ host: string; from: string }>;
	  }
	| {
			/** Core Web Vitals from the site's RUM data (eds rum). */
			type: "rum";
			domain: string;
			days: number;
			device: string;
			pageViews: number;
			lcp: { p75: number | null; good: number; ni: number; poor: number };
			inp: { p75: number | null; good: number; ni: number; poor: number };
			cls: { p75: number | null; good: number; ni: number; poor: number };
			pages: Array<{
				path: string;
				views: number;
				lcp: number | null;
				inp: number | null;
				cls: number | null;
			}>;
	  }
	| {
			/** One element shown as Select shows it (eds draft shot --element, eds block shot). */
			type: "element-shot";
			name: string;
			/** The draft version, when it is of a draft. */
			version?: number;
			element: string;
			/** Absolute path of the PNG, under tmp/eds-cli/qa/. */
			file: string;
	  }
	| {
			/** A draft version committed on draft/<name> (and pushed when origin is on GitHub). */
			type: "pushed";
			name: string;
			version: number;
			branch: string;
			commit: string;
			preview?: string;
			pushed: boolean;
	  }
	| { type: "discarded"; name: string }
	| {
			/** A change to project files made on a copy, for a person to accept (eds change). */
			type: "change";
			id: string;
			status: "open" | "accepted";
			title: string;
			/** What the agent says it did, in the person's language. */
			note: string;
			files: ChangedFile[];
			/** Unified diff; `cut` when it was too long to send whole. */
			diff: string;
			cut?: true;
			/** Files the agent wrote that eds left out. */
			skipped: string[];
			/** What is left to do by hand. */
			warnings: string[];
			branch?: string;
	  }
	| {
			/** An accepted change on its branch, with a pull request's title and body (eds change accept). */
			type: "change-accepted";
			id: string;
			branch: string;
			commit: string;
			preview?: string;
			pushed: boolean;
			title: string;
			body: string;
	  }
	| {
			type: "answer";
			/** The agent's reply to `eds ask`, without its action block. */
			text: string;
			/** An action the agent proposes; the caller confirms it with the user before running it. */
			action?: AskAction;
			/** The latest message accepts the pending action (`--input`'s `pending`): the caller runs that one. */
			accepts?: true;
	  }
	| { type: "result"; ok: boolean; exitCode: number };

let enabled = false;

export const events = {
	enable(): void {
		enabled = true;
	},
	get enabled(): boolean {
		return enabled;
	},
	emit(event: EdsEvent): void {
		if (!enabled) return;
		process.stdout.write(`${JSON.stringify({ v: EVENTS_VERSION, ...event })}\n`);
	},
};

/** Turn logger arguments into one plain-text line for a `log` event. */
export function plain(args: unknown[]): string {
	return stripVTControlCharacters(
		args
			.map((a) => (typeof a === "string" ? a : a instanceof Error ? a.message : String(a)))
			.join(" "),
	);
}
