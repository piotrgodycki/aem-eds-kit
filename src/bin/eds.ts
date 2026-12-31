import chalk from "chalk";
import { Command } from "commander";
// Single source of truth for the version - inlined from package.json at build
// time, so `eds --version` can never drift from the published version.
import pkg from "../../package.json" with { type: "json" };
import { allowOutside } from "../lib/agents/confine.js";
import { events } from "../lib/events.js";
import { logger } from "../lib/logger.js";
import * as ui from "../lib/ui.js";

const program = new Command();

program
	.name("eds")
	.description(
		"CLI for AEM Edge Delivery Services: blocks from Figma, Framer or Stitch designs, AEM migration, Universal Editor models and QA",
	)
	.version(pkg.version)
	.option("--verbose", "Enable verbose output")
	.option("--quiet", "Suppress non-error output")
	.option(
		"--json",
		"Machine-readable output (block from-design and draft: JSON-lines events on stdout)",
	)
	.option("--no-color", "Disable color output")
	.option(
		"--allow-outside",
		"Run an agent that can't be kept inside the project (Cursor, Codex on Windows, an old Claude Code)",
	)
	.showHelpAfterError("(add --help for usage)")
	.hook("preAction", (thisCommand) => {
		const opts = thisCommand.opts();
		if (opts.verbose) logger.setLevel("debug");
		if (opts.quiet) logger.setQuiet(true);
		allowOutside(!!opts.allowOutside);
		// `--no-color` yields `opts.color === false`; silence chalk entirely.
		if (opts.color === false) chalk.level = 0;
	});

/**
 * Run a command that speaks the `--json` event stream (block from-design, the
 * draft commands): JSON lines on stdout, ending with one `result` event.
 */
async function withEvents(command: string, run: () => Promise<void>): Promise<void> {
	if (program.opts().json) {
		events.enable();
		events.emit({ type: "start", command, cli: pkg.version });
	}
	try {
		await run();
	} catch (err) {
		logger.error(err instanceof Error ? err.message : String(err));
		process.exitCode = 1;
	} finally {
		const exitCode = Number(process.exitCode ?? 0);
		events.emit({ type: "result", ok: exitCode === 0, exitCode });
	}
}

// ANSI-art logo above every help screen (root and subcommands).
program.addHelpText("beforeAll", () => ui.logo());

// eds new [dir]
program
	.command("new [dir]")
	.description("Clone the latest EDS boilerplate into a local folder (no GitHub auth)")
	.option(
		"--boilerplate <repo>",
		"da | ue | commerce, owner/repo on GitHub, or any git URL (default adobe/aem-boilerplate)",
	)
	.option("--ue", "Use the crosswalk / Universal Editor boilerplate")
	.option("--ref <ref>", "Branch or tag to clone")
	.option("--keep-history", "Keep the boilerplate's git history (remote renamed to upstream)")
	.option("--remote <url>", "Set origin to your own repo")
	.option("--install", "Run npm install after cloning")
	.option("--yes", "Skip the guided prompts")
	.action(async (dir: string | undefined, options) => {
		const { newProject } = await import("../commands/new.js");
		await newProject(dir, options);
	});

// eds sandbox new|list|rm
const sandbox = program.command("sandbox").description("Disposable EDS sandbox repos on GitHub");
sandbox
	.command("new <name>")
	.description("Create a disposable EDS repo from a boilerplate (GitHub auth, no gh required)")
	.option("--org <org>", "Create under a GitHub org (else your account)")
	.option("--boilerplate <repo>", "Template repo (default adobe/aem-boilerplate)")
	.option("--ue", "Use the crosswalk / Universal Editor boilerplate")
	.option("--private", "Create a private repo")
	.option("--yes", "Skip the guided prompts (use flags/defaults)")
	.action(async (name: string, options) => {
		const { sandboxNew } = await import("../commands/sandbox.js");
		await sandboxNew(name, options);
	});
sandbox
	.command("login")
	.description("Authorize GitHub (OAuth device flow or a token) - no gh needed")
	.action(async () => {
		const { sandboxLogin } = await import("../commands/sandbox.js");
		await sandboxLogin();
	});
sandbox
	.command("logout")
	.description("Remove the stored GitHub token")
	.action(async () => {
		const { sandboxLogout } = await import("../commands/sandbox.js");
		await sandboxLogout();
	});
sandbox
	.command("list")
	.description("List your EDS sandboxes (repos tagged eds-sandbox)")
	.action(async () => {
		const { sandboxList } = await import("../commands/sandbox.js");
		await sandboxList();
	});

// eds template new <name>
const template = program
	.command("template")
	.description("Generate page templates / initial content");
template
	.command("new <name>")
	.description("Generate EDS page initial content (sections + blocks + metadata), DA push optional")
	.option("--path <path>", "Content path (default: /templates/<name>)")
	.option("--title <title>", "Page title")
	.option("--description <text>", "Page description")
	.option("--blocks <list>", "Comma-separated block ids to seed", (v) =>
		v.split(",").map((b) => b.trim()),
	)
	.option("--area <area>", "Site area / template label (stored in metadata)")
	.option("--authoring <model>", "Force authoring model: da | gdrive | sharepoint | ue")
	.option("--push", "Push the page to DA (da.live)")
	.option("--org <org>", "DA org (else from .edsrc.json)")
	.option("--site <site>", "DA site (else from .edsrc.json)")
	.option("--yes", "Skip prompts")
	.action(async (name: string, options) => {
		const { templateNew } = await import("../commands/template.js");
		await templateNew(name, options);
	});
template
	.command("preview <spec>")
	.description(
		"A template spec (JSON: sections, blocks, variants, starting content) as a whole page, with the project's blocks and the site's header and footer",
	)
	.option("--port <port>", "Port for the preview server (default: 8790)")
	.option(
		"--site <url>",
		"The site for /nav, /footer and their images (default: the main branch's aem.page preview)",
	)
	.action(async (spec: string, options) => {
		await withEvents("template preview", async () => {
			const { templatePreview } = await import("../commands/template-preview.js");
			await templatePreview(spec, options);
		});
	});
