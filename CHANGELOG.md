# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- A guide for contributors, `CONTRIBUTING.md`, and forms for reporting a bug or an idea on GitHub (EDS-407)

## [0.5.10] - 2026-12-31

### Fixed
- `eds cache clear` works on a real site: the Admin API refused it with HTTP 400, as the call said it carried JSON and had none. The calls that preview, publish and index pages no longer say so either. A refusal now shows the reason the Admin API gives in its `x-error` header (EDS-405)

## [0.5.9] - 2026-12-31

### Added
- `eds cache clear [paths...]` clears published pages from Edge Delivery's cache, for a change that doesn't show on the site yet. The CDN in front of the site is cleared too when push invalidation is set up. With `--domain` it then checks that the domain serves what the live origin serves. With `--json` it is a `cache-clear` event (EDS-403)
- On Adobe's CDN of an AEM as a Cloud Service environment, `eds cache clear --soft` serves the old copy until the new one is there, and `--all` clears the whole site. Both need `--domain` and the CDN's purge key in `EDS_CDN_PURGE_KEY` (EDS-403)

## [0.5.6] - 2026-12-31

### Fixed
- `eds block preview` shows the header and the footer, with the content of the site's `/nav` and `/footer` pages on aem.page, or a stand-in when they can't be read. `needs` in the `--json` event is no longer `page` (EDS-400)

## [0.5.5] - 2026-12-31

### Added
- `eds audit site` finds what often goes wrong at a launch: old addresses that lead nowhere (`--old`), rows of the `redirects` sheet that never match, canonicals and sitemap addresses on aem.live instead of the production domain, noindex pages that `robots.txt` blocks, sitemap entries without a date, languages without hreflang and files with more than 50,000 addresses (EDS-399)
- `eds sitemap setup` gives a sitemap the dates it lacks (EDS-399)

## [0.5.3] - 2026-12-31

### Added
- `eds audit site` crawls a whole site, reading only: every address that redirects (301, 302), is missing (404) or fails (500) with the pages that link to it, the title, description, share image, canonical and robots of every page, and the sitemap against the pages found. With `--json` it is a `site-audit` event, and `site-audit-progress` on the way (EDS-395)
- `eds sitemap setup` writes `helix-query.yaml` and `helix-sitemap.yaml`, so the sitemap lists every page and leaves out the header, the footer, fragments and noindex pages. It keeps the settings and the comments you have, and `--branch` commits them for a pull request (EDS-395)
- `eds sitemap apply` puts those settings to work after the merge: it indexes the pages again and makes the sitemap again. A site that keeps its own settings outside the repository gets the new ones first. It needs `EDS_ADMIN_TOKEN`, and changes nothing when the site has settings the repository lacks (EDS-395)

### Fixed
- The site's button for EDSX Studio downloads the installer under its new name, `EDSX-Studio-mac-arm64.dmg` (EDS-396)

## [0.5.0] - 2026-12-30

### Changed
- The kit is now **EDSX Kit**, npm package `edsx-kit`, for use with Adobe Experience Manager software. Adobe doesn't allow its marks, or a short form of them, in the name of someone else's product. Install it with `npm install -g edsx-kit`, after `npm uninstall -g aem-eds-kit`, because both install the `eds` command. `.edsrc.json`, the `EDS_*` variables and everything in your project stay as they are (EDS-393)
- The repository is now `piotrgodycki/edsx-kit` and the site <https://piotrgodycki.github.io/edsx-kit/>. GitHub sends the old repository address to the new one (EDS-393)
- `eds scaffold ci` writes a workflow that runs `edsx-kit`. A workflow written before keeps working (EDS-393)

### Added
- `edsx`, the command under the new name. `eds` is the same command and keeps working (EDS-393)

### Deprecated
- `aem-eds-kit` on npm: from 0.5.0 it holds no code of its own and only installs `edsx-kit`, so a project or a CI file that names it keeps working (EDS-393)

## [0.4.186] - 2026-12-29

### Added
- `eds cdn show [folder]` lists the CDN rules a repository holds: redirects, origins, traffic rules and changed headers of Adobe's own CDN (YAML files with `kind: CDN`), each with its file and line. The folder can be another repository than the site's. It only reads. The values of request headers, cookies and parameters are left out, because they may be secrets. With `--json` it is a `cdn-config` event (EDS-390)

## [0.4.183] - 2026-12-29

### Changed
- Internal: comments that only labelled the next line are gone, two doc comments moved to the function they describe, and three that were no longer true are corrected (EDS-388)

## [0.4.182] - 2026-12-29

### Fixed
- `eds block check` and `eds block test` fail for a block that has no code in `blocks/`. Before, a mistyped name printed a summary of zero and passed, in CI too (EDS-383)
- `eds block test --threshold` takes a ratio from 0 to 1 and refuses anything else. Before, a value such as `abc` let every difference pass (EDS-383)

## [0.4.181] - 2026-12-29

### Added
- `eds block docs [name]` reads a block's documentation from its code, with no agent: the fields an author fills in with their help, its styles, files, imports, breakpoints, the events it sends and its last changes. `--write` keeps it in `blocks/<name>/README.md`, where your own text above and below stays. `--about "<text>"` says what the block is for, and `--branch` writes it on a branch and leaves your files alone. With `--json` it is a `block-docs` event (EDS-375)
- A block built or changed with the agent comes with its README. The agent writes only what the block is for, in the same run. `eds change` brings the README of a block it touches up to date. `*.md` is added to `.hlxignore`, so READMEs aren't served on the site (EDS-375)

### Changed
- `eds pr scope` no longer lists a block for testing when only its README changed (EDS-375)

## [0.4.180] - 2026-12-29

### Fixed
- `eds init` leaves a project's own `paths.json` alone and says it skipped it. Before, a second run on a Universal Editor project replaced the file that routes every page of the site with the default pair (EDS-382)

## [0.4.179] - 2026-12-29

### Changed
- Internal: `pngjs` and `pixelmatch` are loaded in one place, `FigmaUrlParts` has one definition and the logo is printed by one function (EDS-372)

## [0.4.178] - 2026-12-29

### Added
- `eds content list`: the site's pages in DA or AEM, each with its place in the tree, whether it is published, changed since or never published, and its address in the editor (EDS-381)
## [0.4.177] - 2026-12-29

### Security
- `eds` refuses an agent that can't be kept inside the project: Cursor, Codex on Windows or without bubblewrap, and a Claude Code without `--restricted`. `--allow-outside` runs it anyway. When you name no agent, `eds` picks one it may run (EDS-379)
- `eds sandbox new` refuses a name that is a path, where it used to clone into a folder outside the current one (EDS-379)

## [0.4.175] - 2026-12-29

### Security
- `eds` works only inside the project folder. A block or draft name that is a path (`eds draft discard ../../../x`) is refused, where it used to delete, read or change a folder outside, and so is a `draft.json` or `change.json` that names one. A link that leads out of the project stops the command and names the link, except in `node_modules`, `.git`, `.env` files and the settings of editors and agents, which `eds` leaves alone. When another link in the project opens one of those folders, its links count too. `eds scaffold env` and `eds init` make no file through a `.env` that is a link. It is checked again after every agent run, so `eds` never follows a link an agent left. The preview server doesn't follow a link out of the project or to a hidden file (EDS-363)
- The search for the project no longer leaves the git repository it started in. With `EDS_CONFINED_ONLY=1` it doesn't leave the current folder, so run `eds` in the project's root there (EDS-363)
- Codex's sandbox lets it write only the block's folder, its own `~/.codex` and temporary files. Before, it could write anywhere outside your home folder. When Codex or Node is installed under `~/Library`, `~/.local` or `~/Documents`, only the tool's own folder in there is readable, not the whole of it (EDS-363)
- Codex and the project's linters no longer see `EDS_TRACKER_TOKEN` and `STUDIO_KEY` (EDS-363)

