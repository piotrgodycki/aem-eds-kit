#!/usr/bin/env node
// The migration benchmark: scan Adobe's public AEM projects and compare each
// component's kind with what a person decided after reading it
// (benchmarks/migrate/*.json). A change to the scan must not lower the score.
// Usage: pnpm run bench:migrate   (needs the network once, to fetch the projects)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const dir = "benchmarks/migrate";
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "ignore" });

/** The project at its pinned commit, fetched once into tmp/ (which git ignores). */
function checkout(bench, file) {
	const target = path.join("tmp", "benchmarks", path.basename(file, ".json"), bench.commit);
	if (existsSync(target)) return target;
	mkdirSync(target, { recursive: true });
	git(target, "init", "--quiet");
	git(target, "fetch", "--quiet", "--depth", "1", bench.repository, bench.commit);
	git(target, "checkout", "--quiet", "FETCH_HEAD");
	return target;
}

function scan(project) {
	const out = execFileSync(
		"pnpm",
		["exec", "tsx", "src/bin/eds.ts", "--json", "migrate", "scan", project],
		{
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			maxBuffer: 64 * 1024 * 1024,
		},
	);
	const events = out
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	return events.find((e) => e.type === "migration-scan").scan;
}

let failed = false;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
	const bench = JSON.parse(readFileSync(path.join(dir, file), "utf-8"));
	const found = scan(checkout(bench, file));
	const kinds = Object.fromEntries(found.components.map((c) => [c.name, c.kind]));
	const names = Object.keys(bench.kinds);
	const misses = names.filter((name) => kinds[name] !== bench.kinds[name]);
	const right = names.length - misses.length;
	console.log(
		`${bench.name}: ${right} of ${names.length} components right (baseline ${bench.baseline})`,
	);
	for (const name of misses)
		console.log(`  ${name}: expected ${bench.kinds[name]}, got ${kinds[name] ?? "nothing"}`);
	if (found.platform !== bench.platform) {
		console.log(`  platform: expected ${bench.platform}, got ${found.platform}`);
		failed = true;
	}
	if (right < bench.baseline) failed = true;
}
if (failed) {
	console.error("\nThe migration benchmark is below its baseline.");
	process.exit(1);
}