template
	.command("page <spec>")
	.description(
		"A new page in DA that starts as a template (its blocks, variants and starting content), and its preview. It never writes over a page and doesn't publish",
	)
	.requiredOption("--path <path>", "The new page's address, e.g. /campaigns/summer-sale")
	.requiredOption("--title <title>", "The page's title")
	.option("--description <text>", "The page's description, for search results")
	.option("--org <org>", "DA org (else from .edsrc.json or fstab.yaml)")
	.option("--site <site>", "DA site (else from .edsrc.json or fstab.yaml)")
	.action(async (spec: string, options) => {
		await withEvents("template page", async () => {
			const { templatePageNew } = await import("../commands/template-page.js");
			await templatePageNew(spec, options);
		});
	});
template
	.command("shot <spec>")
	.description("A small picture of the top of a template's page, saved as a PNG next to the spec")
	.option("--port <port>", "Port for the page while the picture is taken (default: 8790)")
	.option(
		"--site <url>",
		"The site for /nav, /footer and their images (default: the main branch's aem.page preview)",
	)
	.action(async (spec: string, options) => {
		await withEvents("template shot", async () => {
			const { templateShot } = await import("../commands/template-preview.js");
			await templateShot(spec, options);
		});
	});

// eds init
program
	.command("init")
	.description("Set up a freshly cloned EDS boilerplate for your authoring model (interactive)")
	.option("--name <name>", "Project name (kebab-case)")
	.option("--authoring <model>", "Authoring model: ue | da | gdrive | sharepoint")
	.option("--mountpoint <url>", "Content source URL (document models)")
	.option("--org <org>", "DA org (authoring=da)")
	.option("--site <site>", "DA site (authoring=da)")
	.option("--no-ci", "Skip the GitHub Actions CI workflow")
	.option("--no-env", "Skip the local-dev .env (aem up config)")
	.option("--no-xwalk", "Skip xwalk.json (UE multi-field)")
	.option("--yes", "Skip prompts; apply with flags/defaults")
	.action(async (options) => {
		const { initProject } = await import("../commands/init.js");
		await initProject(options);
	});

// eds migrate scan | component
const migrate = program.command("migrate").description("Migrate from classic AEM to EDS");
migrate
	.command("scan [dir]")
	.description(
		"Read an AEM project (6.5 or Cloud Service) and say what each component and the rest of it becomes on EDS",
	)
	.action(async (dir: string | undefined) => {
		await withEvents("migrate scan", async () => {
			const { migrateScan } = await import("../commands/migrate-scan.js");
			await migrateScan(dir);
		});
	});
migrate
	.command("component [dir]")
	.description("Migrate a classic AEM component's dialog into an EDS block + UE model")
	.option("--name <name>", "Block name (otherwise inferred from the component)")
	.option("--clientlib <dir>", "Path to the component's clientlib (otherwise auto-detected)")
	.option(
		"--super-root <dirs>",
		"jcr_root folder(s), comma-separated, holding a proxy component's super type (e.g. a Core Components checkout)",
	)
	.option("--yes", "Skip confirmation prompts")
	.action(async (dir: string | undefined, options) => {
		const { migrateComponent } = await import("../commands/migrate.js");
		await migrateComponent(dir, options);
	});

// eds model add <block> [partials...]
const model = program.command("model").description("Compose Universal Editor models");
model
	.command("add <block> [partials...]")
	.description("Add reusable field groups (partials) to a block's UE model")
	.option("--yes", "Skip prompts")
	.action(async (blockName: string, partials: string[], options) => {
		const { modelAdd } = await import("../commands/model.js");
		await modelAdd(blockName, partials, options);
	});

// eds schema block <name>
const schema = program.command("schema").description("Structured data (JSON-LD) for blocks");
schema
	.command("block <name>")
	.description("Inject a JSON-LD (schema.org) builder into a block's decorate()")
	.option("--type <type>", "schema.org type (Article, FAQPage, Product, ...)")
	.option("--yes", "Skip prompts")
	.action(async (name: string, options) => {
		const { schemaBlock } = await import("../commands/schema.js");
		await schemaBlock(name, options);
	});

// eds track block <name>
const track = program.command("track").description("Instrument blocks for analytics");
track
	.command("block <name>")
	.description(
		"Add analytics to a block's decorate(): clicks, form submits and views as data layer events (run again to change)",
	)
	.option("--no-click", "Skip click tracking")
	.option("--click-event <name>", "Event name for clicks (default block_click)")
	.option("--no-submit", "Skip form-submit tracking")
	.option("--submit-event <name>", "Event name for form submits (default form_submit)")
	.option("--view [name]", "Also track the block coming into view (default name block_view)")
	.option(
		"--on <selector=event>",
		'Clicks on an element in the block as their own event, e.g. ".cta=promo_click"; repeatable',
		(v: string, prev: string[] = []) => [...prev, v],
	)
	.option(
		"--layer <name>",
		"A data layer to push to; repeat for several (default: trackEvent from scripts/analytics.js)",
		(v: string, prev: string[] = []) => [...prev, v],
	)
	.option("--dispatch", "Also dispatch each event on the block as a bubbling CustomEvent")
	.option(
		"--draft",
		"Make it the draft's next version (review, branch, pull request) instead of editing blocks/",
	)
	.option("--push", "With --draft: commit the version on the draft's branch and push it")
	.option("--branch <name>", "With --draft: the branch a draft that starts here goes on")
	.action(async (name: string, options) => {
		await withEvents("track block", async () => {
			const { trackBlock } = await import("../commands/track.js");
			await trackBlock(name, options);
		});
	});

track
	.command("event <name>")
	.description(
		"Save one of the project's own events in .edsrc.json (its fields) and write every block that pushes it again",
	)
	.option(
		"--fields <json>",
		'The fields, e.g. [{"name":"promo.id","from":"attr","key":"data-promo-id"}] (from: attr, text, builtin, page, fixed)',
	)
	.option("--remove", "Take the event out; blocks that push it go back to the default fields")
	.option(
		"--branch <name>",
		"Commit .edsrc.json and the blocks on this branch and push it; the working tree stays as it was",
	)
	.action(async (name: string, options) => {
		await withEvents("track event", async () => {
			const { trackEvent } = await import("../commands/track-events.js");
			await trackEvent(name, options);
		});
	});
track
	.command("events")
	.description("List the project's own events and the blocks that push each one")
	.action(async () => {
		await withEvents("track events", async () => {
			const { trackEvents } = await import("../commands/track-events.js");
			await trackEvents();
		});
	});

