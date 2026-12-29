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
		expect(c.problems.map((p) => p.file)).toEqual(["config/broken.yaml"]);
	});

	it("doesn't follow a link out of the folder", async () => {
		const outside = await mkdtemp(path.join(tmpdir(), "eds-cdn-out-"));
		await put("cdn.yaml", RULES, outside);
		await symlink(outside, path.join(root, "config"));
		await symlink(path.join(outside, "cdn.yaml"), path.join(root, "cdn.yaml"));
		expect((await readCdnConfig(root)).files).toEqual([]);
		await rm(outside, { recursive: true, force: true });
	});

	it("knows the settings eds cdn setup wrote", async () => {
		for (const f of cdnFiles("fastly", "www.acme.com", "main--site--acme.aem.live"))
			await put(`cdn/fastly/${f.file}`, f.content);
		expect((await readCdnConfig(root)).setups).toEqual([{ type: "fastly", host: "www.acme.com" }]);
	});
});
