#!/usr/bin/env node
// Build site/changelog.html from CHANGELOG.md, so the site's changelog can't
// drift from the repo's, and stamp package.json's version into index.html.
// Run by the Pages workflow before upload; run it by hand
// (`node scripts/site-changelog.mjs`; it also rebuilds site/search-index.js) to preview. The nav and footer are copied
// from site/docs.html, so every page keeps the same navigation.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "https://github.com/piotrgodycki/aem-eds-kit";
const SITE = "https://piotrgodycki.github.io/aem-eds-kit";

const md = readFileSync(path.join(root, "CHANGELOG.md"), "utf-8");
const docs = readFileSync(path.join(root, "site", "docs.html"), "utf-8");
const nav = docs.match(/<nav class="nav">[\s\S]*?<\/nav>/)?.[0];
const footer = docs.match(/<footer[\s\S]*?<\/footer>/)?.[0];
if (!nav || !footer) throw new Error("site/docs.html has no nav/footer to reuse");

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Reference-style link definitions at the bottom: `[0.4.3]: https://…`.
const refs = new Map();
for (const m of md.matchAll(/^\[([^\]]+)\]:\s*(\S+)\s*$/gm)) refs.set(m[1], m[2]);

/** Inline markdown: `code`, **bold**, [text](url), EDS-NNN issue links. */
function inline(text) {
	// Code spans first, as placeholders, so **bold** may wrap them.
	const codes = [];
	const t = text.replace(/`([^`]+)`/g, (_m, c) => {
		codes.push(`<code>${esc(c)}</code>`);
		return `\u0000${codes.length - 1}\u0000`;
	});
	return esc(t)
		.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
		.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
		.replace(
			/\b(EDS-0*(\d+))\b/g,
			(_m, key, n) => `<a href="${REPO}/issues/${Number(n)}">${key}</a>`,
		)
		.replace(/\u0000(\d+)\u0000/g, (_m, i) => codes[Number(i)]);
}

const slug = (v) =>
	v.toLowerCase() === "unreleased" ? "unreleased" : `v${v.replace(/[^0-9a-z]+/gi, "-")}`;

// Walk the file: intro paragraphs, then `## [version] - date`, `### Section`, `- item` (+ indented continuation).
const intro = [];
const releases = [];
let list = null;
let para = [];
const flushList = () => {
	if (list)
		releases
			.at(-1)
			.body.push(
				`      <ul>\n${list.map((li) => `        <li>${inline(li)}</li>`).join("\n")}\n      </ul>`,
			);
	list = null;
};
const flushPara = () => {
	if (para.length) (releases.at(-1)?.body ?? intro).push(`<p>${inline(para.join(" "))}</p>`);
	para = [];
};
for (const raw of md.split("\n")) {
	const line = raw.replace(/\s+$/, "");
	if (/^\[[^\]]+\]:\s*\S+$/.test(line)) continue; // link definitions
	if (/^# /.test(line)) continue;
	const ver = line.match(/^## \[([^\]]+)\](?:\s*-\s*(\S+))?/);
	if (ver) {
		flushList();
		flushPara();
		releases.push({ version: ver[1], date: ver[2], body: [] });
		continue;
	}
	const sec = line.match(/^### (.+)/);
	if (sec) {
		flushList();
		flushPara();
		releases.at(-1).body.push(`      <h3>${esc(sec[1])}</h3>`);
		continue;
	}
	const item = line.match(/^- (.*)/);
	if (item) {
		flushPara();
		list ??= [];
		list.push(item[1]);
		continue;
	}
	if (/^\s{2,}\S/.test(line) && list) {
		list[list.length - 1] += ` ${line.trim()}`;
		continue;
	}
	if (!line.trim()) {
		flushList();
		flushPara();
		continue;
	}
	flushList();
	para.push(line.trim());
}
flushList();
flushPara();

const isUnreleased = (release) => release.version.toLowerCase() === "unreleased";

function releaseHtml(release) {
	const { version, date, body } = release;
	const label = isUnreleased(release) ? "Unreleased" : `v${esc(version)}`;
	const url = refs.get(version);
	const note = isUnreleased(release) ? "on main, not yet on npm" : date;
	return [
		`    <section class="cl-version" id="${slug(version)}">`,
		`      <h2>${url ? `<a href="${url}">${label}</a>` : label}${note ? ` <span class="cl-date">${esc(note)}</span>` : ""}</h2>`,
		...body,
		"    </section>",
	].join("\n");
}

// Releases by month, newest first. The first versions have no date and stay
// with the oldest month.
const months = [];
for (const release of releases.filter((r) => !isUnreleased(r))) {
	const month = release.date?.match(/^\d{4}-\d{2}/)?.[0] ?? months.at(-1)?.month;
	if (months.at(-1)?.month !== month) months.push({ month, releases: [] });
	months.at(-1).releases.push(release);
}

function foldedMonthHtml({ month, releases: inMonth }) {
	const name = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	});
	const newest = `v${inMonth[0].version}`;
	const oldest = `v${inMonth.at(-1).version}`;
	const summary =
		inMonth.length === 1 ? newest : `${inMonth.length} releases, ${oldest} to ${newest}`;
	return `    <details class="cl-month">
      <summary><span class="cl-month-name">${name}</span> <span class="cl-date">${esc(summary)}</span></summary>
${inMonth.map(releaseHtml).join("\n")}
    </details>`;
}

