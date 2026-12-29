import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cdnFiles } from "../../src/lib/cdn.js";
import { readCdnConfig } from "../../src/lib/cdn-config.js";

let root: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "eds-cdn-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function put(file: string, text: string, base = root) {
	const full = path.join(base, file);
	await mkdir(path.dirname(full), { recursive: true });
	await writeFile(full, text);
}

const RULES = `kind: "CDN"
version: "1"
data:
  redirects:
    rules:
      - name: apex
        when: { reqProperty: domain, equals: acme.com }
        action: { type: redirect, status: 302, location: https://www.acme.com/ }
      - name: shop
        when: { reqProperty: path, equals: /shop }
        action:
          type: redirect
          location: { reqProperty: path, transform: [{ op: tolower }] }
  originSelectors:
    rules:
      - name: api
        when: { reqProperty: originalPath, like: "/api/*" }
        action: { type: selectOrigin, originName: api, skipCache: true }
      - name: eds
        when:
          allOf:
            - { reqProperty: tier, equals: publish }
            - anyOf:
                - { reqProperty: domain, in: [www.acme.com, acme.com] }
                - { reqHeader: x-preview, exists: false }
        action: { type: selectOrigin, originName: aem-live }
    origins:
      - { name: api, domain: api.acme.com }
      - { name: aem-live, domain: main--site--acme.aem.live }
  trafficFilters:
    rules:
      - name: admin
        when: { reqProperty: path, like: "/admin/*" }
        action: block
      - name: limit
        when: { reqProperty: path, matches: "^/search" }
        rateLimit: { limit: 60, penalty: 120, groupBy: [{ reqProperty: clientIp }] }
        action: { type: block, status: 429 }
      - name: waf
        when: "*"
        action: { type: block, wafFlags: [SQLI, XSS] }
  requestTransformations:
    rules:
      - name: preview
        when: { reqHeader: x-api-key, equals: letmein }
        actions:
          - { type: set, reqHeader: Authorization, value: Bearer abc }
          - { type: unset, queryParam: utm_source }
  responseTransformations:
    rules:
      - name: hsts
        when: "*"
        actions:
          - { type: set, respHeader: Strict-Transport-Security, value: max-age=31536000 }
`;

