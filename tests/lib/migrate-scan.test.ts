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

	it("sends to a person what depends on AEM at run time", async () => {
		await put(`${apps}/account/.content.xml`, component('jcr:title="Account"'));
		await put(
			`${apps}/account/account.html`,
			'<div data-user="/libs/granite/security/currentuser.json"></div>',
		);
		await put(
			`${apps}/spa/.content.xml`,
			component('jcr:title="Site SPA" sling:resourceSuperType="core/wcm/components/page/v3/page"'),
		);
		await put(
			`${apps}/cart/.content.xml`,
			component('sling:resourceSuperType="core/cif/components/commerce/minicart/v2/minicart"'),
		);
		// Its model is an interface: the class that implements it is the one that reads commerce.
		await put(`${apps}/orders/.content.xml`, component('jcr:title="Orders"'));
		await put(
			`${apps}/orders/orders.html`,
			'<div data-sly-use.orders="com.site.core.models.Orders"></div>',
		);
		await put("core/src/main/java/com/site/core/models/Orders.java", "public interface Orders {}");
		await put(
			"core/src/main/java/com/site/core/models/impl/OrdersImpl.java",
			"import com.adobe.cq.commerce.api.CommerceSession;\nimport com.site.core.models.Orders;\npublic class OrdersImpl implements Orders {}",
		);
		// The same interface for another component: not this one's.
		await put(`${apps}/list/.content.xml`, component('jcr:title="List"'));
		await put(
			`${apps}/list/list.html`,
			'<ul data-sly-use.list="com.site.core.models.Listing"></ul>',
		);
		await put(
			"core/src/main/java/com/site/core/models/Listing.java",
			"public interface Listing {}",
		);
		await put(
			"core/src/main/java/com/site/core/models/impl/ProductListing.java",
			'import com.adobe.cq.commerce.api.Product;\nimport com.site.core.models.Listing;\n@Model(adaptables = Resource.class, resourceType = ProductListing.TYPE)\npublic class ProductListing implements Listing { static final String TYPE = "site/components/products"; }',
		);

		const scan = await scanAemProject(root);
		const of = (name: string) => scan?.components.find((c) => c.name === name);
		expect(of("account")).toMatchObject({
			kind: "decision",
			why: "Calls AEM from the browser (/libs/granite/security/currentuser.json). Edge Delivery has no such address.",
		});
		expect(of("spa")?.why).toContain("single page app");
		expect(of("cart")?.kind).toBe("decision");
		expect(of("orders")?.why).toContain("commerce");
		expect(of("list")?.kind).toBe("agent");
	});

	it("reads where a form is sent, and which CIF models read the store", async () => {
		await put(
			`${apps}/form/.content.xml`,
			component('sling:resourceSuperType="core/wcm/components/form/container/v2/container"'),
		);
		await put(
			`${apps}/checkout/.content.xml`,
			component('sling:resourceSuperType="core/wcm/components/form/container/v2/container"'),
		);
		await put(
			`${content}/content/site/en/contact/.content.xml`,
			page(
				`<a sling:resourceType="site/components/form"\n actionType="core/wcm/components/form/actions/mail"/>` +
					`<b actionType="commerce/components/actions/submitorder"\n sling:resourceType="site/components/checkout"/>`,
			),
		);
		await put(`${apps}/hero/.content.xml`, component('jcr:title="Hero"'));
		await put(
			`${apps}/hero/hero.html`,
			'<div data-sly-use.hero="com.adobe.cq.commerce.core.components.models.HeroImage"></div>',
		);
		await put(`${apps}/price/.content.xml`, component('jcr:title="Price"'));
		await put(
			`${apps}/price/price.html`,
			'<div data-sly-use.p="com.adobe.cq.commerce.core.components.models.product.Product"></div>',
		);

		const scan = await scanAemProject(root);
		const of = (name: string) => scan?.components.find((c) => c.name === name);
		expect(of("form")).toMatchObject({ kind: "standard", becomes: "form" });
		expect(of("checkout")).toMatchObject({
			kind: "decision",
			why: "Its forms are sent to commerce/components/actions/submitorder, which runs in AEM.",
		});
		expect(of("hero")?.kind).toBe("agent");
		expect(of("price")?.kind).toBe("decision");
	});

	it("counts what a component in use includes, and reads its scripts", async () => {
		await put(`${apps}/header/.content.xml`, component('jcr:title="Header"'));
		await put(
			`${apps}/header/header.html`,
			`<div data-sly-resource="\${'cart' @ resourceType='site/components/cart'}"></div>`,
		);
		await put(`${apps}/header/clientlib/js/user.js`, 'fetch("/bin/site/cart");');
		await put(`${apps}/cart/.content.xml`, component('jcr:title="Cart"'));
		await put(`${apps}/cart/cart.html`, "<div></div>");
		await put(`${apps}/unused/.content.xml`, component('jcr:title="Unused"'));
		await put(
			`${apps}/unused/unused.html`,
			`<div data-sly-resource="\${'x' @ resourceType='site/components/orphan'}"></div>`,
		);
		await put(`${apps}/orphan/.content.xml`, component('jcr:title="Orphan"'));
		await put(
			`${content}/content/site/en/home/.content.xml`,
			page('<header sling:resourceType="site/components/header"/>'),
		);

		const scan = await scanAemProject(root);
		const of = (name: string) => scan?.components.find((c) => c.name === name);
		expect(of("header")).toMatchObject({
			kind: "decision",
			why: "Calls AEM from the browser (/bin/site/cart). Edge Delivery has no such address.",
		});
		expect(of("cart")).toMatchObject({ uses: 0, includedBy: "header", kind: "agent" });
		expect(of("orphan")?.includedBy).toBeUndefined();
	});

	it("counts content in two packages once, and a field with its form", async () => {
		const login = page(
			'<form sling:resourceType="site/components/login"><name sling:resourceType="site/components/field"/></form>',
		);
		await put(`${apps}/login/.content.xml`, component('jcr:title="Login"'));
		await put(`${apps}/login/login.html`, '<form action="/system/sling/login"></form>');
		await put(
			`${apps}/field/.content.xml`,
			component('sling:resourceSuperType="core/wcm/components/form/text/v2/text"'),
		);
		await put(`${content}/content/site/en/login/.content.xml`, login);
		await put(
			`ui.content.sample/src/main/content/jcr_root/content/site/en/login/.content.xml`,
			login,
		);

		const scan = await scanAemProject(root);
		const field = scan?.components.find((c) => c.name === "field");
		expect(field).toMatchObject({
			uses: 1,
			kind: "decision",
			why: "Only used in login, which needs a decision.",
		});
	});

	it("sends a script that works on a decision's browser data with it", async () => {
		const space = "window.site = window.site || {};";
		await put(`${apps}/grid/.content.xml`, component('jcr:title="Grid"'));
		await put(
			`${apps}/grid/grid.html`,
			'<div data-sly-use.p="com.adobe.cq.commerce.api.Product"></div>',
		);
		await put(`${apps}/grid/clientlib/grid.js`, `${space} site.store = {}; site.app = 1;`);
		await put(`${apps}/filter/.content.xml`, component('jcr:title="Filter"'));
		await put(`${apps}/filter/filter.html`, "<div></div>");
		await put(`${apps}/filter/clientlib/filter.js`, `${space} show(site.store, site.app);`);
		await put("ui.apps/src/main/content/jcr_root/apps/site/clientlibs/app.js", "site.app = 0;");
		await put(`${apps}/menu/.content.xml`, component('jcr:title="Menu"'));
		await put(`${apps}/menu/menu.html`, "<nav></nav>");
		await put(`${apps}/menu/clientlib/menu.js`, `${space} site.app = 2;`);

		const scan = await scanAemProject(root);
		const of = (name: string) => scan?.components.find((c) => c.name === name);
		expect(of("filter")).toMatchObject({
			kind: "decision",
			why: "Its script works on what grid keeps in the browser (site.store), and that needs a decision.",
		});
		expect(of("menu")?.kind).toBe("agent");
	});

	it("keeps a proxy that only changes the dialog as what it is built on", async () => {
		await put(`${apps}/title/_cq_dialog/.content.xml`, `<jcr:root ${NS}/>`);
		const scan = await scanAemProject(root);
		expect(scan?.components.find((c) => c.name === "title")).toMatchObject({
			kind: "none",
			dialog: "touch",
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
