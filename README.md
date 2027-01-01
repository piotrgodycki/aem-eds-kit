<p align="center"><img src="https://raw.githubusercontent.com/piotrgodycki/edsx-kit/main/.github/assets/readme-banner.png" alt="EDSX Kit - Design frame in. EDS block out." width="100%"></p>

# EDSX Kit

**For use with Adobe® Experience Manager software.**

[![npm version](https://img.shields.io/npm/v/edsx-kit.svg)](https://www.npmjs.com/package/edsx-kit)
[![npm downloads](https://img.shields.io/npm/dm/edsx-kit.svg)](https://www.npmjs.com/package/edsx-kit)
[![CI](https://github.com/piotrgodycki/edsx-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/piotrgodycki/edsx-kit/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/piotrgodycki/edsx-kit/blob/main/LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org)

**[Docs](https://piotrgodycki.github.io/edsx-kit/docs.html)** · **[Changelog](https://piotrgodycki.github.io/edsx-kit/changelog.html)** · **[End-to-end test](https://piotrgodycki.github.io/edsx-kit/e2e-example.html)** · **[Issues](https://github.com/piotrgodycki/edsx-kit/issues)**

**Your AI agent turns a design into an Edge Delivery Services block, inside guardrails.** Give it a Figma frame, a Framer or Google Stitch page, or any web page. You get a block with its JavaScript, CSS and Universal Editor model.

- **The agent you already use:** Claude Code, Cursor, Codex, or a local model (Ollama, oMLX).
- **Guardrails:** the kit builds the agent's task, limits what it may touch, checks what it wrote and runs the rounds of changes. Claude Code writes only the block's folder.
- **The rest of the work:** it creates projects, migrates components from AEM 6.5 or Cloud Service, previews, tests, adds analytics and publishes.
- **Nothing added to your site:** it runs next to `@adobe/aem-cli`, outside the site's payload.

<p align="center"><img src="https://raw.githubusercontent.com/piotrgodycki/edsx-kit/main/.github/assets/readme/design-vs-block.webp" alt="A Google Stitch hero design next to the EDS block eds generated from it" width="100%"></p>

## Install

```bash
npm install -g edsx-kit     # Node 22+
```

The kit was called `aem-eds-kit` before 0.5.0. If you have it installed globally, run `npm uninstall -g aem-eds-kit` first, because both packages install the `eds` command. A project that depends on `aem-eds-kit` keeps working: from 0.5.0 that package only installs this one.

## Quick start

```bash
edsx new my-site && cd my-site                      # the latest Adobe boilerplate
edsx block from-design --sample --name hero         # try it: no Figma, no token
edsx block from-design "<design link>" --name hero  # design → blocks/hero/
edsx block preview hero                             # see it live, in every variant
edsx                                                # interactive menu
```

`eds` is the same command and keeps working, so both spellings work everywhere below.

<p align="center"><img src="https://raw.githubusercontent.com/piotrgodycki/edsx-kit/main/.github/assets/readme/cli-menu.png" alt="The edsx menu: set up a project, page template, sandbox repo, block from design, migrate component, scaffold UE, empty block" width="80%"></p>

## Commands

Every command has `--help`; the full reference is on the **[docs page](https://piotrgodycki.github.io/edsx-kit/docs.html)**.

| Command | Does |
|---|---|
| [`eds new`](https://piotrgodycki.github.io/edsx-kit/docs.html#new) · [`init`](https://piotrgodycki.github.io/edsx-kit/docs.html#init) | Clone the boilerplate (DA, UE, Commerce); set it up |
| [`eds block from-design`](https://piotrgodycki.github.io/edsx-kit/docs.html#from-design) | A design link or export → a block, by your agent |
| [`eds draft`](https://piotrgodycki.github.io/edsx-kit/docs.html#draft) | Review rounds before a block reaches the repo, or change one already there (`undo` takes the latest change back); a draft can live on a branch (yours, e.g. `feature/EDS-1`, or `draft/<name>`) with its own aem.page preview, how far a version is from its design in %, and agent rounds that work it down to a target (`fidelity --fix`), the checks a developer asks for before merging (`check`), screenshots (`shot`, or one element with its size, font, colours and spacing drawn on for QA), an English pull request text (`describe`), the block as a table to paste into a document, in any of its styles (`content`), sample content and images taken from the site itself, and kept up to date with `main` (`update`, `reopen`); a version that fails its checks gets one repair round |
| [`eds ask`](https://piotrgodycki.github.io/edsx-kit/docs.html#ask) | Ask your agent about the project: one read-only turn, also across the repositories it works with; it may propose an action |
| [`eds change`](https://piotrgodycki.github.io/edsx-kit/docs.html#change) | Any project file changed from a request in words, e.g. a new block without a design, styles or Universal Editor models: your agent works on a copy, you read the diff, and `accept` commits it on a branch |
| [`eds content`](https://piotrgodycki.github.io/edsx-kit/docs.html#content) | A page's texts, in DA or AEM, changed from a request in words: your agent proposes the change, you see what differs, and `put` writes it and previews the page after your yes. For AEM pages the write goes through your own Claude Code or Codex, signed in with your Adobe ID. With a stage and a production AEM on the same code, `--author` and `--site` name the one to change. `list` gives the site's pages and which of them are published |
| [`eds issue write`](https://piotrgodycki.github.io/edsx-kit/docs.html#issue-write) | An issue written by your agent from a few notes and attached screenshots or files (epic, feature, bug or task, in its own sections or the team's template, read-only), changed again as the person asks, for them to edit and accept before anything opens it |
| [`eds issue tests`](https://piotrgodycki.github.io/edsx-kit/docs.html#issue-tests) | What to test once a bug in a block is fixed: scenarios and edge cases your agent suggests from the block's code (read-only) |
| [`eds block create` · `list` · `preview`](https://piotrgodycki.github.io/edsx-kit/docs.html#create) | New empty block, list, live preview of a block (or all of them) |
| [`eds block test` · `check`](https://piotrgodycki.github.io/edsx-kit/docs.html#block-test) | Visual regression, content and a11y checks, at the design's widths or 390, 768 and 1920 |
| [`eds migrate scan`](https://piotrgodycki.github.io/edsx-kit/docs.html#migrate-scan) | What an AEM 6.5 or Cloud Service project holds and what each part becomes: every component as plain content, a standard block, a block the agent ports or a decision, with pages, templates, redirects and backend code counted |
| [`eds migrate component`](https://piotrgodycki.github.io/edsx-kit/docs.html#migrate) | Classic AEM component → block + UE model |
| [`eds model` · `schema` · `ue`](https://piotrgodycki.github.io/edsx-kit/docs.html#model) | UE models, JSON-LD, which blocks the Universal Editor can edit, and `eds ue open <path>`, which opens a page there on your AEM author |
| [`eds track block` · `page`](https://piotrgodycki.github.io/edsx-kit/docs.html#track) | Analytics: a block's clicks, submits and views under your event names, to any data layers, as a draft version if you like; every part of the page, and `page_meta` with your own properties (from metadata, the URL, a query parameter, a fixed value or a function the agent writes) checked on every page (`page-function`, `page-check`); the page event's whole shape and name are yours, and blocks push your own events (`track event`, `track events`, `--on`) |
| [`eds scaffold` · `integrate`](https://piotrgodycki.github.io/edsx-kit/docs.html#scaffold-ue) | UE config, helpers, CI, standard blocks with a default fallback image; GTM (its ID from a sheet in the content tree), GA4, consent, chat |
| [`eds template` · `sandbox`](https://piotrgodycki.github.io/edsx-kit/docs.html#template) | Pages from blocks, and a template spec (sections, blocks, variants, starting content) previewed as a whole page with the site's header and footer (`template preview`) or saved as a small picture (`template shot`), and a new page in DA started from it (`template page`); disposable sandbox repos (eds never deletes one: that's done by hand on GitHub) |
| [`eds preview` · `publish`](https://piotrgodycki.github.io/edsx-kit/docs.html#admin) | AEM Admin API, with your own role on the site (`EDS_ADMIN_TOKEN`), so a site can let only developers publish |
| [`eds cache clear`](https://piotrgodycki.github.io/edsx-kit/docs.html#cache) | A published change that doesn't show yet: clears the pages from Edge Delivery's cache, and from your CDN when push invalidation is set up. `--domain` then checks what visitors get. On Adobe's CDN also `--soft` and `--all`, with its purge key |
| [`eds inspect`](https://piotrgodycki.github.io/edsx-kit/docs.html#inspect) | What a project already has: content source, blocks with their variants, UE components, third parties, data layer, page metadata, custom events, tag IDs, setup, and what runs in each loading phase (eager, lazy, delayed) with third parties flagged |
| [`eds cdn`](https://piotrgodycki.github.io/edsx-kit/docs.html#cdn) | Your own CDN in front of the site, from Adobe's BYO CDN guides: the settings for Cloudflare, Fastly, Akamai or CloudFront and the push invalidation config (`setup`), then a go-live check of the live domain (`check`). `show` lists the rules a repository holds for Adobe's own CDN |
| [`eds pr scope`](https://piotrgodycki.github.io/edsx-kit/docs.html#pr-scope) | What to test for a pull request: the blocks it changes with the pages they are on (linked on the branch's preview), shared code that reaches every page, and authoring changes |
| [`eds block shot`](https://piotrgodycki.github.io/edsx-kit/docs.html#block-shot) | One element of a block as a picture, with its size, font, colours and spacing drawn on, 1920px wide by default |
| [`eds block docs`](https://piotrgodycki.github.io/edsx-kit/docs.html#block-docs) | A block's documentation read from its code, with no agent: fields with their help, styles, files, breakpoints, events and changes. `--write` keeps it in `blocks/<name>/README.md`, `--about` says what the block is for |
| [`eds block usage`](https://piotrgodycki.github.io/edsx-kit/docs.html#block-usage) | Per block: the pages that use it, how often people see and click it (RUM), and its last change, for estimating QA and development work |
| [`eds rum`](https://piotrgodycki.github.io/edsx-kit/docs.html#rum) | Core Web Vitals from the site's RUM data: LCP, INP and CLS at the 75th percentile, good / needs work / poor, and the pages to look at, with the site's domain key. `--sites` lists the domains the project may have data for |
| [`eds doctor` · `audit` · `agents`](https://piotrgodycki.github.io/edsx-kit/docs.html#doctor) | Project checks, loading and security audits, a check of the live pages after a release (`eds audit live`), agent status |
| [`eds audit site`](https://piotrgodycki.github.io/edsx-kit/docs.html#audit-site) | A crawl of the whole site that only reads: addresses with 301, 302, 404 and 500 and the pages that link there, every page's SEO tags, what is wrong with the sitemap, and which of the site's old addresses (`--old`) lead nowhere |
| [`eds sitemap`](https://piotrgodycki.github.io/edsx-kit/docs.html#sitemap) | What the sitemap holds: `setup` writes `helix-query.yaml` and `helix-sitemap.yaml`, without the header, the footer, fragments and noindex pages, and `apply` makes the sitemap again after the merge, also on a site that keeps its settings outside the repository |
| [`eds repo check`](https://piotrgodycki.github.io/edsx-kit/docs.html#repo-check) | Who can merge into `main`: a pull request, approvals, code owners and required checks. `eds scaffold codeowners` names the developers who approve |
| [`eds figma setup`](https://piotrgodycki.github.io/edsx-kit/docs.html#figma-setup) | Connect your agent to Figma MCP |

`--json` prints one event per line, for tools, on nearly every command. `doctor`, `audit loading`, `audit security` and `block list` print one JSON document instead.

**What the agent can reach.** Claude Code runs in its `--restricted` mode where the installed version has it: its file tools stay inside the project, with no shell or web, and it writes only the block's folder. Codex runs in an OS sandbox (macOS `sandbox-exec`, Linux bubblewrap) that hides your home folder except the project, `~/.codex` and the folder Codex or Node is installed in, and lets it write only the block's folder, `~/.codex` and temporary files. Neither reads the project's `.env` files, keys, `.npmrc` or `.git`. In `eds change` either one may write project files, but only in a copy whose diff you accept, and never a dotfile, a tool's configuration or a package manifest. No agent may write a linter's configuration into a block. A local model never touches files (eds writes its answer). Cursor hands the prompt to the running Cursor app, and Codex on Windows has no sandbox: both can read any file you can. `eds` itself works only inside the project: a name that is a path is refused, and so is a link that leads out of it. `eds` refuses an agent that can reach further. `--allow-outside` runs it anyway, but not with `EDS_CONFINED_ONLY=1`, which EDSX Studio sets. `eds agents` says which agents stay inside the project.

`--screenshot` checks the block against a screenshot of the design: no API call for a scraped page or a local export, one more Figma REST call with a token (`FIGMA_TOKEN`, or `FIGMA_OAUTH_TOKEN` from a sign-in through a Figma app), one more MCP call without (cached after the first run). Figma's limits per path: [docs](https://piotrgodycki.github.io/edsx-kit/docs.html#figma-limits).

## Desktop app

**[EDSX Studio](https://github.com/piotrgodycki/edsx-studio)** is the desktop app on top of this CLI (macOS), for the whole team.
- **Home for each role:** Manager, DEV, QA, DevOps and Author, with a short tour of the parts that role uses.
- **Chat:** describe a block in plain words or bring a design, a screenshot or a pull request.
- **Review:** on desktop, tablet and phone, in rounds of changes.
- **Accept:** a developer accepts the block onto a branch.
- **Code:** the project's files in VS Code's editor, with branches, commits and a chat about the selected code.
- **Work board and Releases:** issues and pull requests from To do to Done, with estimates and time, then merged, published and checked on the live site.
- **Performance:** Core Web Vitals of real visitors and what to fix first.
- **Phone:** pair it to follow the work from your phone.

It runs `eds` for every step, so new capabilities land in this CLI first. Download it from [its own site](https://piotrgodycki.github.io/edsx-studio/), which also has the guide for teams.

<p align="center"><img src="https://raw.githubusercontent.com/piotrgodycki/edsx-kit/main/.github/assets/readme/studio-chat.webp" alt="EDSX Studio: the project's side menu, and the agent's answer about its blocks in the chat" width="100%"></p>

## Tech stack

| | |
|---|---|
| Language | TypeScript (ESM), Node.js 22+ |
| CLI | Commander, Inquirer, chalk, ora |
| Processes | execa (agents, git) |
| Validation | Zod |
| Parsing | yaml, fast-xml-parser (AEM dialogs) |
| Browser (optional) | Playwright / headless Chromium: scraping, preview, visual tests; pixelmatch, pngjs |
| Figma | REST API, or the agent's own Figma MCP connection |
| Build, test, lint | tsup, Vitest, Biome |
| CI / release | GitHub Actions with pnpm; published to npm with provenance (OIDC) and GitHub Packages; site on GitHub Pages |

## Development

Want to help? Start with [CONTRIBUTING.md](https://github.com/piotrgodycki/edsx-kit/blob/main/CONTRIBUTING.md).

```bash
pnpm install
pnpm run dev doctor            # run from source
pnpm run lint && pnpm run typecheck && pnpm test && pnpm run build
pnpm run build && pnpm link --global   # `eds` from this checkout
```

`pnpm install` turns on the git hooks in `.githooks`. Before every push, `pre-push` runs the docs gate, the test review gate, lint, knip, typecheck and the tests, so a pull request rarely comes back red (`git push --no-verify` skips it). CI on a pull request runs one job, Ubuntu on Node 22. Node 24, Windows and macOS run weekly and by hand (Actions, CI, Run workflow).

Merging a new version to `main` releases it (npm, GitHub Packages, tag, release notes). The working rules are in [CLAUDE.md](https://github.com/piotrgodycki/edsx-kit/blob/main/CLAUDE.md), and the map of the code in [CODING_STANDARDS.md](https://github.com/piotrgodycki/edsx-kit/blob/main/CODING_STANDARDS.md).

## Trademarks

An independent project, not affiliated with, endorsed or sponsored by Adobe or Figma. Adobe is either a registered trademark or a trademark of Adobe in the United States and/or other countries. Figma is a trademark of Figma, Inc.

## License

MIT - see [LICENSE](https://github.com/piotrgodycki/edsx-kit/blob/main/LICENSE).