describe("readCdnConfig", () => {
	it("says what each rule does, with its file and line", async () => {
		await put("config/cdn.yaml", RULES);
		const c = await readCdnConfig(root);
		expect(c.files).toEqual(["config/cdn.yaml"]);
		expect(c.origin).toBe("main--site--acme.aem.live");
		expect(c.problems).toEqual([]);
		expect(c.redirects).toEqual([
			{
				name: "apex",
				when: "domain is acme.com",
				does: "302 to https://www.acme.com/",
				file: "config/cdn.yaml",
				line: 6,
			},
			{
				name: "shop",
				when: "/shop",
				does: "301 to the path, rewritten",
				file: "config/cdn.yaml",
				line: 9,
			},
		]);
		expect(c.origins.map((r) => [r.when, r.does])).toEqual([
			["/api/*", "api.acme.com, not cached"],
			[
				"tier is publish and (domain is one of www.acme.com, acme.com or request header x-preview is missing)",
				"main--site--acme.aem.live",
			],
		]);
		expect(c.traffic.map((r) => [r.when, r.does])).toEqual([
			["/admin/*", "block"],
			[
				"path matches ^/search",
				"block with 429 over 60 requests a second per clientIp, for 120 seconds",
			],
			["every request", "block SQLI, XSS"],
		]);
	});

	it("never shows a value that may be a secret", async () => {
		await put("config/cdn.yaml", RULES);
		const c = await readCdnConfig(root);
		expect(c.changes.map((r) => [r.when, r.does])).toEqual([
			[
				"request header x-api-key is (hidden)",
				"set request header Authorization to (hidden), remove query parameter utm_source",
			],
			["every request", "set response header Strict-Transport-Security to max-age=31536000"],
		]);
		expect(JSON.stringify(c)).not.toMatch(/letmein|Bearer/);
	});

	it("names the environments a file is limited to, in either spelling", async () => {
		const rule = `data:\n  trafficFilters:\n    rules:\n      - { name: a, when: "*", action: log }\n`;
		await put("config/dev.yaml", `kind: CDN\nmetadata:\n  envTypes: [dev]\n${rule}`);
		await put("config/prod.yaml", `kind: CDN\nmetadata:\n  envType: [stage, prod]\n${rule}`);
		await put("config/ribbon.yaml", `kind: CDN\n${rule}`);
		const { traffic } = await readCdnConfig(root);
		expect(traffic.map((r) => r.env)).toEqual([["dev"], ["stage", "prod"], undefined]);
	});

	it("reads only CDN files, and reports one it can't read", async () => {
		await put("config/logs.yaml", "kind: LogForwarding\ndata: {}\n");
		await put("node_modules/x/cdn.yaml", RULES);
		await put("target/cdn.yaml", RULES);
		await put("config/broken.yaml", "kind: CDN\ndata: [unclosed\n");
		const c = await readCdnConfig(root);
		expect(c.files).toEqual([]);
		expect(c.redirects).toEqual([]);
		expect(c.problems).toEqual([
			{ file: "config/broken.yaml", message: "Not valid YAML, line 3." },
		]);
	});

	it("hides what a header, cookie, parameter or address may keep secret, whatever its name", async () => {
		const secret = "hunter2";
		const set = (target: string) => `{ type: set, ${target}, value: ${secret} }`;
		await put(
			"a.yaml",
			`kind: CDN
data:
  requestTransformations:
    rules:
      - name: set
        when: { reqCookie: session, equals: ${secret} }
        actions: [${["reqHeader: x-a", "queryParam: q", "reqCookie: c", "var: v"].map(set).join(", ")}]
  responseTransformations:
    rules:
      - { name: out, when: "*", actions: [${["respCookie: c", "respHeader: x-token"].map(set).join(", ")}] }
  redirects:
    rules:
      - { name: r, when: "*", action: { location: "https://u:${secret}@a.com/?utm=1&token=${secret}" } }
`,
		);
		await put("b.yaml", `kind: CDN\ndata:\n  value: *${secret}\n`);
		const c = await readCdnConfig(root);
		expect(c.changes[0].does).toBe(
			"set request header x-a to (hidden), set query parameter q to (hidden), set request cookie c to (hidden), set variable v to (hidden)",
		);
		expect(c.redirects[0].does).toBe("301 to https://a.com/?…");
		expect(c.problems.map((p) => p.file)).toEqual(["b.yaml"]);
		expect(JSON.stringify(c)).not.toContain(secret);
	});

	it("cuts passwords and queries out of every address it shows", async () => {
		const at = "u:hunter2@";
		await put(
			"cdn.yaml",
			`kind: CDN
data:
  redirects:
    rules:
${[`//${at}a.com/x`, `https://u:p@hunter2@a.com`, `https://a.com/go/https://${at}b.com`, "https://a.com/#hunter2\\L"].map((l) => `      - { name: r, when: "*", action: { location: "${l}" } }`).join("\n")}
      - { name: q, when: { reqProperty: queryString, like: "a=hunter2" }, action: { location: /a } }
      - { name: u, when: { reqProperty: url, like: "/a?t=hunter2" }, action: { location: /a } }
      - { name: m, when: { reqProperty: path, matches: "^/(a|b)?/c" }, action: { location: /a } }
  originSelectors:
    rules:
      - { name: o, when: "*", action: { type: selectOrigin, originName: o } }
    origins: [{ name: o, domain: "${at}main--site--acme.aem.live" }]
  responseTransformations:
    rules:
      - name: h
        when: "*"
        actions:
          - { type: set, respHeader: Refresh, value: "0; url=https://${at}a.com" }
          - { type: set, respHeader: Set-Cookie, value: hunter2 }
`,
		);
		await put("cdn/fastly/push-invalidation.example.json", `{"host":"${at}x"}`);
		const c = await readCdnConfig(root);
		expect(JSON.stringify(c)).not.toContain("hunter2");
		expect(c.redirects.slice(0, 4).map((r) => r.does)).toEqual([
			"301 to //a.com/x",
			"301 to https://a.com",
			"301 to https://a.com/go/https://b.com",
			"301 to https://a.com/?…",
		]);
		expect(c.redirects.slice(4).map((r) => r.when)).toEqual([
			"queryString is like (hidden)",
			"/a?…",
			"path matches ^/(a|b)?/c",
		]);
		expect(c.origin).toBe("main--site--acme.aem.live");
		expect(c.setups).toEqual([{ type: "fastly", host: null }]);
	});

	it("takes control characters out, and says nothing of other broken YAML", async () => {
		await put(
			"cdn.yaml",
			'kind: CDN\ndata: { redirects: { rules: [{ name: "a\\e[31mb", when: "*", action: { location: /x } }] } }\n',
		);
		await put("template.yaml", "kind: Other # not CDN\nfoo: [unclosed\n");
		const c = await readCdnConfig(root);
		expect(c.redirects[0].name).toBe("a[31mb");
		expect(c.problems).toEqual([]);
	});

	it("words the rarer rules", async () => {
		await put(
			"cdn.yml",
			`kind: CDN
metadata: { envTypes: dev }
data:
  originSelectors:
    rules:
      - { name: s, when: { reqHeader: x-a, exists: true }, action: { type: selectAemOrigin, originName: static } }
  trafficFilters:
    rules:
      - { name: l, when: "*", rateLimit: { limit: 100, count: fetches }, action: block }
  requestTransformations:
    rules:
      - { name: t, when: "*", actions: [{ type: transform, reqProperty: path, op: tolower }] }
`,
		);
		const c = await readCdnConfig(root);
		expect(c.origins[0]).toMatchObject({
			when: "request header x-a is present",
			does: "AEM static",
			env: ["dev"],
		});
		expect(c.traffic[0].does).toBe(
			"block over 100 requests to the origin a second, for 300 seconds",
		);
		expect(c.changes[0].does).toBe("rewrite path");
	});

	it("follows YAML aliases, also one that points at itself", async () => {
		await put(
			"cdn.yaml",
			`kind: CDN
rule: &r { name: a, when: &w { allOf: [*w, *w, *w, *w, *w, *w] }, action: block }
data:
  trafficFilters: &t
    rules:
      - *r
      - { name: b, when: "*", action: { toString: 1 } }
`,
		);
		const { traffic, problems } = await readCdnConfig(root);
		expect(problems).toEqual([]);
		expect(traffic.map((r) => [r.name, r.line])).toEqual([
			["a", 6],
			["b", 7],
		]);
		await put(
			"cdn.yaml",
			`kind: CDN\nx: &d { trafficFilters: { rules: [{ name: c, when: "*" }] } }\ndata: *d\n`,
		);
		expect((await readCdnConfig(root)).traffic.map((r) => r.does)).toEqual(["log"]);
	});

	it("goes by the file's own kind, and leaves big files alone", async () => {
		await put("other.yaml", "kind: Other\nfoo:\n  kind: CDN\n");
		await put("text.yaml", "kind: ConfigMap\nfile: |\n  kind: CDN\n");
		await put("big.yaml", `${RULES}# ${"x".repeat(1_000_000)}\n`);
		await put("dist/cdn.yaml", RULES);
		await put(".cache/cdn.yaml", RULES);
		await put("flow.yaml", "{ kind: CDN, data: {} }");
		const c = await readCdnConfig(root);
		expect(c.files).toEqual(["flow.yaml"]);
		expect(c.problems).toEqual([]);
	});

	it("doesn't follow a link out of the folder", async () => {
		const outside = await mkdtemp(path.join(tmpdir(), "eds-cdn-out-"));
		await put("cdn.yaml", RULES, outside);
		await put("fastly/push-invalidation.example.json", '{"prod":{"host":"outside.com"}}', outside);
		await symlink(outside, path.join(root, "cdn"));
		await symlink(outside, path.join(root, "config"));
		await symlink(path.join(outside, "cdn.yaml"), path.join(root, "cdn.yaml"));
		expect(await readCdnConfig(root)).toMatchObject({ files: [], setups: [], problems: [] });
		await rm(outside, { recursive: true, force: true });
	});

	it("knows the settings eds cdn setup wrote", async () => {
		for (const f of cdnFiles("fastly", "www.acme.com", "main--site--acme.aem.live"))
			await put(`cdn/fastly/${f.file}`, f.content);
		expect((await readCdnConfig(root)).setups).toEqual([{ type: "fastly", host: "www.acme.com" }]);
		// A link to another file here, such as .env, isn't read either.
		await put(".env", '"host": "secret.com"');
		await mkdir(path.join(root, "cdn/akamai"));
		await symlink("../../.env", path.join(root, "cdn/akamai/push-invalidation.example.json"));
		expect((await readCdnConfig(root)).setups).toHaveLength(1);
	});
});
