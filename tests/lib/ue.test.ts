import { describe, expect, it } from "vitest";
import {
	assessReadiness,
	hasAemConnection,
	metaContent,
	modelIds,
} from "../../src/lib/ue/check.js";
import {
	authorHost,
	contentPathOf,
	editorLink,
	parseRemote,
	previewHost,
} from "../../src/lib/ue/link.js";

describe("ue link helpers", () => {
	it("parses owner/repo from SSH and HTTPS remotes", () => {
		expect(parseRemote("git@github.com:acme/my-site.git")).toEqual({
			owner: "acme",
			repo: "my-site",
		});
		expect(parseRemote("https://github.com/acme/my-site.git")).toEqual({
			owner: "acme",
			repo: "my-site",
		});
		expect(parseRemote("https://github.com/acme/my-site")).toEqual({
			owner: "acme",
			repo: "my-site",
		});
		expect(parseRemote("https://gitlab.com/acme/my-site")).toBeNull();
	});

	it("builds the preview host", () => {
		expect(previewHost("acme", "my-site")).toBe("main--my-site--acme.aem.page");
		expect(previewHost("acme", "my-site", "dev")).toBe("dev--my-site--acme.aem.page");
	});

	it("builds the Universal Editor deep link to the page on the AEM author", () => {
		const page = { author: "author-p1-e2.adobeaemcloud.com", contentPath: "/content/s/products" };
		expect(editorLink(page)).toBe(
			"https://experience.adobe.com/#/aem/editor/canvas/author-p1-e2.adobeaemcloud.com/content/s/products.html",
		);
		expect(editorLink({ ...page, org: "acme-org" })).toBe(
			"https://experience.adobe.com/#/@acme-org/aem/editor/canvas/author-p1-e2.adobeaemcloud.com/content/s/products.html",
		);
	});

	it("reads the AEM author from a host, an address or a mountpoint", () => {
		const host = "author-p1-e2.adobeaemcloud.com";
		expect(authorHost(host)).toBe(host);
		expect(authorHost(`https://${host}/bin/franklin.delivery/acme/site/main`)).toBe(host);
		expect(authorHost("main--site--acme.aem.page")).toBeNull();
		expect(authorHost(`${host}.example.com`)).toBeNull();
	});

	it("finds a page's path in AEM from the paths.json mappings", () => {
		const mappings = [
			"/content/s/:/",
			"/content/s/en/:/",
			"/content/s/es:/es",
			"/content/s/es/:/es/",
			"/content/s/configuration:/.helix/config.json",
		];
		expect(contentPathOf(["/content/s/:/"], "/products")).toBe("/content/s/products");
		expect(contentPathOf(mappings, "/")).toBe("/content/s/en/index");
		expect(contentPathOf(mappings, "blog/post.html")).toBe("/content/s/en/blog/post");
		expect(contentPathOf(mappings, "/es")).toBe("/content/s/es");
		expect(contentPathOf(mappings, "/es/productos")).toBe("/content/s/es/productos");
		expect(contentPathOf([], "/products")).toBeNull();
	});
});

describe("ue readiness checks", () => {
	it("reads a meta tag content tolerant of attribute order", () => {
		expect(metaContent('<meta name="x" content="y">', "x")).toBe("y");
		expect(metaContent('<meta content="y" name="x">', "x")).toBe("y");
		expect(metaContent("<meta name=\"x\" content=''>", "x")).toBe("");
		expect(metaContent('<meta name="x">', "z")).toBeNull();
	});

	it("detects the aemconnection meta", () => {
		expect(
			hasAemConnection(
				'<meta name="urn:adobe:aue:system:aemconnection" content="aem:https://localhost:4502">',
			),
		).toBe(true);
		expect(hasAemConnection('<meta name="viewport" content="x">')).toBe(false);
	});

	it("extracts model ids from component-models.json", () => {
		expect(modelIds([{ id: "hero" }, { id: "cards" }, {}, "bad"])).toEqual(["hero", "cards"]);
		expect(modelIds(null)).toEqual([]);
	});

	it("assesses project + per-block editability", () => {
		const r = assessReadiness({
			configPresent: { "component-definition.json": true, "component-models.json": true },
			blocks: [
				{ name: "hero", hasModelFile: true },
				{ name: "cards", hasModelFile: false },
				{ name: "teaser", hasModelFile: false },
			],
			modelIds: ["cards"],
		});
		expect(r.isUeProject).toBe(true);
		expect(r.blocks.find((b) => b.name === "hero")?.editable).toBe(true);
		expect(r.blocks.find((b) => b.name === "cards")?.editable).toBe(true);
		expect(r.blocks.find((b) => b.name === "teaser")?.editable).toBe(false);
	});

	it("flags a non-UE project when config is missing", () => {
		const r = assessReadiness({
			configPresent: { "component-definition.json": true },
			blocks: [],
			modelIds: [],
		});
		expect(r.isUeProject).toBe(false);
	});
});
