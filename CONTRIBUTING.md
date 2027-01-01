# Contributing to EDSX Kit

Thank you for helping. Bug reports, ideas and pull requests are all welcome, and everything in the repository is in English.

## Report a bug or suggest an idea

[Open an issue](https://github.com/piotrgodycki/edsx-kit/issues/new/choose) and pick a form. A problem with the desktop app goes to [EDSX Studio](https://github.com/piotrgodycki/edsx-studio/issues/new/choose).

Issues are public. Leave out tokens, client names and links to private sites.

## Before you write code

For anything bigger than a small fix, describe it in an issue first and wait for a yes, so you don't build something that won't be merged. Issues labelled [good first issue](https://github.com/piotrgodycki/edsx-kit/labels/good%20first%20issue) are a place to start.

## Run the project

You need Node 22 or newer, pnpm and git. Fork the repository, clone your fork, then:

```bash
pnpm install
pnpm run dev doctor   # run the CLI from source
```

[CODING_STANDARDS.md](CODING_STANDARDS.md) is the map of the code, with the one way to do each recurring job. Read it before you change anything.

## Open a pull request

1. Work on a branch in your fork, named after the issue: `feature/EDS-1` or `bug/EDS-2`.
2. Keep to one issue per pull request, and put `Fixes #` with its number in the description.
3. Update the docs in the same pull request: `CHANGELOG.md` under `[Unreleased]`, `README.md` and the site's `site/docs.html` when a command or a flag changes.
4. Run the checks. The `pre-push` hook runs the docs gate, the test review gate, lint, knip, typecheck and the tests.
5. If you change `tests/`, fill in the Testing part of the template. Tests are reviewed by someone other than their author, and CI fails until both are named. If you have no reviewer, say so and the maintainer will arrange the review.

Code written with an AI agent is fine. Read it before you send it, and be ready to explain it.

The full working rules are in [CLAUDE.md](CLAUDE.md). They apply to people and agents alike.

## License

Your contribution is released under the project's [MIT license](LICENSE).