// Right after a release Unreleased is empty, so it shows only with entries.
const unreleased = releases.filter((r) => isUnreleased(r) && r.body.length);
const [newestMonth, ...olderMonths] = months;
const content = [
	...[...unreleased, ...newestMonth.releases].map(releaseHtml),
	...olderMonths.map(foldedMonthHtml),
].join("\n");

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Changelog - aem-eds-kit</title>
  <meta name="description" content="Every change to aem-eds-kit, the CLI for AEM Edge Delivery Services: new features, fixes and the issues they closed.">
  <meta name="author" content="Piotr Godycki">
  <link rel="canonical" href="${SITE}/changelog.html">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="aem-eds-kit">
  <meta property="og:url" content="${SITE}/changelog.html">
  <meta property="og:title" content="aem-eds-kit changelog">
  <meta property="og:description" content="Every change to aem-eds-kit: new features, fixes and the issues they closed.">
  <meta property="og:image" content="${SITE}/og-image.png">
  <meta name="theme-color" content="#0D0D0C">
  <link rel="icon" href="favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <!-- Generated from CHANGELOG.md by scripts/site-changelog.mjs - edit CHANGELOG.md, not this file. -->
  ${nav}

  <article class="guide changelog">
    <p class="crumbs"><a href="index.html">aem-eds-kit</a> / Changelog</p>
    <span class="eyebrow">Changelog</span>
    <h1>What changed, <span class="grad">release by release</span></h1>
    ${intro.map((p) => p.replace("<p>", '<p class="lead">')).join("\n    ")}
    <p>Each fix links to its issue; the issue links to the pull request that closed it. Source: <a href="${REPO}/blob/main/CHANGELOG.md" style="color:var(--accent)">CHANGELOG.md</a>.</p>

${content}
  </article>

  ${footer}
  <script src="analytics.js" defer></script>
  <script src="nav.js" defer></script>
  <script>
    // Not every browser opens a closed <details> for a link to a version inside it.
    function openLinkedMonth() {
      const version = document.getElementById(location.hash.slice(1));
      const month = version?.closest(".cl-month");
      if (!month || month.open) return;
      month.open = true;
      // Scroll once the web fonts are in, since they change the height of the text above.
      document.fonts.ready.then(() => version.scrollIntoView());
    }
    addEventListener("hashchange", openLinkedMonth);
    openLinkedMonth();
  </script>
</body>
</html>
`;
writeFileSync(path.join(root, "site", "changelog.html"), html);
console.log(`site/changelog.html: ${releases.length} versions`);

// Keep the home page's structured-data version in step with package.json.
const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8"));
const indexFile = path.join(root, "site", "index.html");
const index = readFileSync(indexFile, "utf-8");
writeFileSync(
	indexFile,
	index.replace(/"softwareVersion": "[^"]*"/, `"softwareVersion": "${version}"`),
);

// The search overlay index (site/search-index.js) follows the same pages.
await import("./site-search-index.mjs");