track
	.command("page")
	.description(
		"Identify the header, footer, sections and blocks and report them (page_meta, component_view, component_click) to one or more data layers",
	)
	.option(
		"--layer <name>",
		"A data layer to push to; repeat for several (dataLayer, adobeDataLayer, a custom name)",
		(v: string, prev: string[] = []) => [...prev, v],
	)
	.option(
		"--set-page-meta <json>",
		"Save pageMeta in .edsrc.json first (the properties page_meta carries)",
	)
	.option(
		"--branch <name>",
		"Commit .edsrc.json and the scripts on this branch (from the default branch) and push it; the working tree stays as it was",
	)
	.option("--write-functions", "Let the agent write each page_meta function that is still a stub")
	.option("--agent <agent>", "Agent for --write-functions (claude, cursor, codex, ollama, omlx)")
	.option("--model <model>", "Model for --write-functions")
	.action(async (options) => {
		await withEvents("track page", async () => {
			const { trackPage } = await import("../commands/track.js");
			await trackPage(options);
		});
	});

track
	.command("page-function <name> <describe...>")
	.description(
		"Let the agent write one page_meta function into scripts/page-meta-custom.js, from what it returns in words",
	)
	.option("--agent <agent>", "Agent to use (claude, cursor, codex, ollama, omlx)")
	.option("--model <model>", "Model for the agent")
	.action(async (name: string, describe: string[], options) => {
		await withEvents("track page-function", async () => {
			const { trackPageFunction } = await import("../commands/track.js");
			await trackPageFunction(name, describe.join(" "), options);
		});
	});
track
	.command("page-check")
	.description(
		"Check the site's published pages (main on aem.page: the home page and the query index) against pageMeta's rules in .edsrc.json",
	)
	.option("--base <url>", "The site to read (default: main on aem.page, from the GitHub remote)")
	.action(async (options) => {
		await withEvents("track page-check", async () => {
			const { trackPageCheck } = await import("../commands/track.js");
			await trackPageCheck(options);
		});
	});

// eds ue check | open
const ue = program
	.command("ue")
	.description("Universal Editor - readiness check + editor deep link");
ue.command("check")
	.description("Check whether blocks are Universal-Editor-ready (offline)")
	.action(async () => {
		const { ueCheck } = await import("../commands/ue.js");
		await ueCheck();
	});
ue.command("open [path]")
	.description("Open a page in the hosted Universal Editor (its AEM path from paths.json)")
	.option("--author <host>", "Your AEM author (default: the AEM mountpoint in fstab.yaml)")
	.option("--org <slug>", "IMS org slug (skips the org picker)")
	.option("--no-open", "Print the link without opening the browser")
	.action(async (pagePath: string | undefined, options) => {
		await withEvents("ue open", async () => {
			const { ueOpen } = await import("../commands/ue.js");
			await ueOpen(pagePath, options);
		});
	});

// eds block create <name>
const block = program.command("block").description("Manage EDS blocks");

block
	.command("create <name>")
	.description("Scaffold a new EDS block (with Universal Editor model by default)")
	.option("--no-ue-model", "Skip the Universal Editor model (generated by default)")
	.action(async (name: string, options) => {
		const { createBlock } = await import("../commands/block/create.js");
		await createBlock(name, options);
	});

// eds block from-design <url>
block
	.command("from-design [design]")
	.description(
		"Generate an EDS block from a design: a Figma URL, a Framer/Stitch or any web page (scraped with headless Chromium), or a local SVG/PNG export (quota-free, no MCP). Interactive wizard when run with no argument.",
	)
	.option("--name <name>", "Override the inferred block name")
	.option(
		"--provider <type>",
		"Design source: figma | framer | stitch | web (else detected from the URL)",
	)
	.option(
		"--agent <type>",
		"Force agent type: claude | cursor | codex | ollama | omlx | local (any OpenAI-compatible server) | none",
	)
	.option(
		"--model <name>",
		"Model to run (Claude alias/id, or a local model, e.g. qwen2.5-coder:14b)",
	)
	.option("--dry-run", "Generate prompt only, do not invoke agent")
	.option("--source <type>", "Content source: document|ue|cf|mixed (default: document)")
	.option("--widths <list>", "Design frame widths for preview breakpoints (e.g. 390,768,1920)")
	.option("--no-ue-model", "Skip the Universal Editor model (generated by default)")
	.option(
		"--screenshot",
		"Check against a screenshot: no API call for a scraped page, else one more Figma REST call (token) or MCP call",
	)
	.option("--mcp", "Force the Figma MCP adapter even when a REST token is set")
	.option("--refresh", "Ignore the cached design snapshot and re-fetch")
	.option(
		"--auth",
		"Scrape with a logged-in session (Framer/Stitch): login captured once, then reused",
	)
	.option("--auth-refresh", "Force a fresh scrape login even if a session is saved")
	.option(
		"--sample",
		"Use the bundled sample design (the example file's hero): no URL, no token, no MCP",
	)
	.option("--serve", "Auto-start the live preview after generating (non-interactive runs only)")
	.option(
		"--draft",
		"Generate a draft (tmp/eds-cli/drafts/<name>/vN) for review; blocks/ changes only on eds draft accept",
	)
	.option(
		"--push",
		"With --draft: commit the version on the draft's branch and push it (aem.page preview)",
	)
	.option(
		"--branch <name>",
		"With --draft: the branch the draft's versions go on, e.g. feature/EDS-1 (default: draft/<name>)",
	)
	.option("--yes", "Skip confirmation prompts")
	.action(async (designUrl: string | undefined, options) => {
		await withEvents("block from-design", async () => {
			const { blockFromDesign } = await import("../commands/block/from-design.js");
			await blockFromDesign(designUrl, options);
		});
	});

// eds ask "<message>"
program
	.command("ask [message]")
	.description(
		"Ask an agent about the project: one read-only turn, kept inside the project; it may propose an action",
	)
	.option("--agent <type>", "Agent: claude, codex, ollama, omlx or local (default: detected)")
	.option("--model <name>", "Model for that agent")
	.option(
		"--input <file>",
		'JSON with { message, history?, attachments?, linked? }, or "-" for stdin (for tools like EDSX Studio)',
	)
	.action(async (message: string | undefined, options) => {
		await withEvents("ask", async () => {
			const { ask } = await import("../commands/ask.js");
			await ask(message, options);
		});
	});