## [0.4.173] - 2026-12-29

### Fixed
- `eds content put` previews an AEM page on the site named with `--org` and `--site`. A project with a stage and a production AEM on the same code has a site for each, and the preview always went to the one named after the repository (EDS-371)

## [0.4.172] - 2026-12-29

### Changed
- Full HD and an iPhone are the default widths. A block with no widths from its design is previewed, screenshotted and tested at 390, 768 and 1920 instead of 375, 768 and 1280, so its first `eds block test` makes new baselines, and the old 375 and 1280 pictures in `__snapshots__/` can be deleted. A block that has its design's widths keeps them (EDS-358)
- `eds block shot` and `eds draft shot --element` default to 1920, the picture of a template shows a 1920px wide page, and a web page used as a design is read at 1920 instead of 1440 (EDS-358)
- The agent caps a block's content at the width it has in the design, not at the frame's width (EDS-358)

## [0.4.171] - 2026-12-29


### Changed
- Contributing: TypeScript 7 for type checking, the same version as AEM EDS Studio. `tsconfig.json` names the Node types, which TypeScript 7 no longer loads on its own (EDS-356)

## [0.4.170] - 2026-12-29

### Changed
- `eds draft content <name> <version>` refuses a version the draft does not have, like the other draft commands. They now pick the version, the agent and the model in one place (EDS-367)

### Fixed
- One value in `.edsrc.json` or `~/.eds/config.json` that `eds` does not expect no longer drops the whole config silently. Only its own section is ignored, in the file that has it, with a warning that names the section and the file (EDS-369)
- A `.edsrc.json` that is not valid JSON is named in a warning, and `eds track event` and `eds track page` stop before they write anything, instead of writing over it (EDS-369)

## [0.4.167] - 2026-12-29

### Added
- `FIGMA_OAUTH_TOKEN`: `eds` reads Figma through REST with the token of a sign-in through a Figma app, next to a personal access token. `figma.token` in the config comes first, then `FIGMA_OAUTH_TOKEN`, then `FIGMA_TOKEN` (EDS-359)

### Changed
- Every command stops and finds the project the same way, through `fail()` and `requireProject()` in `src/lib/command.ts`, instead of 44 copies of the project check and 150 hand-written error exits. What the CLI prints is the same. The interactive menu now also ends with exit code 1 when it is run outside a project (EDS-365)

## [0.4.166] - 2026-12-29

### Added
- `eds migrate scan [dir]` reads an AEM 6.5 or AEM as a Cloud Service project before a migration, with no agent and no network. Every component gets a kind: nothing to build (plain content), a standard block, a block the agent ports (its own HTL or JSP) or a decision for a person (Content Fragments, commerce, AEM Communities, a form or a browser call that needs AEM, a single page app), with how often the content uses it or which component includes it. It also counts pages, Experience Fragments, templates, policies, Style System styles, dispatcher redirects and backend code. With `--json` it is a `migration-scan` event (EDS-353)

### Changed
- The Desktop app section of the site is shorter and links to the studio's own site, https://piotrgodycki.github.io/edsx-studio/. The guide for teams moved there, and its old address redirects (EDS-351)
- The site and README show AEM EDS Studio 0.4.14 (five roles, Work board, Code, Performance and Releases), and the front page lists `eds change`, `content`, `ask`, `issue`, `block usage`, `inspect`, `rum`, `cdn`, `pr scope` and `repo check` (EDS-345)

## [0.4.161] - 2026-12-27

### Added
- `eds template page <spec> --path /campaigns/summer-sale --title "Summer sale"` starts a new page in DA (da.live) from a template spec: its sections with their style, its blocks with their variants and starting content, and the page's title and description. It previews the page, never writes over one that exists, and doesn't publish. With `--json` it is a `page-created` event with the DA editor's and the preview's addresses (EDS-349)

## [0.4.160] - 2026-12-27

### Added
- `eds draft check <name> [version]` says whether a draft version is ready for its pull request: the content, link and accessibility check of `eds block check`, then the project's own stylelint and eslint. It reports and changes nothing. With `--json` it is a `draft-check` event (EDS-347)

### Fixed
- `eds block check` uses the Chrome or Edge already on the computer when Playwright's own Chromium is not installed, as the screenshots do (EDS-347)

## [0.4.159] - 2026-12-27

### Added
- `eds rum --sites` lists the domains a project may have RUM data for: the production domain read from the live site (its canonical link and sitemap), then the repository on `aem.live` and `aem.page`, each with where it comes from. With `--json` it is a `rum-sites` event, so a tool can offer them instead of asking to type one (EDS-343)

## [0.4.158] - 2026-12-27

### Added
- `eds issue write` writes epics (`--kind epic`): Goal, In scope, Out of scope and Done when (EDS-341)
- `eds issue write` writes to a team's own template: pass `template: {sections, rules}` in `--input`, the headings with a hint under each and the team's rules, and the agent keeps those headings in that order. Notes that already use them are improved, not replaced (EDS-341)

## [0.4.157] - 2026-12-26

### Added
- `eds inspect --json` says where each function of a loading phase is: `path`, the file in the project, and `line`, where it is defined. A function the project does not define points at the line that calls it, so a tool can open it (EDS-334)

## [0.4.155] - 2026-12-26

### Fixed
- `eds block preview` uses the import map in the project's `head.html`, so a block whose scripts reach a commerce drop-in no longer stops with "Failed to resolve module specifier" (EDS-330)
- A block that imports only `@dropins/tools` or helpers from `scripts/commerce.js` is shown in the preview, instead of being reported as needing the store (EDS-330)
- The height the preview reports to a tool that frames it has the section's margins, and the tool can give the device's height with an `eds-viewport` message, so a block sized in `vh` keeps its height (EDS-330)

## [0.4.154] - 2026-12-26

### Fixed
- Codex no longer reads `.env` files, keys, `.npmrc` or `.git` in the project and its linked repositories. Its sandbox on macOS and Linux now hides what Claude Code was already kept from (EDS-331)

## [0.4.152] - 2026-12-26

### Added
- `eds inspect` lists each block's variants, the styles an author can pick: the options of its `classes` field, else the styles in its CSS. With `--json` they are `variants` on each block of the inventory, the same list `eds block preview` shows (EDS-328)
- `eds audit live [paths...]`: check the live pages after a merge or a publish. It opens them as a phone on a slow connection and names pages that don't open, blocks that don't load, missing files and script errors, with the time until the largest element shows. `--blocks` adds a page for each block you changed (EDS-326)

## [0.4.151] - 2026-12-26

### Added
- `eds ask --input` takes `linked`, the other repositories a project works with (`[{ "name", "path", "note" }]`). The agent may read them to say which repository a change belongs in, and writes to none of them. Secrets and `.git` stay out of reach there as in the project. A local model gets their names and notes only (EDS-324)

