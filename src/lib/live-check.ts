import { openBrowser } from "./preview/visual.js";

/**
 * Opens pages of the live site the way a visitor's phone does, to see whether a
 * release broke something: `eds audit live`.
 */

/** The page is loaded this often, and the middle time is kept: one load alone varies too much to compare. */
const LOADS = 3;
/** A phone on a slow 4G connection, as Lighthouse simulates one. */
const SLOW_4G = {
	offline: false,
	latency: 150,
	downloadThroughput: (1.6 * 1024 * 1024) / 8,
	uploadThroughput: (750 * 1024) / 8,
};
const CPU_SLOWDOWN = 4;

export interface LiveProblem {
	kind: "page" | "block" | "file" | "script";
	detail: string;
}

export interface LivePage {
	path: string;
	/** The HTTP status, or null when the page didn't answer. */
	status: number | null;
	/** How many blocks the page has. */
	blocks: number;
	problems: LiveProblem[];
	/** When the largest element showed, in ms; null when the browser didn't say. */
	lcp: number | null;
}

/** What one load of a page showed. */
export interface PageLoad {
	status: number | null;
	blocks: Array<{ name: string; status: string | null }>;
	/** The site's own files that answered with an error. */
	failedFiles: Array<{ path: string; status: number }>;
	scriptErrors: string[];
	lcp: number | null;
}

/** What is wrong with a page, each thing once. A block whose own file failed is named once, by the block. */
export function pageProblems(load: PageLoad): LiveProblem[] {
	if (load.status === null) return [{ kind: "page", detail: "The page didn't answer" }];
	if (load.status >= 400) return [{ kind: "page", detail: `The page answers with ${load.status}` }];
	const broken = new Set(load.blocks.filter((b) => b.status !== "loaded").map((b) => b.name));
	const files: LiveProblem[] = [];
	for (const f of load.failedFiles) {
		const block = /^\/blocks\/([^/]+)\//.exec(f.path)?.[1];
		if (block) broken.add(block);
		else files.push({ kind: "file", detail: `${f.path} answers with ${f.status}` });
	}
	const problems: LiveProblem[] = [
		...[...broken].map((name) => ({
			kind: "block" as const,
			detail: `The ${name} block doesn't load`,
		})),
		...files,
		...load.scriptErrors.map((e) => ({ kind: "script" as const, detail: e })),
	];
	return problems.filter((p, i) => problems.findIndex((q) => q.detail === p.detail) === i);
}

const middle = (times: number[]): number | null =>
	times.length ? times.sort((a, b) => a - b)[Math.floor(times.length / 2)] : null;

/** Runs in the page before its own scripts, so no paint is missed. */
const WATCH_LCP = `new PerformanceObserver((list) => {
  window.__edsLcp = list.getEntries().at(-1).startTime;
}).observe({ type: 'largest-contentful-paint', buffered: true });`;

const READ_PAGE = `({
  lcp: window.__edsLcp ?? null,
  blocks: [...document.querySelectorAll('.block')].map((b) => ({
    name: b.dataset.blockName || b.classList[0],
    status: b.dataset.blockStatus || null,
  })),
})`;

// biome-ignore lint/suspicious/noExplicitAny: optional dep, no types installed
async function loadOnce(browser: any, url: string): Promise<PageLoad> {
	const context = await browser.newContext({
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
	});
	try {
		const page = await context.newPage();
		const cdp = await context.newCDPSession(page);
		await cdp.send("Network.enable");
		await cdp.send("Network.emulateNetworkConditions", SLOW_4G);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
		await page.addInitScript(WATCH_LCP);

		const { origin } = new URL(url);
		const failedFiles: PageLoad["failedFiles"] = [];
		const scriptErrors: string[] = [];
		page.on("response", (res: { url(): string; status(): number }) => {
			const at = new URL(res.url());
			if (at.origin === origin && res.status() >= 400 && /\.(js|css)$/.test(at.pathname))
				failedFiles.push({ path: at.pathname, status: res.status() });
		});
		page.on("pageerror", (err: Error) => scriptErrors.push(err.message.split("\n")[0]));

		let status: number | null = null;
		try {
			const res = await page.goto(url, { waitUntil: "load", timeout: 45_000 });
			status = res?.status() ?? null;
		} catch {
			return { status, blocks: [], failedFiles, scriptErrors, lcp: null };
		}
		// Blocks load after the page does. A site's own scripts may keep the network busy for good, so the wait has a limit.
		await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
		return { status, failedFiles, scriptErrors, ...(await page.evaluate(READ_PAGE)) };
	} finally {
		await context.close();
	}
}

/** Checks the pages one after another, since loads side by side would slow each other down. */
export async function checkLivePages(origin: string, paths: string[]): Promise<LivePage[]> {
	const browser = await openBrowser();
	try {
		const pages: LivePage[] = [];
		for (const path of paths) {
			const loads: PageLoad[] = [];
			do loads.push(await loadOnce(browser, `${origin}${path}`));
			while (loads.length < LOADS && loads[0].status !== null && loads[0].status < 400);
			// A thing that failed in one load only was the network, not the release.
			const problems = loads
				.map(pageProblems)
				.reduce((kept, next) => kept.filter((p) => next.some((q) => q.detail === p.detail)));
			const times = loads.map((l) => l.lcp).filter((t) => t !== null);
			const lcp = middle(times);
			pages.push({
				path,
				status: loads[0].status,
				blocks: loads[0].blocks.length,
				problems,
				lcp: lcp === null ? null : Math.round(lcp),
			});
		}
		return pages;
	} finally {
		await browser.close();
	}
}

/**
 * The pages to check, the most telling first: the ones asked for, then one per
 * changed block, then the home page.
 */
export function pagesToCheck(
	asked: string[],
	blocks: string[],
	sitePages: Array<{ path: string; blocks: Set<string> }>,
	limit: number,
): string[] {
	const picked = new Set(asked.map((p) => (p.startsWith("/") ? p : `/${p}`)));
	for (const block of blocks) {
		const using = sitePages.filter((p) => p.blocks.has(block));
		if (using.length && !using.some((p) => picked.has(p.path))) picked.add(using[0].path);
	}
	picked.add("/");
	return [...picked].slice(0, limit);
}