// eds change propose|refine|show|accept|discard
const change = program
	.command("change")
	.description(
		"Change any project file from a request in words: made on a copy, accepted as a diff",
	);
const changeRoundOptions = (command: Command) =>
	command
		.option("--agent <type>", "Agent: claude or codex (default: detected)")
		.option("--model <name>", "Model for that agent")
		.option(
			"--input <file>",
			"JSON with { request, history?, files? } (for tools like EDSX Studio)",
		);
changeRoundOptions(change.command("propose [request]"))
	.description("The agent makes the change on a copy of the project; your files are untouched")
	.action(async (request: string | undefined, options) => {
		await withEvents("change propose", async () => {
			const { changePropose } = await import("../commands/change.js");
			await changePropose(request, options);
		});
	});
changeRoundOptions(change.command("refine <id> [request]"))
	.description("One more agent round on the same change")
	.action(async (id: string, request: string | undefined, options) => {
		await withEvents("change refine", async () => {
			const { changeRefine } = await import("../commands/change.js");
			await changeRefine(id, request, options);
		});
	});
change
	.command("show <id>")
	.description("The change's diff")
	.action(async (id: string) => {
		await withEvents("change show", async () => {
			const { changeShow } = await import("../commands/change.js");
			await changeShow(id);
		});
	});
change
	.command("accept <id>")
	.description("Commit the change on a new branch off the default one, and push it")
	.option("--branch <name>", "Its branch, e.g. feature/EDS-1 (default: change/<id>)")
	.action(async (id: string, options) => {
		await withEvents("change accept", async () => {
			const { changeAccept } = await import("../commands/change.js");
			await changeAccept(id, options);
		});
	});
change
	.command("discard <id>")
	.description("Drop the change")
	.action(async (id: string) => {
		await withEvents("change discard", async () => {
			const { changeDiscard } = await import("../commands/change.js");
			await changeDiscard(id);
		});
	});

// eds draft list|preview|refine|push|shot|describe|accept|reopen|update|discard
const draft = program
	.command("draft")
	.description(
		"Review drafts from `block from-design --draft`: preview, refine, accept or discard",
	);
draft
	.command("list")
	.description("List drafts and their versions")
	.action(async () => {
		await withEvents("draft list", async () => {
			const { draftList } = await import("../commands/draft.js");
			await draftList();
		});
	});
draft
	.command("preview <name> [version]")
	.description("Preview a draft version in the browser (default: the latest), e.g. hero 2")
	.option("--port <port>", "Port to serve on (default 8777)")
	.option("--widths <list>", "Breakpoint widths")
	.option("--no-open", "Don't open the browser")
	.action(async (name: string, version: string | undefined, options) => {
		await withEvents("draft preview", async () => {
			const { draftPreview } = await import("../commands/draft.js");
			await draftPreview(name, { ...options, version });
		});
	});
draft
	.command("refine <name> <feedback>")
	.description(
		"One more agent round on the draft; the result is the next version. A block in blocks/ with no draft starts one as v1",
	)
	.option("--from <n>", "Start from this version (default: the latest)")
	.option("--agent <type>", "Agent (default: the one that made the draft)")
	.option("--model <name>", "Model (default: the one that made the draft)")
	.option("--push", "Commit the new version on the draft's branch and push it (aem.page preview)")
	.option(
		"--branch <name>",
		"For a draft that starts here: its branch, e.g. bug/EDS-2 (default: draft/<name>)",
	)
	.action(async (name: string, feedback: string, options) => {
		await withEvents("draft refine", async () => {
			const { draftRefine } = await import("../commands/draft.js");
			const { from, ...rest } = options;
			await draftRefine(name, feedback, { ...rest, version: from });
		});
	});
draft
	.command("accept <name> [version]")
	.description(
		"Copy a draft version (default: the latest) into blocks/<name>/, optionally commit it",
	)
	.option("--commit", "Commit blocks/<name>/ with the review rounds in the message")
	.option("--branch <name>", "Commit on this branch (created if missing; implies --commit)")
	.option(
		"--on-branch",
		"Accept on draft/<name> instead: its tip becomes the version, pushed; blocks/ is untouched",
	)
	.action(async (name: string, version: string | undefined, options) => {
		await withEvents("draft accept", async () => {
			const { draftAccept } = await import("../commands/draft.js");
			await draftAccept(name, { ...options, version });
		});
	});
draft
	.command("push <name> [version]")
	.description(
		"Commit a draft version (default: the latest) on draft/<name> and push it, for its aem.page preview",
	)
	.action(async (name: string, version: string | undefined) => {
		await withEvents("draft push", async () => {
			const { draftPushCommand } = await import("../commands/draft.js");
			await draftPushCommand(name, { version });
		});
	});
draft
	.command("describe <name> [version]")
	.description(
		"The agent writes the pull request's title and description in English, from the version's files and the review rounds",
	)
	.option("--agent <type>", "Agent (default: the one that made the draft)")
	.option("--model <name>", "Model (default: the one that made the draft)")
	.action(async (name: string, version: string | undefined, options) => {
		await withEvents("draft describe", async () => {
			const { draftDescribe } = await import("../commands/draft.js");
			await draftDescribe(name, { ...options, version });
		});
	});
draft
	.command("content <name> [version]")
	.description(
		"A version's sample content as the table an author pastes into a document (e.g. in da.live), as HTML and plain text; when it has none, the agent writes it from the block's code",
	)
	.option(
		"--agent <type>",
		"Agent that writes missing sample content (default: the one that made the draft)",
	)
	.option("--model <name>", "Its model (default: the one that made the draft)")
	.option(
		"--variant <styles>",
		"The block's style(s) for the table's name, e.g. dark or \"dark,wide\" (empty: none); the event lists what its CSS has",
	)
	.action(async (name: string, version: string | undefined, options) => {
		await withEvents("draft content", async () => {
			const { draftContent } = await import("../commands/draft.js");
			await draftContent(name, { ...options, version });
		});
	});