## [0.4.150] - 2026-12-25

### Added
- `eds issue tests --block <name> --problem "..."`: what to test once a bug in a block is fixed. Your agent reads the block, or its draft, in one read-only turn and suggests scenarios and edge cases. aem-eds-studio shows them in a QA report to pick from (EDS-322)

## [0.4.149] - 2026-12-25

### Added
- `eds block shot <name> --element <selector>`: one element of a block in `blocks/`, at a device width and in a variant, with its margin, padding and values drawn on, as `eds draft shot --element` does for a draft (EDS-320)

### Fixed
- The preview page escapes quotes in block names, variants and Figma links, so none of them can break out of an HTML attribute (EDS-320)

## [0.4.148] - 2026-12-25

### Added
- `eds block preview` has a Variant menu, for one block and for each block in the gallery: the options of the block's `classes` field, else the styles in its CSS (EDS-316)
- With `--json`, `eds block preview` without a name reports the gallery's address and its blocks in the `preview` event: each block's variants, where its frame and own page are, and `needs` when it can't be shown alone (`store` or `page`). The framed page also says whether the block is ready, empty or failed, and with what error (EDS-316)
- `eds block usage --json` names a page that has the block, as `page` (EDS-316)

### Changed
- A block without `_<name>.preview.html` is previewed with sample text for its Universal Editor fields, in the rows and cells the site delivers, and three items for a block made of items. Nothing is read from the site and no agent runs. `eds block test` and `eds block check` use the same content, so run `eds block test --update` once for blocks without a preview file (EDS-316)
- A picture that doesn't load in the preview shows the project's `images/placeholder.svg`, or the default one (EDS-316)

### Fixed
- A block that imports a helper from `scripts/scripts.js` no longer starts the whole page's load inside the preview (EDS-316)
- Many frames open at once share one live-reload connection, so the seventh no longer waits forever (EDS-316)

## [0.4.146] - 2026-12-25

### Added
- `eds template shot <spec>`: a small picture (640x400) of the top of a template's page, saved as a PNG next to the spec, with a `template-shot` event for tools. aem-eds-studio shows it in its list of templates (EDS-317)

## [0.4.145] - 2026-12-25

### Added
- `eds content get | propose | put` work for pages in AEM too: the texts an author edits in the Universal Editor, changed from a request in words and written after your yes. Each call to AEM goes through your own Claude Code or Codex, signed in to Adobe's AEM MCP server with your Adobe ID, so your rights in AEM apply. `eds` prepares each call: Claude Code can make no other, and with Codex `eds` checks the call it made and says so if it differs. Nothing is written when the text changed after the proposal. Name the author with `--author <host>` and the agent's connection with `--connection <name>` (EDS-312)
- `eds content publish <path>`: publish a page from AEM (EDS-312)
- `eds ask` may propose a content change in a Universal Editor project when the caller passes `"actions": ["content"]` in `--input` (EDS-312)

### Changed
- The site's changelog page drops the list of every version at the top. The newest month's releases are shown in full, older ones fold by month, and Unreleased shows only when it has entries (EDS-314)

### Fixed
- `eds content put` says the page is saved when only its preview couldn't reach the AEM Admin API, instead of failing with "fetch failed" (EDS-312)
- `eds ue open` opens the page on your AEM author, where the Universal Editor can edit it, instead of the site's `aem.page` address, where it can't. The page's path in AEM comes from `paths.json`. Name the author with `--author <host>`, or leave it out when `fstab.yaml` has the AEM mountpoint. `--ref` and `--url` are gone, as they only chose an `aem.page` address. With `--json` the link is a `ue-link` event (EDS-310)

## [0.4.140] - 2026-12-25

### Added
- `eds change propose | refine | show | accept | discard`: change any project file from a request in words, e.g. a new block without a design, styles or Universal Editor models. Your agent works on a copy of the default branch, you read the diff, and `accept` commits it on a new branch and pushes it. Your own files are never touched, the agent gets no shell, and dotfiles, tool configuration and package manifests are left out. `component-*.json` are rebuilt from `models/` without running the project's scripts (EDS-307)
- `eds ask` may propose such a change (`{"type":"change","change"}`) when the caller passes `"actions": ["change"]` in `--input`, instead of asking for a design link or sending the person to a terminal (EDS-307)

## [0.4.139] - 2026-12-22

### Changed
- The site and README offer AEM EDS Studio for macOS only, now signed and notarised by Apple. The team guide drops the Windows steps and *Open Anyway*. `eds` itself still runs on Windows (EDS-303)
- The site and README show and describe the current studio: one side menu, a Home and a tour for each role. The roadmap no longer lists the phone and the remote connection, which ship already (EDS-305)
- The generated `scripts/page-meta.js` names the studio's screen as it is called now, Analytics and setup (EDS-305)

## [0.4.138] - 2026-12-22

### Fixed
- On Windows, `eds` runs `git`, `npm` and the agents from their full path on `PATH`, so a program planted in a project's folder never runs instead. Cursor reads its prompt from the saved file there, and links from `eds ue open` and `eds sandbox` open in the browser (EDS-301)
- `cross-spawn` 7.1.2 in the lockfile, which fixes command injection on Windows (EDS-301)

## [0.4.137] - 2026-12-22

### Fixed
- An agent can no longer bring its own linter configuration into a block, where ESLint or stylelint would run it as code. Claude Code is refused the write, a local model's file is ignored, and when such a file is there anyway the linters don't run and the check fails (EDS-299)
- Codex, in its OS sandbox, writes only the block's folder and the design cache instead of the whole project. Codex and the project's linters no longer see the tokens `eds` uses, such as `FIGMA_TOKEN`, `DA_TOKEN` and `GITHUB_TOKEN` (EDS-299)

## [0.4.136] - 2026-12-22

### Fixed
- The preview server (`eds block preview`, the gallery and template previews) answers only on `127.0.0.1` and `localhost`, and refuses hidden files such as `.env` and `.git`, `*.pem` and `*.key`, and anything outside the project. A URL it can't decode gets a 400 instead of ending the preview (EDS-297)

## [0.4.135] - 2026-12-22

### Changed
- Contributing: a `pre-push` hook runs the docs gate, lint, knip, typecheck and tests before every push. CI on a pull request runs one job (Ubuntu, Node 22), and the wider matrix (Node 24, Windows, macOS) runs weekly (EDS-293)

### Fixed
- Stopping an agent (Stop in the studio, the time limit, Ctrl+C) puts the block it was changing back in `blocks/<name>/`. A block left aside by a killed run comes back the next time its draft is used, and the files that were in its place are kept in `tmp/eds-cli/interrupted/`. Before, the next round deleted it (EDS-295)

### Removed
- `@modelcontextprotocol/sdk` from the optional dependencies, since nothing imports it, so installs are smaller. Also the npm-only `overrides` field that pnpm ignored, an unused root `og-image.png`, the unpublished launch drafts and `docs/local-development.md`, which the site's Local development page replaces (EDS-290)

## [0.4.134] - 2026-12-17

### Added
- `eds preview`, `eds publish` and `eds content put` send `EDS_ADMIN_TOKEN` to the AEM Admin API, so the person's own role on the site decides whether they may preview or publish (an admin API key works too). A refusal says what to do (401: set a token, 403: a developer with the publish role can publish it), and `--json` emits an `admin` event per page with its status (EDS-288)

