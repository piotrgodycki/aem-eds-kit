import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "../../../src/lib/preview/server.js";

let base = "";
let server: Awaited<ReturnType<typeof startServer>>;

/** http.get, since fetch normalises the path and won't set Host. */
const get = (urlPath: string, host = `127.0.0.1:${server.port}`) =>
	new Promise<{ status?: number; body: string }>((resolve, reject) => {
		http
			.get({ host: "127.0.0.1", port: server.port, path: urlPath, headers: { host } }, (res) => {
				let body = "";
				res.on("data", (d) => {
					body += d;
				});
				res.on("end", () => resolve({ status: res.statusCode, body }));
			})
			.on("error", reject);
	});

describe("the preview server", () => {
	beforeAll(async () => {
		base = await mkdtemp(path.join(os.tmpdir(), "eds-preview-"));
		const write = async (file: string, text: string) => {
			await mkdir(path.dirname(path.join(base, file)), { recursive: true });
			await writeFile(path.join(base, file), text);
		};
		await write("site/blocks/hero/hero.js", "export default () => {};");
		await write("site/.env", "SECRET=1");
		await write("site/.git/config", "[remote]");
		await write("site/certs/local.key", "KEY");
		await write("site-secrets/x.txt", "SIBLING");
		await symlink(path.join(base, "site/.git"), path.join(base, "site/public"), "junction");
		await symlink(path.join(base, "site-secrets"), path.join(base, "site/media"), "junction");
		server = await startServer(path.join(base, "site"), {}, 18_700);
	});
	afterAll(async () => {
		await server.close();
		await rm(base, { recursive: true, force: true });
	});

	it("serves the project's files on this computer's own names", async () => {
		expect(await get("/blocks/hero/hero.js?v=1")).toMatchObject({ status: 200 });
		expect(await get("/blocks/hero/hero.js", "localhost:8777")).toMatchObject({ status: 200 });
	});

	it("refuses another host", async () => {
		expect(await get("/blocks/hero/hero.js", "evil.example")).toMatchObject({ status: 403 });
	});

	it.each([
		"/.env",
		"/%2eenv",
		"/.git/config",
		"/certs/local.key",
		"/..%2fsite-secrets/x.txt",
		"/..%5csite-secrets%5cx.txt",
		"/../site-secrets/x.txt",
		"/.env%00.js",
		"/media/x.txt",
		"/public/config",
		"/certs/local.pem",
	])("refuses %s", async (urlPath) => {
		expect(await get(urlPath)).toMatchObject({ status: 403, body: "Forbidden" });
	});

	it("answers a URL it can't decode and keeps running", async () => {
		expect(await get("/%")).toMatchObject({ status: 400 });
		expect(await get("/blocks/hero/hero.js")).toMatchObject({ status: 200 });
	});
});