draft
	.command("shot <name> [version]")
	.description(
		"Screenshot a draft version (default: the accepted, else the latest) at each breakpoint with headless Chromium, into its __snapshots__/",
	)
	.option(
		"--push",
		"Also commit the screenshots on draft/<name> and push them (for its pull request)",
	)
	.option("--port <port>", "Port for the preview it screenshots (default 8789)")
	.option(
		"--element <selector>",
		"One element instead, its margin, padding and values drawn on as in review's Select, into tmp/eds-cli/qa/",
	)
	.option("--width <px>", "With --element: the device width (default 1920)")
	.action(async (name: string, version: string | undefined, options) => {
		await withEvents("draft shot", async () => {
			const { draftShot } = await import("../commands/draft.js");
			await draftShot(name, { ...options, version });
		});
	});
draft
	.command("check <name> [version]")
	.description(
		"Check a draft version (default: the accepted, else the latest) as eds block check does, and with the project's own stylelint and eslint; it changes nothing",
	)
	.option("--port <port>", "Port for the preview it checks (default 8789)")
	.action(async (name: string, version: string | undefined, options) => {
		await withEvents("draft check", async () => {
			const { draftCheck } = await import("../commands/draft.js");
			await draftCheck(name, { ...options, version });
		});
	});
draft
	.command("fidelity <name> [version]")
	.description(
		"How far a draft version is from its design: the share of pixels that differ between the design's image and the block rendered at its width",
	)
	.option(
		"--design <file>",
		"The design's image (default: the export or cached render it came from)",
	)
	.option("--scale <n>", "The export's scale, e.g. 2 for a 2x PNG (default 1)")
	.option("--target <percent>", "The difference to aim for (default 3)")
	.option(
		"--fix",
		"Let the agent work towards the target: each round is a new version, measured again",
	)
	.option("--rounds <n>", "With --fix: rounds at most, 1 to 5 (default 3)")
	.option("--agent <agent>", "With --fix: the agent (default: the draft's)")
	.option("--model <model>", "With --fix: the model")
	.option("--port <port>", "Port for the preview it renders (default 8789)")
	.action(async (name: string, version: string | undefined, options) => {
		await withEvents("draft fidelity", async () => {
			const { draftFidelity } = await import("../commands/draft.js");
			await draftFidelity(name, { ...options, version });
		});
	});
draft
	.command("reopen <name>")
	.description("Take an accepted draft back into review, with its versions and branch")
	.action(async (name: string) => {
		await withEvents("draft reopen", async () => {
			const { draftReopen } = await import("../commands/draft.js");
			await draftReopen(name);
		});
	});
draft
	.command("undo <name>")
	.description(
		"Take back the latest change: its version goes, and the draft is as it was before it",
	)
	.action(async (name: string) => {
		await withEvents("draft undo", async () => {
			const { draftUndo } = await import("../commands/draft.js");
			await draftUndo(name);
		});
	});
draft
	.command("update <name>")
	.description(
		"Merge the default branch's newer commits into draft/<name> and push it; on a conflict nothing changes",
	)
	.action(async (name: string) => {
		await withEvents("draft update", async () => {
			const { draftUpdate } = await import("../commands/draft.js");
			await draftUpdate(name);
		});
	});
draft
	.command("discard <name>")
	.description("Drop a draft and its versions; blocks/ is untouched")
	.action(async (name: string) => {
		await withEvents("draft discard", async () => {
			const { draftDiscard } = await import("../commands/draft.js");
			await draftDiscard(name);
		});
	});

// eds block list
block
	.command("list")
	.description("List all blocks in the project")
	.action(async (options) => {
		const { listBlocks } = await import("../commands/block/list.js");
		await listBlocks({ ...options, json: program.opts().json });
	});

// eds block preview [name]  (no name → gallery of all blocks)
block
	.command("preview [name]")
	.description(
		"Serve a live, breakpoint-switchable preview of a block, or a gallery of all blocks when no name is given",
	)
	.option("--port <port>", "Port to serve on (default: 8777, falls back if taken)")
	.option("--widths <list>", "Comma-separated breakpoint widths (e.g. 390,768,1920)")
	.option("--no-open", "Do not open the browser automatically")
	.action(async (name: string | undefined, options) => {
		await withEvents("block preview", async () => {
			const mod = await import("../commands/block/preview.js");
			if (name) await mod.previewBlock(name, options);
			else await mod.galleryPreview(options);
		});
	});

// eds block test [name]  (visual regression; no name → all blocks)
block
	.command("test [name]")
	.description("Visual-regression test a block (or all blocks) against committed baselines")
	.option("--update", "(Re)write the baseline screenshots instead of comparing")
	.option("--threshold <ratio>", "Max changed-pixel ratio before failing (default 0.01 = 1%)")
	.option("--design", "Compare the rendered block against its Figma design image (needs a token)")
	.option("--widths <list>", "Comma-separated breakpoint widths (e.g. 390,768,1920)")
	.option("--port <port>", "Port for the internal preview server (default: 8788)")
	.action(async (name: string | undefined, options) => {
		const { visualTest } = await import("../commands/block/test.js");
		await visualTest(name, options);
	});

// eds block shot <name>
block
	.command("shot <name>")
	.description(
		"Screenshot one element of a block, its margin, padding and values drawn on as in EDSX Studio's Select, into tmp/eds-cli/qa/",
	)
	.requiredOption("--element <selector>", "The element, e.g. '.hero h1'")
	.option("--variant <variant>", "Show the block in this variant")
	.option("--width <px>", "The device width (default 1920)")
	.option("--port <port>", "Port for the preview it screenshots (default 8789)")
	.action(async (name: string, options) => {
		await withEvents("block shot", async () => {
			const { blockShot } = await import("../commands/block/shot.js");
			await blockShot(name, options);
		});
	});

// eds block docs [name]
block
	.command("docs [name]")
	.description(
		"A block's documentation read from its code, with no agent: fields, styles, files, breakpoints, events and changes (no name: every block)",
	)
	.option("--write", "Write it to blocks/<name>/README.md; your own text there stays")
	.option("--about <text>", "What the block is for, the README's first paragraph (writes it)")
	.option(
		"--branch <branch>",
		"Write it on this branch and push it, e.g. feature/EDS-1; your files stay as they are",
	)
	.action(async (name: string | undefined, options) => {
		await withEvents("block docs", async () => {
			const { blockDocs } = await import("../commands/block/docs.js");
			await blockDocs(name, options);
		});
	});