## [0.4.133] - 2026-12-17

### Added
- `eds repo check`: who can merge into the default branch of the project's GitHub repository. It reads the branch's rulesets, classic branch protection and `CODEOWNERS`, and checks for a required pull request, approvals, code owner review, required status checks and blocked force pushes and deletion (`--json`: a `repo-check` event). `eds scaffold codeowners <owners...>` writes `.github/CODEOWNERS` so only the named developers approve (EDS-286)

## [0.4.132] - 2026-12-17

### Added
- A default fallback image for image blocks. `eds scaffold blocks` writes a shared helper, `scripts/image-fallback.js`, and `images/placeholder.svg` when the project has neither (never overwriting them). `hero` and `cards` show the placeholder when the author left the image out, and `hero`, `cards` and `columns` show it when an image fails to load. A block your agent writes with `from-design` uses the same helper when the project has it (prompt 0.7.8) (EDS-284)

## [0.4.131] - 2026-11-19

### Added
- `eds content get | propose | put <path>`: change a DA page's content from a request in words. The agent proposes the change read-only, the sections that differ are shown before and after, and `put` writes it to DA and previews the page after a person's yes. In a DA project, `eds ask` can propose such a change (`{"type":"content","path","change"}`) when someone asks to change a page (EDS-277)

## [0.4.129] - 2026-11-19

### Added
- `eds issue write` reads attached files: screenshots, PDFs or text in the project (`attachments` in `--input`), so the agent writes from what they show too (EDS-275)

## [0.4.128] - 2026-11-19

### Added
- `eds issue write` changes a written issue as asked: pass the issue so far and what to change (`current` and `change` in `--input`), and the agent changes that and keeps the rest (EDS-273)

## [0.4.127] - 2026-11-19

### Added
- `eds issue write`: your agent writes an issue from a few notes, a feature, bug or task in its own sections, in one read-only turn. Nothing is opened anywhere: aem-eds-studio shows it to edit and accept first (EDS-271)

## [0.4.126] - 2026-11-19

