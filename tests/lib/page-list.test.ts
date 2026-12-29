import { afterEach, describe, expect, it, vi } from "vitest";
import { aemPages, listPagesScript, siteRoots } from "../../src/lib/aem/page-list.js";
import { pageState } from "../../src/lib/page-list.js";
import { listDaPages, withLiveState } from "../../src/lib/template/da-list.js";
import { sitePathOf } from "../../src/lib/ue/link.js";

const SITE = "/content/my-site";
const mappings = [
	`${SITE}/:/`,
	`${SITE}/en/:/`,
	`${SITE}/es:/es`,
	`${SITE}/es/:/es/`,
	`${SITE}/en/shops/list:/shops.json`,
	`${SITE}/headers:/.helix/headers.json`,
];
const run = (code: string, aem: unknown) =>
	new Function("aem", `return (async () => { ${code} })()`)(aem);

describe("a page's state", () => {
	it("is new, live, or changed when the last change came after publishing", () => {
		expect(pageState("2026-01-02T00:00:00Z", null)).toBe("new");
		expect(pageState(null, "2026-01-02T00:00:00Z")).toBe("live");
		expect(pageState("2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z")).toBe("live");
		expect(pageState("2026-01-02T00:00:00Z", "2026-01-02T00:00:00Z")).toBe("live");
		expect(pageState("2026-01-03T00:00:00Z", "2026-01-02T00:00:00Z")).toBe("changed");
	});
});

describe("a page's path on the site", () => {
	it("is given only when it leads back to the same page in AEM", () => {
		expect(sitePathOf(mappings, `${SITE}/en/quiz`)).toBe("/quiz");
		expect(sitePathOf(mappings, `${SITE}/es`)).toBe("/es");
		expect(sitePathOf(mappings, `${SITE}/es/quiz`)).toBe("/es/quiz");
		// /en and /metadata on the site would be looked for under the en folder.
		expect(sitePathOf(mappings, `${SITE}/en`)).toBeNull();
		expect(sitePathOf(mappings, `${SITE}/metadata`)).toBeNull();
		expect(sitePathOf(mappings, `${SITE}/headers`)).toBeNull();
		expect(sitePathOf(mappings, "/content/other/quiz")).toBeNull();
	});
});