// eds block usage
block
	.command("usage")
	.description(
		"Pages, views, click rate and last change per block, from the site's pages, its RUM data (EDS_RUM_DOMAINKEY) and git",
	)
	.option(
		"--domain <host>",
		"The site's domain, for its pages and its RUM data, e.g. www.example.com",
	)
	.option("--days <n>", "How many days of RUM data, 1 to 31 (default 30)")
	.action(async (options) => {
		await withEvents("block usage", async () => {
			const { blockUsage } = await import("../commands/block/usage.js");
			await blockUsage(options);
		});
	});

// eds block check [name]  (content / link / a11y; no name → all blocks)
block
	.command("check [name]")
	.description("Content, link and a11y check on a block's rendered DOM (or all blocks)")
	.option("--strict", "Fail on warnings too, not just errors")
	.option("--widths <list>", "Comma-separated breakpoint widths (uses the widest)")
	.option("--port <port>", "Port for the internal preview server (default: 8789)")
	.action(async (name: string | undefined, options) => {
		const { blockCheck } = await import("../commands/block/check.js");
		await blockCheck(name, options);
	});

// eds scaffold ...
const scaffold = program
	.command("scaffold")
	.description("Scaffold standard UE components and blocks")
	.action(async () => {
		const { scaffoldInteractive } = await import("../commands/scaffold.js");
		await scaffoldInteractive();
	});

scaffold
	.command("ue")
	.description("Scaffold default-content UE components + a field-reference block (all 17 fields)")
	.action(async () => {
		const { scaffoldUe } = await import("../commands/scaffold.js");
		await scaffoldUe();
	});

scaffold
	.command("blocks [names...]")
	.description("Scaffold standard blocks (hero, cards, columns, accordion, embed) with UE models")
	.action(async (names: string[]) => {
		const { scaffoldBlocks } = await import("../commands/scaffold.js");
		await scaffoldBlocks(names);
	});

scaffold
	.command("ci")
	.description("Scaffold a GitHub Actions workflow (doctor + audits + project lint/build)")
	.action(async () => {
		const { scaffoldCi } = await import("../commands/scaffold.js");
		await scaffoldCi();
	});

scaffold
	.command("codeowners <owners...>")
	.description(
		"Write .github/CODEOWNERS making the developers who approve (@login or @org/team) owners of everything",
	)
	.action(async (owners: string[]) => {
		const { scaffoldCodeowners } = await import("../commands/scaffold.js");
		await scaffoldCodeowners(owners);
	});

scaffold
	.command("helpers [names...]")
	.description("Scaffold scripts/utils.js with chosen EDS helpers (interactive picker)")
	.action(async (names: string[]) => {
		const { scaffoldHelpers } = await import("../commands/scaffold.js");
		await scaffoldHelpers(names);
	});

scaffold
	.command("env")
	.description("Write a local-dev .env for `aem up` (AEM_OPEN / AEM_PORT / AEM_PAGES_URL)")
	.option("--open <path>", "AEM_OPEN - path opened on start (default: /)")
	.option("--port <port>", "AEM_PORT - proxy port (default: 3007)")
	.option("--pages-url <url>", "AEM_PAGES_URL - content origin (default: from git remote)")
	.option("--yes", "Skip prompts; use flags/defaults")
	.action(async (options) => {
		const { scaffoldEnv } = await import("../commands/scaffold.js");
		await scaffoldEnv(options);
	});

scaffold
	.command("xwalk")
	.description("Write xwalk.json enabling Universal Editor multi-field support")
	.action(async () => {
		const { scaffoldXwalk } = await import("../commands/scaffold.js");
		await scaffoldXwalk();
	});

// eds integrate [type]
program
	.command("integrate [type]")
	.description("Add a third-party service (GTM, GA4, chat, consent) to scripts/delayed.js")
	.action(async (type: string | undefined) => {
		const { integrate } = await import("../commands/integrate.js");
		await integrate(type);
	});

// eds figma setup
const figma = program.command("figma").description("Figma MCP integration");

figma
	.command("setup")
	.description("Configure Figma MCP for your AI agent")
	.action(async () => {
		const { figmaSetup } = await import("../commands/figma/setup.js");
		await figmaSetup();
	});

// eds agents
program
	.command("agents")
	.description("List the agents eds can drive, and how to install or sign in to the rest")
	.action(async () => {
		await withEvents("agents", async () => {
			const { agents } = await import("../commands/agents.js");
			await agents();
		});
	});

// eds doctor
program
	.command("doctor")
	.description("Audit your EDS project for common issues")
	.action(async () => {
		const { doctor } = await import("../commands/doctor.js");
		await doctor({ json: program.opts().json });
	});

// eds repo check
program
	.command("repo")
	.description("The project's GitHub repository")
	.command("check")
	.description(
		"Who can merge into the default branch: pull request, approvals, code owners, required checks (GITHUB_TOKEN for a private repository)",
	)
	.action(async () => {
		await withEvents("repo check", async () => {
			const { repoCheck } = await import("../commands/repo.js");
			await repoCheck();
		});
	});

// eds inspect
program
	.command("inspect")
	.description(
		"What the project already has: blocks, UE components, third parties, data layer, page metadata, events, setup",
	)
	.action(async () => {
		await withEvents("inspect", async () => {
			const { inspect } = await import("../commands/inspect.js");
			await inspect();
		});
	});

// eds cdn setup | check | show
const cdn = program
	.command("cdn")
	.description(
		"Put your own CDN in front of the site, as Adobe's BYO CDN guides say, and check the live domain",
	);
cdn
	.command("setup <type>")
	.description(
		"Write cdn/<type>/: the settings, snippets and push invalidation config for cloudflare, fastly, akamai, cloudfront or managed",
	)
	.requiredOption("--host <domain>", "The production domain, e.g. www.example.com")
	.option(
		"--origin <host>",
		"The origin (default: main--<repo>--<owner>.aem.live from the GitHub remote)",
	)
	.action(async (type: string, options) => {
		await withEvents("cdn setup", async () => {
			const { cdnSetup } = await import("../commands/cdn.js");
			await cdnSetup(type, options);
		});
	});
cdn
	.command("check <domain>")
	.description(
		"Check the live domain: HTTPS redirect, Age and X-Robots-Tag headers, query parameters, robots.txt, sitemap, 404, favicon, compression, www or apex",
	)
	.action(async (domain: string) => {
		await withEvents("cdn check", async () => {
			const { cdnCheckCommand } = await import("../commands/cdn.js");
			await cdnCheckCommand(domain);
		});
	});