### Added
- `eds pr scope`: What to test for a pull request. The blocks a branch changes with the pages they are on (linked on the branch's aem.page preview), shared code that reaches every page, and authoring changes to check in the Universal Editor, in Markdown for the pull request (EDS-269)

## [0.4.125] - 2026-11-19

### Added
- `eds template preview <spec>`: a template spec (sections with their style, blocks with their variants and starting content) as a whole page, with the project's own scripts, styles and blocks and the site's header and footer from /nav and /footer. It rebuilds on every request and reloads when the spec changes, for aem-eds-studio's template builder (EDS-267)

## [0.4.121] - 2026-11-19

### Added
- `eds block usage`: per block, the pages that use it (from the site's `query-index.json`), how often people see and click it (from RUM, with `--domain` and `EDS_RUM_DOMAINKEY`) and its last change, for estimating QA and development work. `eds rum` and this command share one RUM reader (EDS-265)

## [0.4.120] - 2026-11-18

### Fixed
- `eds block from-design` with a design file outside the project, such as the bundled sample or an export in Downloads, copies it into `tmp/eds-cli/design-cache/` first. The agent can only read files in the project, so it stopped with "couldn't read the design file" and no draft was made (EDS-263)

## [0.4.119] - 2026-11-17

### Changed
- Dependencies up to date: @inquirer/prompts 8, pixelmatch 8 (`eds draft fidelity`, `eds block test`), and for development knip 6, vite 8.3.8 and pnpm/action-setup 6 in CI. `pnpm audit --prod` finds no known vulnerabilities. The one left in development tools is picomatch's ReDoS advisory, which has no fixed version yet and needs an attacker's own glob, which knip and vite never get (EDS-260)

## [0.4.118] - 2026-11-17

### Added
- **`eds draft fidelity --fix`: rounds towards the design.** While a version is further from its design than `--target` (default 3%), the agent gets the %, the design, render and diff images and the height gap, makes a new version, and it is measured again, up to `--rounds` (default 3). When a round makes it worse, the closest version is named for `eds draft accept` (EDS-258)

## [0.4.117] - 2026-11-17

### Added
- **`eds draft fidelity`: how far a draft is from its design.** It renders the block at the design image's width and scale and reports the share of the content that differs, over the larger of the two, so a block too tall or too short counts and a mostly empty design can't flatter it. The image is the export, the cached Figma render or the page scrape the draft came from, or `--design <file>`. The design, render and diff are saved under `tmp/eds-cli/fidelity/`, with a `fidelity` event for tools. The first step towards blocks within 3% of their design (EDS-256)

## [0.4.116] - 2026-11-17

### Added
- **`eds cdn`: your own CDN, as Adobe's BYO CDN guides say.** `eds cdn setup <cloudflare|fastly|akamai|cloudfront|managed> --host <domain>` writes `cdn/<type>/` with that CDN's settings (the origin, `X-Forwarded-Host`, `X-Push-Invalidation`, caching, HTTPS), Fastly's VCL snippets, CloudFront's header function or Cloudflare's worker variables, and the push invalidation `cdn.json` with placeholders for the credentials. `eds cdn check <domain>` checks the live domain before go-live: the HTTPS redirect, `Age` and `X-Robots-Tag`, query parameters, robots.txt, the sitemap, a real 404, the favicon, compression and the www or apex redirect, each with its fix (EDS-254)

### Changed
- The site's hero reads larger: the version line, the lead paragraph, Download Studio, the npm line and Quick start (EDS-252)

## [0.4.115] - 2026-11-17

### Added
- **Your own events, from the page to each block.** `pageMeta.event` names the page event, and with `"base": false` its properties are the whole event: a dot nests a name (`site.section`), and the new `builtin` source reads the path, title, language, environment, referrer, timestamp or host. Configs written before keep `page: {…}`. The project's own block events live under `events` in `.edsrc.json`, each a list of fields read from an attribute, an element's text, a built-in (block, label, link, position), the page event or a fixed value. `eds track block --on ".cta=promo_click"` adds a click on one element, `eds track event <name> --fields <json>` saves an event and writes every block that pushes it again (`--remove`, `--branch`), and `eds track events` lists them with the blocks that use each (EDS-250)

### Changed
- `scripts/page-meta.js` quotes its values with single quotes, as EDS projects' lint wants, and keeps what it pushed on `window.edsPageMeta` (EDS-250)

## [0.4.114] - 2026-11-17

### Changed
- **The GTM container ID comes from a sheet in the content tree.** `eds integrate gtm` asks for the sheet (default `/analytics`, a spreadsheet in DA, SharePoint or AEM Sites with `Key` and `Value` columns and a `gtm-id` row) instead of an ID, and `loadGTM` reads it in the delayed phase. A page's `gtm-id` metadata still wins, and no ID is kept in the code. `eds inspect` reports the sheet as `analytics.gtmSheet` (EDS-248)

## [0.4.113] - 2026-11-16

### Added
- **`eds rum --domain <host>`: Core Web Vitals from the site's RUM data, counted as the RUM Explorer does: LCP, INP and CLS at the 75th percentile weighted by page views, the share of page views that are good, need work or are poor, and the pages to look at first, for mobile, desktop or both over 1 to 31 days. The domain key comes from `EDS_RUM_DOMAINKEY` only, and `EDS_RUM_HOST` overrides the bundles API's address. `eds inspect` also lists what runs in each loading phase (eager, lazy, delayed) from `scripts.js` and `delayed.js`, each step with its file, and flags a third party in eager or lazy** (EDS-246)

## [0.4.112] - 2026-11-16

### Added
- **Your own page_meta properties. `pageMeta.properties` in `.edsrc.json` lists what every page tells the data layer before GTM and GA load, each from page metadata, a URL part, a query parameter, a fixed value or a function, and `eds track page` writes them into `scripts/page-meta.js`. Functions live in `scripts/page-meta-custom.js`, which the project owns: `eds track page-function <name> "<what it returns>"` lets the agent write one, and each gets 200 ms so a slow or broken one never holds up GTM. A metadata property can be required and have allowed values, and `eds track page-check` lists the published pages that break them. `eds track page --set-page-meta <json>` saves the properties, `--write-functions` lets the agent write each function that is still a stub, and `--branch <name>` commits what the run changed on that branch and pushes it, leaving the working tree as it was. Re-running without `--layer` keeps the current data layers** (EDS-244)

## [0.4.109] - 2026-11-14

### Added
- **The preview's picking shows what DevTools shows. Hovering draws the element's margin (orange), padding (green) and content (blue) with its name, size and font size, and a pick sends its values along: size, font family, size, weight, line height, letter spacing, colour and background as hex, margin, padding and border radius. `eds draft shot <name> --element <selector> [--width <px>]` saves a screenshot at that width with the element's box and values drawn on, into `tmp/eds-cli/qa/`, for a bug report** (EDS-236)

## [0.4.108] - 2026-11-14

### Changed
- **A draft's sample content comes from the site, never a random picture. When a version is saved, a draft with no sample takes the block's real content from a published page of the site (main on aem.page: the home page, then the pages in `query-index.json`), texts and `media_` images. Otherwise each image that isn't the site's own becomes the site's first `media_` image, or a grey box labelled "image" when the site has none or can't be read** (EDS-234)

### Changed
- **The home page's hero puts Download Studio, the `npm i -g aem-eds-kit` line and Quick start one under another, the button and the npm line the same width** (EDS-232)

### Changed
- **CLAUDE.md holds the working rules agreed in review: propose before building, English only, no branch deletes or force-pushes, the kit's own names in examples, plain punctuation** (EDS-230)
- **The site's Studio pages say what the studio does now: a draft is one working copy (Apply changes, Undo) and nothing reaches GitHub before its pull request, a block copies as a table for Document Authoring, agent runs are numbered and kept** (EDS-228)

## [0.4.106] - 2026-11-14

### Changed
- **`eds draft content` gives the full block: when the version has no sample content (e.g. a draft made from a block already in `blocks/`), the agent writes it from the block's code and it stays with the draft, so the preview shows it too (`--agent`, `--model`; `wrote: true` in the `content` event). Every image in the table is the line "[Add your image here]", for the author's own. The block's styles come from its CSS (`.hero.dark` → `dark`, listed as `variants` in the event), and `--variant dark` names the table "Hero (dark)"** (EDS-222)

## [0.4.104] - 2026-11-14

### Changed
- **No em dashes in the kit: the CLI's messages, the docs, the site and the code use a colon, comma or full stop instead, and `pnpm run lint` fails on a new one (`scripts/no-em-dash.mjs`)** (EDS-226)

## [0.4.102] - 2026-11-14

### Changed
- **Branch examples (README, docs, `--branch` help) use the kit's own key, `feature/EDS-1` and `bug/EDS-2`, instead of one team's project** (EDS-224)

## [0.4.101] - 2026-11-14

### Added
- **`eds draft content <name> [version]`: a draft version's sample content as the table an author pastes into a document (da.live, Word, Google Docs): the block's name, with its variants, on top, then its rows and cells, with relative image and link URLs made absolute on the draft's aem.page preview. HTML for the clipboard and a plain-text fallback, as a `content` event with `--json`** (EDS-218)

## [0.4.99] - 2026-11-14

### Added
- **`eds draft undo <name>` takes back the latest change: its version goes and the draft is as it was before it (refused on an accepted draft or a single version; an `undone` event with `--json`). With it, a tool can treat a draft as one working copy. And `eds draft accept --on-branch` on a draft whose versions stayed local puts it on the branch as one commit with the accept message (`feat(blocks): …` and the review rounds), not "back to vN for the pull request"** (EDS-220)

## [0.4.98] - 2026-11-14

### Fixed
- **A draft version that fails its checks gets one repair round: the agent is given the failed checks and the version is checked again. One that still fails is kept, marked as having issues, and `eds` exits 0 (its `draft` event says `ok: false`), so a tool running it doesn't report the round as failed; it exits 1 only when no version was made. A change round also writes a working `decorate(block)` when the block's JS is empty or has none, even for a CSS-only request (prompt 0.7.7)** (EDS-216)

## [0.4.97] - 2026-11-14

### Added
- **The block preview can be picked from, for a tool that frames it (aem-eds-studio's review): on an `eds-pick` message from its parent, hovering outlines an element with its name and a click posts `eds-picked` back with a selector from the block down, the tag, classes, a text excerpt and an HTML snippet; `eds-pins` numbers the elements already picked. Only the parent frame is listened to, and nothing runs outside picking** (EDS-187)

## [0.4.96] - 2026-11-14

### Changed
- **`eds track block` picks what to track: clicks, form submits and, with `--view`, the block first coming into view, each under the event name you choose (`--click-event`, `--submit-event`, `--view [name]`), pushed through `trackEvent` or straight to the data layers you name (`--layer dataLayer --layer adobeDataLayer`), and with `--dispatch` also fired as a bubbling `CustomEvent` on the block. Running it again replaces the earlier choice instead of refusing. `--draft` (with `--push`, `--branch`) makes it the draft's next version, reviewed, linted and pushed like any change, instead of editing `blocks/`; `--json` reports it** (EDS-213)

## [0.4.93] - 2026-11-14

### Added
- **`eds inspect`: what a project already has, read from its files: document-based or Universal Editor and its content source (SharePoint, Google Drive, Document Authoring, AEM author); each block with its JS, CSS, UE model and preview, and the UE components, models and filters; the third parties it loads (tag managers, analytics, consent, chat, video, fonts, search, forms…); its analytics: what is pushed to `dataLayer` or `adobeDataLayer`, the page metadata read, custom events, RUM checkpoints and GTM / GA4 / Adobe Launch IDs; its setup (plugins, indexes, sitemap, redirects, headers, lint, CI) and styles (tokens, fonts, icons), each with the files it was found in. `--json` emits an `inventory` event** (EDS-211)
- **A draft can start on the branch you name, e.g. after a ticket: `eds block from-design … --draft --branch feature/EDS-1`, or `eds draft refine <name> "…" --branch bug/EDS-2` when it starts the draft. Every version is committed and pushed there (its preview is `feature-eds-1--<repo>--<owner>.aem.page`), and accept on the branch, update and reopen use it. The branch is kept in the draft and never renamed; the name is checked (git's rules, never main or master). Without it, drafts stay on `draft/<name>`** (EDS-209)

## [0.4.92] - 2026-11-14

### Changed
- **Commits the kit writes are in English and no longer quote the reviewers' notes, whatever language those were in: a draft version on `draft/<name>` is `hero v3: changes from review` (`first version`, or `the block as it was` for v1), and `draft accept --commit` says `Accepted draft v3 after 3 versions.` The notes stay in the draft and its review; the pull request text is the agent's English summary. The agent is also told to write everything it adds to the files in English (code, comments, class names, Universal Editor labels, placeholder copy) whatever language the request is in; only copy from the design, or text a request quotes exactly, stays as it is** (EDS-207)

### Changed
- **The kit is developed with pnpm: `pnpm-lock.yaml` replaces `package-lock.json` (same versions), `packageManager` pins pnpm, and CI and the Publish workflow install and run the checks with pnpm. The package is still published with `npm publish --provenance` to npm and GitHub Packages, and installs as before** (EDS-205)

## [0.4.90] - 2026-11-13

### Fixed
- **A generated or changed block now passes the project's own lint. After the agent writes it, the kit runs the project's `stylelint` and `eslint` (from `node_modules/.bin`, with the project's config; no npm or pnpm involved) with `--fix`, then again: what is left is a failed check, so the draft version shows issues instead of the pull request failing CI (e.g. stylelint's `alpha-value-notation` on `rgba(…, 0.35)`). Projects without them are skipped** (EDS-203)

## [0.4.89] - 2026-11-13

### Fixed
- **Draft versions of a block that is already in the project (in `blocks/` on the default branch and on disk) can be committed on `draft/<name>` again: `eds draft push`, `refine --push` and `accept --on-branch` stopped with "(use -f to force removal)" from git. The working tree is still left alone** (EDS-201)

## [0.4.88] - 2026-11-13

### Added
- **An accepted draft can be reopened, and a draft's branch brought up to date. `eds draft reopen <name>` takes an accepted draft back into review with its versions and branch (its open pull request simply gets the next pushes). `eds draft update <name>` fetches `origin` and merges the default branch's newer commits into `draft/<name>` with a merge commit written by git's plumbing (the working tree is untouched), then pushes it; on a conflict the branch stays as it was and the conflicting files are named. `eds draft list` says how many commits each branch draft is behind (`behind`, as of the last fetch)** (EDS-197)

## [0.4.86] - 2026-11-13

### Added
- **`eds draft describe <name> [version]`: the agent writes the pull request for a draft version in English: a Conventional Commit title and a description with Summary, Changes in review (one line per distinct change, never quoting the reviewers' notes, whatever their language) and How to check; `--json` emits a `description` event** (EDS-195)
- **`eds draft shot <name> [version]` screenshots a draft version (the accepted one, else the latest) at each of its breakpoints with headless Chromium, into its `__snapshots__/` folder: the baselines `eds block test` compares against once the block is accepted. `--push` commits them on `draft/<name>`, so a pull request can show them; `--json` emits a `shots` event. Screenshots (here and in `eds block test`) use the browser `EDS_CHROMIUM` names, else Playwright's own Chromium, else the Chrome or Edge already installed, so no separate browser download is needed** (EDS-193)

## [0.4.85] - 2026-11-13

### Added
- **A yes in words. `eds ask --input` can carry `pending`, the action proposed under the last answer; the agent is told it waits for the developer's yes, and when the latest message just accepts it ("yes", "ok", "do it", any language) the `answer` event says `accepts: true`, so the caller runs that very action. An accept with no pending action, or one the agent invents, is never reported; a "yes, but…" gets a changed proposal instead** (EDS-188)

## [0.4.84] - 2026-11-13

### Added
- **A draft can live on a git branch, so it has a live preview on aem.page that anyone can open. `--push` on `eds block from-design --draft` and `eds draft refine`, or `eds draft push <name> [version]`, commits the version on `draft/<name>` (the first one off the default branch, the review comment as the message) and pushes it to a GitHub `origin`; the commits are written with git's plumbing, so the working tree, the current branch and staged changes are never touched. `draft.json` keeps the branch, each version's commit and the preview (`https://draft-<name>--<repo>--<owner>.aem.page/`), and `--json` emits a `pushed` event. `eds draft accept <name> [version] --on-branch` makes that version the branch's tip (pushing it; an earlier version goes on top as a new commit) and leaves `blocks/` alone; its `accepted` event carries the branch and a pull request's title and body for the caller to open** (EDS-190)

## [0.4.83] - 2026-11-13

### Added
- **Change a block already in `blocks/` without a design. `eds draft refine <name> "<change>"` with no draft for it starts one from the block as it is (v1, keeping the design it came from, if any) and makes the change as v2; nothing reaches `blocks/` until it's accepted, and the commit reads "update <name>". `eds ask` may now propose a change to any block in `blocks/` as well as to open drafts, so the studio's chat changes `hero` straight away instead of asking for a design** (EDS-184)

## [0.4.82] - 2026-11-13

### Fixed
- **`eds ask` proposes a change only to an open draft. It tells the agent which drafts are open, that a block in `blocks/` is not one, and that a new block needs a design link (without one, the agent asks for it). A proposed `refine` naming any other draft is dropped, so the studio no longer offers to change a draft that doesn't exist** (EDS-182)

## [0.4.81] - 2026-11-12

### Added
- **`eds ask`: ask your agent about the project in one read-only turn, kept inside the project like generation (Claude Code read tools only, Codex `--sandbox read-only` in the OS sandbox, local models get text). It keeps no conversation: `--input` takes the message, earlier turns and attachments as JSON, and `--json` returns an `answer` event. The agent may propose building a block or refining a draft; eds returns the proposal and never runs it** (EDS-167)

## [0.4.80] - 2026-11-12

### Removed
- **`eds sandbox rm`: eds never deletes a repository, and `eds sandbox login` asks for `repo` only, not `delete_repo`. Delete a sandbox by hand on GitHub (Settings → Danger Zone); a token from an earlier login keeps `delete_repo` until you run `eds sandbox logout` and log in again** (EDS-165)

## [0.4.79] - 2026-11-12

### Added
- **`agent-result` carries the run's tokens and models, and the plan's usage windows Claude Code reports (5-hour and weekly: percent used, reset time), for usage views like aem-eds-studio's** (EDS-163)

## [0.4.78] - 2026-11-12

### Security
- **Codex runs in an OS sandbox (macOS `sandbox-exec`, Linux bubblewrap) that hides home except the project and `~/.codex`, through `codex exec` with the prompt on stdin; `eds agents` reports it as confined there** (EDS-161)

## [0.4.77] - 2026-11-12

### Fixed
- **A round of changes can change the text: the refine prompt points the agent at the preview content (`_<name>.preview.html`), where the copy lives, instead of only the JS/CSS** (EDS-159)

## [0.4.76] - 2026-11-12

### Security
- **The agent stays inside the project: Claude Code runs in `--restricted` mode where it has it, `eds agents` reports which agents are confined, and `EDS_CONFINED_ONLY=1` refuses the rest (Cursor, Codex)** (EDS-157)

## [0.4.75] - 2026-11-12

### Changed
- **Node.js 22 or newer (Node 20 reached end of life in April 2026); chalk 6 and ora 10; projects scaffolded with `eds scaffold ci` run on Node 22** (EDS-155)

## [0.4.74] - 2026-11-12

### Removed
- **Unused code found by knip (an unused entry file, a schema, seven types) and `export` on what only its own file uses; knip now runs in CI. Section banners became plain comments and three doc comments moved back to their functions** (EDS-145)

## [0.4.73] - 2026-11-12

### Fixed
- **Figma limits stated exactly, with Figma's pages as the source: "up to" 20 a month on Starter or with a View/Collab seat, and the screenshot check is one more REST or MCP call, not free; a table of what each path costs** (EDS-152)

## [0.4.72] - 2026-11-12

### Changed
- **Biome 2; fast-xml-parser 5.12, yaml 2.9.1, tsx 4.23, Playwright 1.65; unused imports and a constant removed** (EDS-150)
- **Site: a shorter hero description; the studio heading says EDS** (EDS-148)

### Fixed
- **Hero illustration: the dot passes behind the windows** (EDS-146)

## [0.4.71] - 2026-11-12

### Fixed
- **`block test` and the visual diff find Playwright, pngjs and pixelmatch installed in the project** (EDS-143)

## [0.4.70] - 2026-11-12

### Removed
- **Dead code: an unused Figma types file, three unused output helpers, an alias and unused site styles** (EDS-141)

### Fixed
- **Hero illustration: the terminal is no longer covered by the browser; the dot travels on to the block** (EDS-137)

### Changed
- **Hero illustration: the design in Figma, the agent, the block in the browser and on a phone; on phones right under the headline; the 3D stack moves to How it works** (EDS-135)

## [0.4.69] - 2026-11-09

### Added
- **Download the studio from the hero: one button, every installer in a menu below it** (EDS-131)

### Changed
- **`--screenshot` without an MCP call: Figma's REST render or the scraped page** (EDS-133)
- **Described as the agent harness for AEM Edge Delivery** (EDS-129)

## [0.4.68] - 2026-11-08

### Security
- **The agent stays in the block it writes** (EDS-121): Claude Code may write only `blocks/<name>/` and the design cache, can't read `.env`, keys or `.git`, and the prompt treats the design as data

## [0.4.67] - 2026-11-08

### Changed
- **CI on Windows and Node 20 / 22 / 24, current actions, Dependabot and CodeQL** (EDS-123)

### Fixed
- **Windows: forward-slash paths in logs and events, a clear message when a clone source doesn't exist** (EDS-123)

## [0.4.66] - 2026-11-08

### Security
- **Vulnerable dependencies fixed: Zod 4, MCP SDK 1.32, Vitest 5, esbuild 0.28** (EDS-119)

## [0.4.65] - 2026-11-08

### Changed
- **Short README and CHANGELOG, with the tech stack** (EDS-115)

### Fixed
- **Agents found on Windows** (EDS-117)

## [0.4.64] - 2026-11-08

### Added
- **`eds track page`** (EDS-113): every part of the page is identifiable
- **Download the desktop app from the site** (EDS-111)

## [0.4.63] - 2026-11-08

### Added
- **Every new version is released on its own** (EDS-109)
- **README: the desktop app** (EDS-107)
- **`eds agents`** (EDS-105): which agents `eds` can drive here (Claude Code, Cursor, Codex,…
- **dataLayer events on the site** (EDS-099)
- **Mega menu and search on the site** (EDS-097)

### Changed
- **The Publish workflow names the version** (EDS-103)

### Fixed
- **White areas around generated blocks** (EDS-101)
- **GitHub and npm icons in the desktop nav** (EDS-095)
- **`eds` run by Electron as Node** (EDS-093)

## [0.4.60] - 2026-11-06

### Added
- **`--json` event stream** (EDS-087)
- **Drafts: review rounds before a block reaches the repository** (EDS-085)
- **A docs gate in CI** (EDS-083)
- **Any web page is a design source** (EDS-065)
- **`eds new [dir]`: clone the latest EDS boilerplate locally** (EDS-055)
- **Local models: Ollama and oMLX** (EDS-051)

### Changed
- **Illustrations on the site** (EDS-077)
- **`--sample` is the project's own example hero** (EDS-073)
- **Docs and site match the CLI again** (EDS-063)
- **CHANGELOG split into the versions published on npm**

### Fixed
- **`eds draft preview|accept|refine --version` printed the CLI version** (EDS-089)
- **The site has a menu on phones** (EDS-079)
- **Scraped designs keep section backgrounds and one-sided lines** (EDS-067)
- **`eds init --yes` no longer prompts for the authoring model** (EDS-061)
- **`eds init --yes` no longer prompts for the project name** (EDS-058)
- **`eds sandbox new --ue` used a crosswalk boilerplate that doesn't exist** (EDS-056)

## [0.4.48] - 2026-10-20

### Added
- **Changelog page on the site** (EDS-048)
- **The interactive menu stays open** (EDS-042)
- **Figma REST calls are paced per minute** (EDS-041)
- **`eds migrate component` reads Classic UI dialogs** (EDS-018)

### Changed
- **README rewritten for the npm page** (EDS-047)
- **Figma REST specs are embedded as compact JSON** (part of EDS-020)
- **`eds block test` screenshots just the block** (EDS-021)

### Fixed
- **Figma limits described correctly** (EDS-040)
- **A Figma REST rate limit no longer spends your MCP budget** (EDS-039)
- **Content Fragment blocks are generated as Content Fragment blocks** (EDS-019)
- **Migrated checkboxes no longer default to ticked** (EDS-032)
- **Cursor and Codex get a large prompt through its file** (EDS-017)

## [0.4.26] - 2026-10-12

### Added
- **`eds block preview` with no name → a live gallery of every content block**
- **`block from-design` accepts a local SVG/PNG export**
- **Figma REST path**

### Changed
- **`block from-design` now fetches the design once into a cached snapshot, then generates from it**
- **MCP usage cut to one call per block**
- **Block generation defaults to the fastest model (Haiku)**
- **`eds block preview` no longer auto-launches**
- **Shorter interactive-menu labels**

### Fixed
- **Block preview blank-screen cases**
- **`eds block preview header|footer`**: now warns that these are page chrome and can't render standalone…

## [0.4.25] - 2026-10-09

### Added
- **`block from-design` records the design's frame widths**

### Changed
- **Smaller published package (~206 kB → ~73 kB packed; 808 kB → ~220 kB unpacked)**

### Fixed
- Removed the dangling `main`/`types` fields that pointed at a never-built `dist/index.js` (a bare `import…

## [0.4.22] - 2026-10-08

### Added
- **`eds init` writes a local-dev `.env` + `xwalk.json` by default**
- **`eds ue check` / `eds ue open` - light Universal Editor helpers**
- **Sandbox never overwrites an existing repo**
- **Secure GitHub sandboxes guide**

## [0.4.19] - 2026-10-08

### Added
- **`eds sandbox login` / `logout` - GitHub auth without `gh`**

## [0.4.18] - 2026-10-08

### Added
- **`eds sandbox`**: spin up and tear down disposable EDS sandbox repos on GitHub (via…
- **`eds template new` composes blocks in order**
- **Universal Editor initial content**
- **`eds template new <name>`**: generate EDS page **initial content** (the EDS analog of an AEM…
- Docs

### Changed
- **`eds template new` is now authoring-aware**

## [0.4.14] - 2026-10-08

### Added
- **`eds schema block <name>` (JSON-LD)**
- **`eds scaffold helpers`**: write `scripts/utils.js`, picking the helpers you want in an…

## [0.4.13] - 2026-10-08

### Added
- **Model partials & helpers**
- **Framer**
- **`eds track block <name>`**: instrument a block's `decorate()` with dataLayer tracking on demand

### Changed
- Landing version pill shows `v0.4` (minor) instead of chasing every patch

## [0.4.10] - 2026-10-08

### Added
- `eds migrate component` now pulls the component's **clientlib CSS** off disk into the block's CSS…

### Changed
- **`eds integrate gtm`**: now emits a proper module instead of the inline IIFE:…

## [0.4.8] - 2026-10-07

### Added
- **`eds migrate component <dir>`**: start migrating a classic AEM component to EDS. Phase 1…

## [0.4.7] - 2026-10-07

### Changed
- Consistent "no EDS project markers found" message across every command

## [0.4.6] - 2026-10-07

### Added
- **`eds init`**: adapt a freshly cloned EDS boilerplate to your authoring model in…

## [0.4.5] - 2026-10-07

### Fixed
- Project-root detection no longer requires `fstab.yaml`
- `eds doctor` treats a missing `fstab.yaml` as a warning, not a hard failure, so `scaffold ci`'s doctor…

## [0.4.4] - 2026-10-07

### Added
- **`eds scaffold ci`**: generate a GitHub Actions workflow (`.github/workflows/eds.yml`)…

## [0.4.3] - 2026-10-06

### Changed
- CLI: a blinking accent caret now trails the animated logo line at the interactive entry points, matching…

### Fixed
- Landing hero headline no longer wraps "Design frame in." onto three lines (tightened the clamp + tracking…

## [0.4.2] - 2026-10-06

### Changed
- CI: the GitHub Packages publish step tolerates an already-published version (409) instead of failing the…
- Added a dependency-free `.githooks/pre-commit` that auto-bumps the patch version whenever `src/` changes…

### Fixed
- README banner now uses an absolute `raw.githubusercontent.com` URL so it renders everywhere - npmjs…

## [0.4.1] - 2026-10-06

### Changed
- Animated the five accent dots at interactive entry points (`eds` menu and `block from-design`)
- Removed the maker credit from the brand lockup and dropped "× Figma" from the default logo tagline (it…

### Fixed
- Docs page links (logo / Home / nav) pointed at `/` and 404'd on the project Pages path - now relative to…

## [0.4.0] - 2026-10-06

### Added
- **`eds block from-design [url]`**: generate a block from **Figma, Google Stitch, Canva or Sketch**.…
- **Interactive configurator everywhere**
- **`eds scaffold ue` / `eds scaffold blocks`**
- **`eds integrate`**: add GTM / GA4 / chat / consent to `scripts/delayed.js` (delayed…
- Live, colour-coded agent log with per-phase timings and a spinner

### Changed
- Renamed **`block from-figma` → `block from-design`** (the figma-named command is gone)
- The brand logo prints **once per run** (no repeat when entering a command from the menu)

## [0.3.0] - 2026-10-05

### Added
- **`eds block from-figma <url>`**: translate a Figma frame/component into an EDS block
- **Universal Editor model by default**
- **`eds block preview <name>`**: live, breakpoint-switchable preview served in the browser…
- **`eds block create <name>`**: scaffold a block (JS + CSS + UE model)
- **`eds block list`**: list blocks with file/UE/Figma status (`--json`)
- **`eds figma setup`**: configure Figma MCP for your AI agent
- **`eds doctor`**: project audit (fstab, head.html, per-block JS, UE model,…
- **`eds audit loading`**: three-phase loading / LCP-budget audit
- **`eds audit security`**: `npm audit` (dependency vulnerabilities) + static exploit scan…
- **`eds preview` / `eds publish <paths...>`**
- Branded CLI UX: gradient ANSI "EDS" wordmark (shown on help and command entry points), Adobe Spectrum…
- Conventions baked into generation

### Notes
- The CLI is a dev tool - it ships nothing to your site bundle (0 bytes, no LCP impact)

## [0.2.0] - internal

## [0.1.0] - internal

[Unreleased]: https://github.com/piotrgodycki/edsx-kit/commits/main
[0.5.10]: https://www.npmjs.com/package/edsx-kit/v/0.5.10
[0.5.9]: https://www.npmjs.com/package/edsx-kit/v/0.5.9
[0.5.6]: https://www.npmjs.com/package/edsx-kit/v/0.5.6
[0.5.5]: https://www.npmjs.com/package/edsx-kit/v/0.5.5
[0.5.3]: https://www.npmjs.com/package/edsx-kit/v/0.5.3
[0.5.0]: https://www.npmjs.com/package/edsx-kit/v/0.5.0
[0.4.186]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.186
[0.4.183]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.183
[0.4.182]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.182
[0.4.181]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.181
[0.4.180]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.180
[0.4.179]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.179
[0.4.178]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.178
[0.4.177]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.177
[0.4.175]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.175
[0.4.173]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.173
[0.4.172]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.172
[0.4.171]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.171
[0.4.170]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.170
[0.4.167]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.167
[0.4.166]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.166
[0.4.161]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.161
[0.4.160]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.160
[0.4.159]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.159
[0.4.158]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.158
[0.4.157]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.157
[0.4.155]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.155
[0.4.154]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.154
[0.4.152]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.152
[0.4.151]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.151
[0.4.150]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.150
[0.4.149]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.149
[0.4.148]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.148
[0.4.146]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.146
[0.4.145]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.145
[0.4.140]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.140
[0.4.139]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.139
[0.4.138]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.138
[0.4.137]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.137
[0.4.136]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.136
[0.4.135]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.135
[0.4.134]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.134
[0.4.133]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.133
[0.4.132]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.132
[0.4.131]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.131
[0.4.129]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.129
[0.4.128]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.128
[0.4.127]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.127
[0.4.126]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.126
[0.4.125]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.125
[0.4.121]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.121
[0.4.120]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.120
[0.4.119]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.119
[0.4.118]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.118
[0.4.117]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.117
[0.4.116]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.116
[0.4.115]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.115
[0.4.114]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.114
[0.4.113]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.113
[0.4.112]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.112
[0.4.109]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.109
[0.4.108]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.108
[0.4.106]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.106
[0.4.104]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.104
[0.4.102]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.102
[0.4.101]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.101
[0.4.99]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.99
[0.4.98]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.98
[0.4.97]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.97
[0.4.96]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.96
[0.4.93]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.93
[0.4.92]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.92
[0.4.90]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.90
[0.4.89]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.89
[0.4.88]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.88
[0.4.86]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.86
[0.4.85]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.85
[0.4.84]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.84
[0.4.83]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.83
[0.4.82]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.82
[0.4.81]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.81
[0.4.80]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.80
[0.4.79]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.79
[0.4.78]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.78
[0.4.77]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.77
[0.4.76]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.76
[0.4.75]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.75
[0.4.74]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.74
[0.4.73]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.73
[0.4.72]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.72
[0.4.71]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.71
[0.4.70]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.70
[0.4.69]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.69
[0.4.68]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.68
[0.4.67]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.67
[0.4.66]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.66
[0.4.65]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.65
[0.4.64]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.64
[0.4.63]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.63
[0.4.60]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.60
[0.4.48]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.48
[0.4.26]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.26
[0.4.25]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.25
[0.4.22]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.22
[0.4.16]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.16
[0.4.12]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.12
[0.4.9]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.9
[0.4.7]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.7
[0.4.4]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.4
[0.4.2]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.2
[0.4.1]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.1
[0.4.0]: https://www.npmjs.com/package/aem-eds-kit/v/0.4.0
