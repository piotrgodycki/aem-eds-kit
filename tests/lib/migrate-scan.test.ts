import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanAemProject } from "../../src/lib/migrate/scan.js";

const NS =
	'xmlns:sling="http://sling.apache.org/jcr/sling/1.0" xmlns:cq="http://www.day.com/jcr/cq/1.0" xmlns:jcr="http://www.jcp.org/jcr/1.0"';
const component = (attrs: string) => `<jcr:root ${NS} jcr:primaryType="cq:Component" ${attrs}/>`;
const use = (type: string) =>
	`<item jcr:primaryType="nt:unstructured" sling:resourceType="${type}"/>`;
const page = (body: string) =>
	`<jcr:root ${NS} jcr:primaryType="cq:Page"><jcr:content jcr:primaryType="cq:PageContent">${body}</jcr:content></jcr:root>`;

describe("scanAemProject", () => {
	let root: string;
	const put = async (file: string, text: string) => {
		await mkdir(path.dirname(path.join(root, file)), { recursive: true });
		await writeFile(path.join(root, file), text);
	};
	const apps = "ui.apps/src/main/content/jcr_root/apps/site/components";
	const content = "ui.content/src/main/content/jcr_root";

	beforeEach(async () => {
		root = await mkdtemp(path.join(tmpdir(), "eds-scan-"));
		await put("pom.xml", "<project><artifactId>aem-sdk-api</artifactId></project>");
		await put(
			`${apps}/title/.content.xml`,
			component('jcr:title="Title" sling:resourceSuperType="core/wcm/components/title/v3/title"'),
		);
		await put(
			`${apps}/tabs/.content.xml`,
			component('jcr:title="Tabs" sling:resourceSuperType="core/wcm/components/tabs/v1/tabs"'),
		);
		await put(
			`${apps}/tabs/new/.content.xml`,
			component('sling:resourceSuperType="core/wcm/components/container/v1/container/new"'),
		);
		await put(
			`${apps}/byline/.content.xml`,
			component('jcr:title="Byline" sling:resourceSuperType="core/wcm/components/image/v3/image"'),
		);
		await put(
			`${apps}/byline/byline.html`,
			'<div data-sly-use.byline="com.site.core.models.Byline"></div>',
		);
		await put(`${apps}/byline/_cq_dialog/.content.xml`, `<jcr:root ${NS}/>`);
		// Built on the project's own byline: its HTL counts for this one too.
		await put(
			`${apps}/author/.content.xml`,
			component('jcr:title="Author" sling:resourceSuperType="site/components/byline"'),
		);
		await put(
			`${apps}/sharing/.content.xml`,
			component('sling:resourceSuperType="core/wcm/components/sharing/v1/sharing"'),
		);
		await put(`${apps}/signin/.content.xml`, component('jcr:title="Sign in"'));
		await put(`${apps}/signin/signin.html`, '<form method="post" action="/login"></form>');
		await put(`${apps}/legacy/.content.xml`, component('jcr:title="Legacy"'));
		await put(`${apps}/legacy/legacy.jsp`, "<%-- 6.5 --%>");
		await put(`${apps}/legacy/dialog.xml`, `<jcr:root ${NS}/>`);

		await put(
			`${content}/content/site/en/.content.xml`,
			page(
				use("site/components/title") +
					use("site/components/title") +
					use("/apps/site/components/byline"),
			),
		);
		await put(`${content}/content/site/en/about/.content.xml`, page(use("site/components/title")));
		await put(
			`${content}/content/experience-fragments/site/header/master/.content.xml`,
			`<jcr:root ${NS} jcr:primaryType="cq:Page"><jcr:content cq:xfVariantType="web">${use("site/components/tabs")}</jcr:content></jcr:root>`,
		);
		await put(
			`${content}/conf/site/settings/wcm/templates/page/.content.xml`,
			`<jcr:root ${NS} jcr:primaryType="cq:Template"/>`,
		);
		await put(
			`${content}/conf/site/settings/wcm/policies/.content.xml`,
			`<jcr:root ${NS}><p sling:resourceType="wcm/core/components/policy/policy"><s cq:styleId="1"/><s cq:styleId="2"/></p></jcr:root>`,
		);
		await put(
			"dispatcher/src/conf.d/rewrites/rewrite.rules",
			"RewriteRule ^/old$ /new [R=301]\n# RewriteRule off\n",
		);
		await put(
			"core/src/main/java/com/site/Byline.java",
			"@Model(adaptables = Resource.class)\npublic class Byline {}",
		);
		await put(
			"core/src/main/java/com/site/Search.java",
			"public class Search extends SlingSafeMethodsServlet {}",
		);
		await put(
			"ui.config/src/main/content/jcr_root/apps/site/osgiconfig/config/a.b.C.cfg.json",
			"{}",
		);
		await put(
			"ui.config/src/main/content/jcr_root/apps/site/osgiconfig/config.publish/a.b.C.cfg.json",
			"{}",
		);
		await put("ui.frontend/src/main.scss", "");
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("gives every component a kind and what it becomes", async () => {
		const scan = await scanAemProject(root);
		const kinds = Object.fromEntries(scan?.components.map((c) => [c.name, c]) ?? []);

		expect(kinds.title).toMatchObject({ kind: "none", becomes: "Heading", uses: 3, pages: 2 });
		expect(kinds.tabs).toMatchObject({ kind: "standard", becomes: "tabs", uses: 1 });
		expect(kinds.byline).toMatchObject({
			kind: "agent",
			becomes: "byline",
			dialog: "touch",
			slingModel: true,
			uses: 1,
			why: "Has 1 HTL file, a Sling Model, its own dialog.",
			path: `${apps}/byline`,
		});
		expect(kinds.author).toMatchObject({
			kind: "agent",
			builtOn: "core/wcm/components/image/v3/image",
		});
		expect(kinds.sharing.kind).toBe("decision");
		expect(kinds.signin.kind).toBe("decision");
		expect(kinds.legacy).toMatchObject({
			kind: "agent",
			dialog: "classic",
			why: "Has 1 JSP file, a Classic UI dialog.",
		});
	});

	it("leaves out AEM's editing placeholders and sorts the most used first", async () => {
		const scan = await scanAemProject(root);
		expect(scan?.components.map((c) => c.name)).not.toContain("tabs/new");
		expect(scan?.components[0].name).toBe("title");
	});

	it("counts the rest of the project", async () => {
		expect(await scanAemProject(root)).toMatchObject({
			platform: "cloud",
			pages: 2,
			fragments: 1,
			templates: { editable: 1, static: 0 },
			policies: 1,
			styles: 2,
			stylesheets: 1,
			redirects: 1,
			backend: { slingModels: 1, servlets: 1, osgiConfigs: 1 },
		});
	});

	it("tells AEM 6.5 by its uber-jar", async () => {
		await put("pom.xml", "<project><artifactId>uber-jar</artifactId></project>");
		expect((await scanAemProject(root))?.platform).toBe("6.5");
	});

	it("is null for a folder with no jcr_root", async () => {
		const empty = await mkdtemp(path.join(tmpdir(), "eds-scan-empty-"));
		expect(await scanAemProject(empty)).toBeNull();
		await rm(empty, { recursive: true, force: true });
	});
});