cdn
	.command("show [folder]")
	.description(
		"The CDN rules in a repository, each with its file and line: Adobe's CDN (kind: CDN), read only (default: this folder)",
	)
	.action(async (folder?: string) => {
		await withEvents("cdn show", async () => {
			const { cdnShow } = await import("../commands/cdn.js");
			await cdnShow(folder);
		});
	});

// eds content list | get | propose | put
const content = program
	.command("content")
	.description(
		"The site's pages, in DA or AEM: list them, read one, have the agent change it, write it after a yes",
	);
const contentFlags = (c: ReturnType<typeof content.command>) =>
	c
		.option(
			"--org <org>",
			"DA org (else from .edsrc.json or fstab.yaml). AEM pages: the org to preview on (else the repository's owner)",
		)
		.option(
			"--site <site>",
			"DA site (else from .edsrc.json or fstab.yaml). AEM pages: the Edge Delivery site to preview on (else the repository's name)",
		)
		.option("--author <host>", "AEM pages: your AEM author (else the mountpoint in fstab.yaml)")
		.option(
			"--connection <name>",
			"AEM pages: your agent's connection to Adobe's AEM MCP server",
			"aem",
		)
		.option("--agent <agent>", "claude, codex, cursor, ollama or omlx (default: .edsrc.json)");
contentFlags(
	content
		.command("list")
		.description("The site's pages in DA (DA_TOKEN for access) or AEM, and which are published"),
).action(async (options) => {
	await withEvents("content list", async () => {
		const { contentList } = await import("../commands/content.js");
		await contentList(options);
	});
});
contentFlags(
	content
		.command("get <path>")
		.description("A page's document from DA (DA_TOKEN for access), or its texts from AEM"),
).action(async (p: string, options) => {
	await withEvents("content get", async () => {
		const { contentGet } = await import("../commands/content.js");
		await contentGet(p, options);
	});
});
contentFlags(
	content
		.command("propose <path>")
		.description(
			"Your agent changes a page as asked, read-only: the change is kept in tmp/eds-cli/content/ and the sections that differ are shown",
		),
)
	.requiredOption("--change <text>", "What to change, in your words")
	.option("--model <model>", "The agent's model")
	.action(async (p: string, options) => {
		await withEvents("content propose", async () => {
			const { contentPropose } = await import("../commands/content.js");
			await contentPropose(p, options);
		});
	});
contentFlags(
	content
		.command("put <path>")
		.description(
			"Write an accepted change to DA (DA_TOKEN for access) or AEM, and preview the page",
		),
)
	.requiredOption("--file <file>", "The change kept in the project, from propose")
	.action(async (p: string, options) => {
		await withEvents("content put", async () => {
			const { contentPut } = await import("../commands/content.js");
			await contentPut(p, options);
		});
	});
contentFlags(
	content.command("publish <path>").description("Publish a page from AEM (a DA page: eds publish)"),
).action(async (p: string, options) => {
	await withEvents("content publish", async () => {
		const { contentPublish } = await import("../commands/content.js");
		await contentPublish(p, options);
	});
});

// eds issue write, eds issue tests
const issue = program.command("issue").description("Issue helpers");
issue
	.command("write")
	.description(
		"An issue's title and body, written by your agent from a few notes (read-only): for a person to edit and accept before anything opens it",
	)
	.option("--kind <kind>", "epic, feature, bug or task")
	.option("--title <title>", "The person's own title")
	.option("--notes <text>", "What it is about, in a few lines")
	.option(
		"--input <file>",
		"The same as JSON: {kind, title, notes, block: {name, pages}, attachments: [paths in the project]}, the team's own template {template: {sections, rules}}, and to change a written issue {current: {title, body}, change}",
	)
	.option("--agent <agent>", "claude, codex, cursor, ollama or omlx (default: .edsrc.json)")
	.option("--model <model>", "The agent's model")
	.action(async (options) => {
		await withEvents("issue write", async () => {
			const { issueWrite } = await import("../commands/issue.js");
			await issueWrite(options);
		});
	});
issue
	.command("tests")
	.description(
		"What to test once a bug in a block is fixed: scenarios and edge cases, suggested by your agent from the block's code (read-only)",
	)
	.requiredOption("--block <name>", "The block, or its draft when it has one")
	.requiredOption("--problem <text>", "What's wrong with it")
	.option("--element <selector>", "The element it is about")
	.option("--device <name>", "The device it shows on")
	.option("--agent <agent>", "claude, codex, cursor, ollama or omlx (default: .edsrc.json)")
	.option("--model <model>", "The agent's model")
	.action(async (options) => {
		await withEvents("issue tests", async () => {
			const { issueTests } = await import("../commands/issue.js");
			await issueTests(options);
		});
	});

// eds pr scope
program
	.command("pr")
	.description("Pull request helpers")
	.command("scope")
	.description(
		"What a branch changes, as a What to test section for its pull request: blocks and the pages they are on, shared code, authoring",
	)
	.option(
		"--base <ref>",
		"The branch the pull request goes into (default: the remote's default branch)",
	)
	.option("--head <ref>", "The branch to describe (default: the current one)")
	.option(
		"--domain <host>",
		"The site's domain, to read its pages (else the main branch's aem.page preview)",
	)
	.action(async (options) => {
		await withEvents("pr scope", async () => {
			const { prScope } = await import("../commands/pr-scope.js");
			await prScope(options);
		});
	});

// eds rum
program
	.command("rum")
	.description(
		"Core Web Vitals (LCP, INP, CLS at the 75th percentile) and the pages to look at, from the site's RUM data; the domain key comes from EDS_RUM_DOMAINKEY",
	)
	.option("--domain <host>", "The site's domain, as RUM records it, e.g. www.example.com")
	.option("--sites", "List the domains the project is known by, to pick --domain from")
	.option("--days <n>", "How many days back, 1 to 31 (default 7)")
	.option("--device <device>", "mobile, desktop or all (default mobile)")
	.action(async (options) => {
		await withEvents("rum", async () => {
			const { rum } = await import("../commands/rum.js");
			await rum(options);
		});
	});

// eds audit loading
const audit = program.command("audit").description("Run project audits");

audit
	.command("loading")
	.description("Check loading order (eager/lazy/delayed phases, LCP budget)")
	.action(async () => {
		const { auditLoading } = await import("../commands/audit-loading.js");
		await auditLoading({ json: program.opts().json });
	});

