# Coding Standards

Two parts. **How the code is laid out** is the map: read it before you add or change code, and copy the file it names. **The retro log** below it is the list of things an agent got wrong here, each turned into a rule.

## How the code is laid out

| Where | What lives there |
|---|---|
| `src/bin/eds.ts` | Every command and flag, and nothing else. Each action imports its command only when it runs, inside `withEvents`. |
| `src/commands/` | The CLI's side of a command: read the flags, call `src/lib`, print. One file per command group, `block/` for `eds block …`. |
| `src/lib/` | The logic, with no knowledge of flags. This is what the tests call. |
| `src/types/` | Types several modules share (`AgentType`, `AgentInfo`). A type that belongs to one schema lives beside it in `src/lib/schemas.ts`. |
| `tests/lib/`, `tests/commands/` | Tests, named after the file they cover. |

The pair to copy for a new command is `src/commands/change.ts` with `src/lib/change.ts`: a thin command over a library that checks what comes from outside.

### One way to do each job

| Job | How | Where |
|---|---|---|
| Stop with an error | `return fail("…")`. It logs and sets the exit code. Never `process.exit`: output still being written would be cut off. | `src/lib/command.ts` |
| Find the project | `const root = requireProject(); if (!root) return;` | `src/lib/command.ts` |
| Say something to a person | `logger`, which writes to stderr. stdout is for data only. | `src/lib/logger.ts` |
| Say something to a tool (`--json`) | `events.emit({ type: … })`, with the event's shape added to the `EdsEvent` union. Every `type` is used once. | `src/lib/events.ts` |
| Read settings | `loadConfig(root)`: checked, the global config with the project's on top. | `src/lib/config.ts` |
| Read or save `.edsrc.json` as written | `readProjectConfig`, `saveProjectConfig`, for the keys the schema does not hold (`pageMeta`, `events`). | `src/lib/config.ts` |
| Run a program | Resolve it with `onPath("git")` first, so a file planted in the project is never run. | `src/lib/on-path.ts` |
| Run git | `git(root, args)` when a failure means "no answer", `gitIn(root)` when it must throw. The cause of a failure is `lastLine(error)`. | `src/lib/git.ts`, `src/lib/draft-branch.ts` |
| Start a process an agent steers | Give it `withoutTokens()` as its environment. | `src/lib/agents/env.ts` |
| Use a name from outside in a path | Check it first: `kebabCaseRegex` for a block, `CHANGE_ID` for a change, `badBranchName` for a branch. | `src/lib/schemas.ts`, `src/lib/change.ts`, `src/lib/draft-branch.ts` |
| Use Playwright, pngjs or pixelmatch | `loadOptional`, `loadImageLibs`: they are not dependencies, the project may have them. | `src/lib/optional-dep.ts` |

If the job you have is in this table, use what it names. If you find a second way in the code, it is a leftover: move it over in your change.

### Words that mean two things

| Word | It can mean |
|---|---|
| events | `src/lib/events.ts` is the `--json` stream. `custom-events.ts`, `event-shape.ts`, `track-events.ts` and `events` in `.edsrc.json` are analytics events. |
| sandbox | `src/lib/sandbox/` and `eds sandbox` are throwaway GitHub repositories. `src/lib/agents/os-sandbox.ts` isolates an agent's process. |
| auth | `src/lib/sandbox/auth.ts` keeps the GitHub token. `src/lib/scrape/auth.ts` keeps browser sessions. |
| preview | `src/commands/preview.ts` calls the Admin API. `src/commands/block/preview.ts` and `src/lib/preview/` are the local server. `previewUrl` is the address on aem.page. |
| schema | `src/lib/schemas.ts` holds zod schemas. `src/lib/schema/` writes schema.org JSON-LD. |
| figma | `src/lib/figma/` also holds what every design source shares (`prompt-builder.ts`, `design-source.ts`, `breakpoints.ts`). |

### Adding a command

1. The logic goes in `src/lib/<name>.ts`, with a test in `tests/lib/<name>.test.ts`.
2. The command goes in `src/commands/<name>.ts`: `requireProject`, call the library, `fail` on a problem, `logger` for people, `events.emit` for tools.
3. Register it in `src/bin/eds.ts` inside `withEvents`, importing the command in the action.
4. A new event gets its shape in `src/lib/events.ts`.
5. Docs in the same pull request: `CHANGELOG.md`, `README.md`, `site/docs.html`.
6. Someone other than the author reviews the tests (see the first entry of the log).