describe("the pages in AEM", () => {
	const page = (authorPath: string, more = {}) => ({
		authorPath,
		title: `Title of ${authorPath}`,
		siteId: "s1",
		...more,
	});
	/** Two pages of results for each site, as the real API gives them with a cursor. */
	const fakeAem = (pages: Array<ReturnType<typeof page>>, status = 200) => {
		const asked: Array<Record<string, unknown>> = [];
		return {
			asked,
			get: async (_path: string, params: Record<string, string>) => {
				asked.push(params);
				if (params.authorPath)
					return {
						status: 200,
						body: { items: pages.filter((p) => p.authorPath === params.authorPath) },
					};
				const all = pages.filter((p) => p.siteId === params.siteId);
				const half = Math.ceil(all.length / 2);
				return params.cursor
					? { status, body: { items: all.slice(half) } }
					: { status: 200, body: { items: all.slice(0, half), cursor: "next" } };
			},
		};
	};

	it("come from the folders paths.json maps, the outer one only", () => {
		expect(siteRoots(mappings)).toEqual([SITE]);
		expect(siteRoots(["/content/a/en/:/", "/content/a/es/:/es/"])).toEqual([
			"/content/a/en",
			"/content/a/es",
		]);
		expect(siteRoots(["/content/a/:/", "/content/dam/a/:/assets/"])).toEqual(["/content/a"]);
		expect(siteRoots(["/content/a/x:/x"])).toEqual([]);
	});

	it("are read to the last one, without what is outside the mapped folders", async () => {
		const aem = fakeAem([
			page(SITE),
			page(`${SITE}/en`, { published: { at: "2026-01-02" } }),
			page(`${SITE}-old/en`),
			page(`${SITE}/en/quiz`, { modified: { at: "2026-01-03", by: "Ann" } }),
		]);
		const answer = await run(listPagesScript([SITE]), aem);
		expect(answer).toEqual({
			status: 200,
			more: false,
			pages: [
				[SITE, `Title of ${SITE}`, null, null, null],
				[`${SITE}/en`, `Title of ${SITE}/en`, null, null, "2026-01-02"],
				[`${SITE}/en/quiz`, `Title of ${SITE}/en/quiz`, "2026-01-03", "Ann", null],
			],
		});
	});

	it("of language copies that are sites of their own are read once each", async () => {
		const aem = fakeAem([
			page("/content/a/en"),
			page("/content/a/es", { siteId: "s2" }),
			page("/content/a/fr"),
		]);
		const answer = await run(
			listPagesScript(["/content/a/en", "/content/a/es", "/content/a/fr"]),
			aem,
		);
		expect(answer.pages.map((p: string[]) => p[0]).sort()).toEqual([
			"/content/a/en",
			"/content/a/es",
			"/content/a/fr",
		]);
	});

	it("are not given in part when AEM refuses midway, and a missing folder is said", async () => {
		expect(await run(listPagesScript([SITE]), fakeAem([page(SITE)], 429))).toEqual({ status: 429 });
		expect(await run(listPagesScript([SITE]), fakeAem([]))).toEqual({ status: 404 });
		const refused = { get: async () => ({ status: 403, body: {} }) };
		expect(await run(listPagesScript([SITE]), refused)).toEqual({ status: 403 });
	});

	it("stop at 2000 and say there are more", async () => {
		let requests = 0;
		const aem = {
			get: async (_path: string, params: Record<string, string>) => {
				if (params.authorPath) return { status: 200, body: { items: [page(SITE)] } };
				requests++;
				return { status: 200, body: { items: [page(`${SITE}/p${requests}`)], cursor: "on" } };
			},
		};
		const answer = await run(listPagesScript([SITE]), aem);
		expect(requests).toBe(40);
		expect(answer).toMatchObject({ status: 200, more: true });
		expect(answer.pages).toHaveLength(40);
	});

	it("get their place in the tree, their site path and the editor's address", () => {
		const listed = aemPages(
			[
				[SITE, "my-site", null, null, null],
				[`${SITE}/en/quiz`, "Quiz", "2026-01-03T00:00:00Z", "Ann", "2026-01-02T00:00:00Z"],
			],
			mappings,
			"author-p1-e2.adobeaemcloud.com",
		);
		expect(listed).toEqual([
			{
				at: "/en/quiz",
				path: "/quiz",
				title: "Quiz",
				state: "changed",
				modified: "2026-01-03T00:00:00Z",
				modifiedBy: "Ann",
				published: "2026-01-02T00:00:00Z",
				editor:
					"https://experience.adobe.com/#/aem/editor/canvas/author-p1-e2.adobeaemcloud.com/content/my-site/en/quiz.html",
			},
		]);
	});

	it("keep their language in the tree when each language is mapped on its own", () => {
		const own = ["/content/a/en/:/", "/content/a/es/:/es/"];
		const at = (p: string) => aemPages([[p, "x", null, null, null]], own, "a")[0]?.at;
		expect(at("/content/a/en/quiz")).toBe("/en/quiz");
		expect(at("/content/a/es/quiz")).toBe("/es/quiz");
	});
});

