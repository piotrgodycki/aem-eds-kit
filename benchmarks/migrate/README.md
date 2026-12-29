# The migration benchmark

`pnpm run bench:migrate` scans Adobe's public AEM projects and compares the result with what a person decided after reading each component. It is how a change to the migration is measured: the score may go up, never down.

The projects: WKND (AEM as a Cloud Service, Core Components), We.Retail (AEM 6.5, with AEM's own commerce and Communities) and Venia (commerce through CIF).

Each `*.json` here is one project:

- `repository` and `commit`: the project, pinned. It is fetched once into `tmp/benchmarks/`.
- `platform`: `cloud` or `6.5`.
- `kinds`: for every component, the kind a person gave it (`none`, `standard`, `agent` or `decision`). Where the scan disagrees, the run lists it.
- `baseline`: how many components the scan gets right today. Raise it in the pull request that improves the score.

The kinds were checked once by a second reviewer who rated all 141 components without seeing the scan. Where that review was right, the kind here follows it.

The benchmark compares kinds only. The counts of pages, policies and styles, and which components are in use, are covered by the tests.

The benchmark needs the network, so it is not part of the tests or the pre-push hook. Run it before a pull request that changes `src/lib/migrate/`.

The kinds here are answers, so they are not changed in the same pull request as `src/lib/migrate/` (the test review gate fails it). A new project is labelled before the scan is run on it, by someone other than the author of the scan.

Only public projects belong here. A client's project is never added.