---

## The retro log

A living log of **every meaningful thing the agent got wrong** on this project,
distilled into rules so the same mistake isn't repeated. A rule that is replaced
is deleted, not labelled.

Method (Matt Pocock's "retro"): after a working session, look back over the
conversation for the moments where the **user had to correct course**: a
rejected tool call, a "no, do it this way", a one-line answer that bypassed the
agent's plan. For each, write one concise, generalizable rule. No fluff, no
rules for things the agent already did right.

> New entries go at the top. Date each one. Keep rules short and testable.

---

## 2026-12-29

### Whoever writes a test does not judge it

A second model read the tests and broke the code under them: the agent's deny list, its sandbox and its token stripping could each be removed with every test still green. The migration benchmark scored 100% on answers that changed in the same commit as the scan rules that satisfy them. A model that writes a test and then reads it sees what it meant, not what it checks.

Tests are reviewed by a different model, or a person, than the one that wrote them. The reviewer breaks the code in at least one place per changed module and confirms a test fails. The pull request's Testing section names both and the place that was broken (`Tests written by`, `Tests reviewed by`, `Broken on purpose`). A benchmark's expected answers change in a pull request of their own, never with the code they measure. `scripts/check-test-review.mjs` checks both, in CI and (the benchmark part) in the pre-push hook.

## 2026-12-17

### Checks run before the push, CI only confirms them

The user asked to run less in GitHub Actions and more locally. `.githooks/pre-push` runs the docs gate, the test review gate, lint, knip, typecheck and the tests. CI on a pull request runs one job, `ubuntu-latest · Node 22` (the check main requires, so keep that name). Node 24, Windows and macOS run weekly. Don't add a job to every pull request when a weekly run or the hook can catch the same thing.

## 2026-11-14

### No em dashes

Nothing we write uses an em dash: CLI messages, docs, the site, comments, commits. A colon, comma or full stop reads better. `pnpm run lint` runs `scripts/no-em-dash.mjs`, which fails on one.

## 2026-11-12

### No dead code, short comments, written for the next developer

Every change removes what it makes unused (functions, files, styles, flags, dependencies) instead of leaving it behind; replacing the hero's 3D scene meant deleting its CSS, not keeping it "just in case". Comments explain *why* in a sentence or two and are dropped when they only repeat the code. Write for someone joining tomorrow: plain names, small functions, no clever tricks. CI runs `pnpm run knip`, which fails on unused files, exports and dependencies; export only what another file imports.

## 2026-11-05

### Every change updates the docs: site, README (npm page), changelog
**What changed:** The user asked that every change also update the site, the
README and the npm README, without being reminded each time.

**Rule:** In the same PR as the change, update `CHANGELOG.md` (the site's
changelog page is generated from it), `README.md` (it is also the npm page, which
refreshes on the next publish) and the site pages the change touches
(`site/docs.html` for commands and flags, `site/index.html`, the guides). Re-run
`node scripts/site-changelog.mjs`, and re-record screenshots or illustrations that
no longer match. CI enforces the mechanical part (`scripts/check-docs.mjs`); the
PR template's checklist covers the rest.

---

## 2026-10-19

### Track every bug as an issue, fix it through its own PR
**What changed:** The user asked to open issues/PRs for the bugs found and close
them by merging, so it's visible which bugs were fixed. Branches are named
`feature/EDS-001` / `bug/EDS-002`.

**Rule:** For each bug or feature, open a GitHub issue titled `EDS-NNN: …`
(label `bug` or `enhancement`; keep `EDS-NNN` equal to the issue number). Work on
`bug/EDS-NNN` or `feature/EDS-NNN`, open a PR whose body says `Fixes #NNN`, and
merge it (merge commit) once CI is green, so the issue closes with a link to the
fix. Bugs found but not fixed stay as open issues.

### Test the whole screen, not one block
**What went wrong:** One-block tests passed while a full-page scrape couldn't
even start the agent (146 KB prompt as one argv, E2BIG), and `block check`
passed blocks that rendered "h1" as the headline.

**Rule:** Before calling a design-source change done, run the full example page
(`site/example/`, 11 blocks) through `from-design` with a real agent, render the
blocks and look at the screenshots, not just the exit codes.

---

## 2026-10-14

### Resolve optional peer deps from the user's project, not just the bundle
**What went wrong:** The headless-Chromium scraper imported `playwright` relative
to the (often globally-installed) CLI bundle, so a Playwright the user had
installed in **their own project** (`npm i -D playwright`) wasn't found: the CLI
reported "Playwright not installed" even though it was. (Reported by the user:
"mam zainstalowane co trzeba" + the not-found error.)

**Rule:** A globally-installed CLI resolves bare `import()`/`require()` against
**its own** `node_modules`, not the user's cwd. For optional deps the user installs
in their project, also resolve from `process.cwd()` / the project root (via
`createRequire(pathToFileURL(...)).resolve(id, { paths })`, then dynamic-import the
resolved file URL) before declaring the dependency missing.

### Commit new files promptly: this repo resets the working tree
**What went wrong:** `CODING_STANDARDS.md` was created but left **untracked**
across several turns. Between turns, repo automation ran `git pull` (fast-forward)
and reset/cleaned the working tree, which **deleted the untracked file**: it was
never in history, so it was simply gone and had to be recreated from memory.

**Rule:** On this repo, assume the working tree can be reset between turns
(automation runs pulls, version-bump hooks, and likely `git clean`/`reset`). Any
deliverable file must be **committed in the same turn it's created**: never leave
new work untracked "to commit later". A fast-forward pull won't normally delete
untracked files, so when one disappears, suspect an automated clean/reset, not the
pull itself.

### Expect an auto version bump in the commit hook
**What went wrong:** Committing bumped `package.json` to `0.4.29` on its own
(`eds: auto-bumped version to 0.4.29` from a `.githooks` pre-commit hook), which
wasn't anticipated in the staged diff.

**Rule:** A `.githooks` pre-commit hook auto-bumps the version. Don't hand-edit the
version, and expect `package.json` to change in the commit even if you didn't stage
a version change. Verify the final commit contents rather than assuming the staged
diff is exactly what lands.

**Since EDS-109:** that bumped version is what gets released. When the merge reaches
`main`, the Publish workflow publishes it, moves the CHANGELOG's Unreleased under
it (`scripts/changelog-release.mjs`), regenerates the site's changelog, tags it and
creates the GitHub release. So keep writing changelog entries under Unreleased.

## 2026-10-13

### Small UI tweaks: check the obvious CSS quirk before over-diagnosing
**What went wrong:** For "popraw to na /docs" (a terse request with a screenshot
of the EDS logo), the agent ran a long investigation (many greps/reads) and then
posed an elaborate 3-option question with ASCII previews. The real ask was
trivial: remove an unneeded horizontal scrollbar (`overflow-x: auto` on
`.ansi-art`). The user bypassed all options with a one-liner: "ten scroll nie
jest potrzebny".

**Rule:** For small visible-UI tweaks, inspect the actual rendered element for
obvious quirks first, stray scrollbars (`overflow`), clipping, spacing, before
deep code archaeology. Keep clarifying questions to one short, concrete option
set; don't build elaborate multi-branch questions for what is usually a
one-line fix.

### State assumptions explicitly when you can't ask
**What went wrong:** In goal/stop-hook mode (can't pause to ask), the agent
changed `.term-art` to a gradient + solid blocks based on a best-guess reading of
"popraw to w terminalu na www". It landed, but the reasoning was uncertain.

**Rule:** When you genuinely cannot ask, make the **smallest reversible** change
that matches the most likely intent, and say the assumption out loud in the
summary so the user can correct it in one step.

### Keep the lockfile in sync when adding deps
**What went wrong:** `package.json` declared `pixelmatch`, `playwright`, `pngjs`
(visual-regression tooling) but the lockfile was never updated, so CI's
install failed.

**Rule:** Any change to `dependencies`/`devDependencies` in `package.json` must
be accompanied by a `pnpm-lock.yaml` update (`pnpm install`) in the same
commit. Verify with `pnpm install --frozen-lockfile`.