describe("the pages in DA", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("are read folder by folder and to the end of a long one, pages only", async () => {
		const asked: Array<[string, Record<string, string>]> = [];
		const file = (path: string, ext = "html") => ({
			path,
			name: "x",
			ext,
			lastModified: 1767312000000,
		});
		vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
			asked.push([url, init.headers]);
			if (url.endsWith("/acme/site/blog"))
				return Response.json([file("/acme/site/blog/post.html")]);
			return init.headers["da-continuation-token"]
				? Response.json([file("/acme/site/quiz.html"), file("/acme/site/cup.png", "png")])
				: Response.json(
						[{ path: "/acme/site/blog", name: "blog" }, file("/acme/site/index.html")],
						{
							headers: { "da-continuation-token": "t2" },
						},
					);
		});
		const { pages, more } = await listDaPages("acme", "site", "secret");
		expect(more).toBe(false);
		expect(pages.map((p) => p.at)).toEqual(["/blog/post", "/index", "/quiz"]);
		expect(pages[0]).toMatchObject({
			path: "/blog/post",
			title: null,
			modified: "2026-01-02T00:00:00.000Z",
			editor: "https://da.live/edit#/acme/site/blog/post",
		});
		expect(asked).toHaveLength(3);
		expect(asked.every(([, h]) => h.Authorization === "Bearer secret")).toBe(true);
		expect(asked[1][1]["da-continuation-token"]).toBe("t2");
	});

	it("are all read from many folders, up to 2000", async () => {
		const names = (count: number) => Array.from({ length: count }, (_, i) => `f${i}`);
		let each = 1;
		vi.stubGlobal("fetch", async (url: string) => {
			const at = url.replace("https://admin.da.live/list", "");
			return Response.json(
				at === "/acme/site"
					? names(20).map((name) => ({ path: `${at}/${name}`, name }))
					: names(each).map((name) => ({ path: `${at}/${name}.html`, name, ext: "html" })),
			);
		});
		expect(await listDaPages("acme", "site")).toMatchObject({ more: false, pages: { length: 20 } });
		each = 101;
		expect(await listDaPages("acme", "site")).toMatchObject({
			more: true,
			pages: { length: 2000 },
		});
	});

	it("say there are more when it stops with folders left to read", async () => {
		vi.stubGlobal("fetch", async (url: string) => {
			const at = url.replace("https://admin.da.live/list", "");
			const file = (_: unknown, i: number) => ({
				path: `${at}/p${i}.html`,
				name: "p",
				ext: "html",
			});
			return Response.json([
				{ path: `${at}/deep`, name: "deep" },
				...Array.from({ length: 2000 }, file),
			]);
		});
		expect(await listDaPages("acme", "site")).toMatchObject({
			more: true,
			pages: { length: 2000 },
		});
	});

	it("say what to do when DA refuses, and give no part of a list", async () => {
		const answer = (status: number) =>
			vi.stubGlobal("fetch", async () => new Response("[]", { status }));
		for (const status of [401, 403]) {
			answer(status);
			await expect(listDaPages("acme", "site")).rejects.toThrow(/DA_TOKEN/);
		}
		answer(429);
		await expect(listDaPages("acme", "site")).rejects.toThrow(/429/);
	});

	it("are live, changed or new by the live site, and unknown when it won't say", async () => {
		const answers: Record<string, Response> = {
			"/live": new Response(null, {
				headers: { "last-modified": "Sat, 03 Jan 2026 00:00:00 GMT" },
			}),
			"/changed": new Response(null, {
				headers: { "last-modified": "Thu, 01 Jan 2026 00:00:00 GMT" },
			}),
			"/new": new Response(null, { status: 404 }),
			"/closed": new Response(null, { status: 401 }),
		};
		vi.stubGlobal("fetch", async (url: string) => {
			const at = /^https:\/\/live(\/.+)\.plain\.html$/.exec(url)?.[1] ?? "";
			if (!answers[at]) throw new TypeError("fetch failed");
			return answers[at];
		});
		const page = (at: string) => ({
			at,
			path: at,
			title: null,
			state: null,
			modified: "2026-01-02T00:00:00.000Z",
			modifiedBy: null,
			published: null,
			editor: "",
		});
		const listed = await withLiveState(
			[...Object.keys(answers), "/offline"].map(page),
			"https://live",
		);
		expect(listed.map((p) => [p.at, p.state])).toEqual([
			["/live", "live"],
			["/changed", "changed"],
			["/new", "new"],
			["/closed", null],
			["/offline", null],
		]);
		expect(listed[0].published).toBe("2026-01-03T00:00:00.000Z");
	});
});
