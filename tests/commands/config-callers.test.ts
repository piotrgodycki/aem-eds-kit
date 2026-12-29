import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let root: string;
const rc = () => path.join(root, ".edsrc.json");

beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "eds-callers-"));
	vi.stubEnv("HOME", root);
	vi.stubEnv("USERPROFILE", root);
	vi.resetModules();
	mkdirSync(path.join(root, "blocks"));
	mkdirSync(path.join(root, ".eds"));
	writeFileSync(path.join(root, "head.html"), "");
	writeFileSync(
		path.join(root, "fstab.yaml"),
		"mountpoints:\n  /: https://content.da.live/fstab-org/fstab-site/\n",
	);
	vi.spyOn(process, "cwd").mockReturnValue(root);
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

it("inDa takes the org and site from the flags, then .edsrc.json, then fstab.yaml", async () => {
	const { inDa } = await import("../../src/commands/content.js");
	expect(await inDa(root, "/x", {})).toMatchObject({ org: "fstab-org", site: "fstab-site" });
	writeFileSync(rc(), JSON.stringify({ admin: { org: "rc-org", site: "rc-site" } }));
	expect(await inDa(root, "/x", {})).toMatchObject({ org: "rc-org", site: "rc-site" });
	expect(await inDa(root, "/x", { org: "flag" })).toMatchObject({ org: "flag", site: "rc-site" });
});

it("inDa keeps the project's fstab.yaml ahead of the global config", async () => {
	writeFileSync(
		path.join(root, ".eds", "config.json"),
		JSON.stringify({ admin: { org: "global-org", site: "global-site" } }),
	);
	const { inDa } = await import("../../src/commands/content.js");
	expect(await inDa(root, "/x", {})).toMatchObject({ org: "fstab-org", site: "fstab-site" });
});

it("trackEvent saves the event and keeps the other keys", async () => {
	writeFileSync(rc(), JSON.stringify({ agent: "codex", pageMeta: { brand: "acme" } }));
	const { trackEvent } = await import("../../src/commands/track-events.js");
	await trackEvent("signup", {
		fields: JSON.stringify([{ name: "plan", from: "text", value: "pro" }]),
	});
	expect(JSON.parse(readFileSync(rc(), "utf-8"))).toMatchObject({
		agent: "codex",
		pageMeta: { brand: "acme" },
		events: { signup: { fields: [{ name: "plan", from: "text", value: "pro" }] } },
	});
});

it("trackEvent leaves a config it can't read as it is", async () => {
	writeFileSync(rc(), '{ "agent": "codex", half');
	const { trackEvent } = await import("../../src/commands/track-events.js");
	await expect(
		trackEvent("signup", {
			fields: JSON.stringify([{ name: "plan", from: "text", value: "pro" }]),
		}),
	).rejects.toThrow("isn't valid JSON");
	expect(readFileSync(rc(), "utf-8")).toBe('{ "agent": "codex", half');
});

it("trackPage saves pageMeta and keeps the other keys", async () => {
	mkdirSync(path.join(root, "scripts"));
	writeFileSync(rc(), JSON.stringify({ agent: "codex", events: { signup: { fields: [] } } }));
	const { trackPage } = await import("../../src/commands/track.js");
	await trackPage({ layer: ["dataLayer"], setPageMeta: JSON.stringify({ event: "page_view" }) });
	const saved = JSON.parse(readFileSync(rc(), "utf-8"));
	expect(saved).toMatchObject({ agent: "codex", events: { signup: { fields: [] } } });
	expect(saved.pageMeta.event).toBe("page_view");
});

it("trackPage writes nothing when the config can't be read", async () => {
	mkdirSync(path.join(root, "scripts"));
	writeFileSync(rc(), '{ "agent": "codex", half');
	const { trackPage } = await import("../../src/commands/track.js");
	await trackPage({ layer: ["dataLayer"] });
	expect(process.exitCode).toBe(1);
	process.exitCode = 0;
	expect(readdirSync(path.join(root, "scripts"))).toEqual([]);
	expect(readFileSync(rc(), "utf-8")).toBe('{ "agent": "codex", half');
});