audit
	.command("security")
	.description(
		"Scan for vulnerabilities (npm audit) and exploit patterns (XSS, secrets, tabnabbing)",
	)
	.action(async () => {
		const { auditSecurity } = await import("../commands/audit-security.js");
		await auditSecurity({ json: program.opts().json });
	});

audit
	.command("live [paths...]")
	.description(
		"Check live pages as a phone on a slow connection: they open, their blocks load, no script errors, and when the largest element shows",
	)
	.option("--domain <host>", "The site's domain (default: main--<repo>--<owner>.aem.live)")
	.option("--blocks <names...>", "Changed blocks: a page that has each one is checked too")
	.action(async (paths: string[], options) => {
		await withEvents("audit live", async () => {
			const { auditLive } = await import("../commands/audit-live.js");
			await auditLive(paths, options);
		});
	});

audit
	.command("site")
	.description(
		"Crawl the whole site, reading only: 301, 302, 404 and 500 with the pages that link there, every page's SEO tags, and the sitemap",
	)
	.option("--domain <host>", "The host to crawl (default: main--<repo>--<owner>.aem.page)")
	.option("--alias <hosts...>", "Other hosts of the same site, whose links count as its own")
	.option("--pages <file>", "A JSON list of page paths to check too, linked from anywhere or not")
	.option("--old <file>", "A JSON list of the site's old paths, to see which ones lead nowhere")
	.option("--limit <n>", "Stop finding new addresses after this many", "2000")
	.action(async (options) => {
		await withEvents("audit site", async () => {
			const { auditSiteCommand } = await import("../commands/audit-site.js");
			await auditSiteCommand(options);
		});
	});

// eds sitemap
const sitemap = program.command("sitemap").description("Decide what the site's sitemap holds");

sitemap
	.command("setup")
	.description(
		"Write helix-query.yaml and helix-sitemap.yaml: every page, without the header, the footer, fragments and noindex pages",
	)
	.option("--exclude <paths...>", "More paths to leave out, e.g. /drafts '/internal/**'")
	.option("--include <paths...>", "Pages that must be in it")
	.option("--domain <host>", "The host the sitemap's addresses use, e.g. www.example.com")
	.option("--branch <name>", "Commit on this branch and push it, leaving your files as they are")
	.option("--org <org>", "The site's organization (default: .edsrc.json, else the GitHub owner)")
	.option("--site <site>", "The site's name (default: .edsrc.json, else the repository)")
	.action(async (options) => {
		await withEvents("sitemap setup", async () => {
			const { sitemapSetup } = await import("../commands/sitemap.js");
			await sitemapSetup(options);
		});
	});

sitemap
	.command("apply")
	.description(
		"After the merge: index the pages and make the sitemap again, sending the settings first to a site that keeps its own (needs EDS_ADMIN_TOKEN)",
	)
	.option("--org <org>", "The site's organization (default: .edsrc.json, else the GitHub owner)")
	.option("--site <site>", "The site's name (default: .edsrc.json, else the repository)")
	.action(async (options) => {
		await withEvents("sitemap apply", async () => {
			const { sitemapApply } = await import("../commands/sitemap.js");
			await sitemapApply(options);
		});
	});

// eds preview [path...]  (interactive Admin API wizard when no paths)
program
	.command("preview [paths...]")
	.description("Preview pages via Admin API (interactive wizard when run with no paths)")
	.option("--org <org>", "GitHub org/owner")
	.option("--site <site>", "Repository name")
	.option("--ref <ref>", "Git ref (default: main)")
	.action(async (paths: string[], options) => {
		if (!paths || paths.length === 0) {
			const { adminWizard } = await import("../commands/admin.js");
			await adminWizard("preview");
			return;
		}
		await withEvents("preview", async () => {
			const { preview } = await import("../commands/preview.js");
			await preview(paths, options);
		});
	});

// eds publish [path...]  (interactive Admin API wizard when no paths)
program
	.command("publish [paths...]")
	.description("Publish pages to live via Admin API (interactive wizard when run with no paths)")
	.option("--org <org>", "GitHub org/owner")
	.option("--site <site>", "Repository name")
	.option("--ref <ref>", "Git ref (default: main)")
	.action(async (paths: string[], options) => {
		if (!paths || paths.length === 0) {
			const { adminWizard } = await import("../commands/admin.js");
			await adminWizard("publish");
			return;
		}
		await withEvents("publish", async () => {
			const { publish } = await import("../commands/publish.js");
			await publish(paths, options);
		});
	});

// eds cache clear [paths...]
const cache = program.command("cache").description("What the caches in front of the site hold");
cache
	.command("clear [paths...]")
	.description(
		"Clear published pages from Edge Delivery's cache, and from your CDN when push invalidation is set up. The content doesn't change",
	)
	.option("--org <org>", "GitHub org/owner")
	.option("--site <site>", "Repository name")
	.option("--ref <ref>", "Git ref (default: main)")
	.option("--domain <domain>", "Then check that this domain serves what the live origin serves")
	.option(
		"--soft",
		"Serve the old copy until the new one is there. Adobe's CDN only, with EDS_CDN_PURGE_KEY and --domain",
	)
	.option(
		"--all",
		"Clear the whole site, which sends all its traffic to the origin for a while. Adobe's CDN only, with EDS_CDN_PURGE_KEY and --domain",
	)
	.action(async (paths: string[], options) => {
		await withEvents("cache clear", async () => {
			const { cacheClear } = await import("../commands/cache.js");
			await cacheClear(paths, options);
		});
	});

// No command → open the interactive menu in a terminal; fall back to help when
// piped / non-interactive (CI). Flags and subcommands always work directly.
(async () => {
	try {
		if (process.argv.slice(2).length === 0) {
			if (process.stdout.isTTY) {
				const { mainMenu } = await import("../commands/menu.js");
				await mainMenu();
			} else {
				program.outputHelp();
			}
		} else {
			// Always Node-style argv: inside Electron (ELECTRON_RUN_AS_NODE, e.g. the
			// EDSX Studio desktop app) commander would otherwise read the script
			// path as the command.
			await program.parseAsync(process.argv, { from: "node" });
		}
	} catch (err) {
		logger.error(err instanceof Error ? err.message : String(err));
		process.exitCode = 1;
	}
})();
