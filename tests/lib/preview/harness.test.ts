import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { buildGallery, buildInner } from "../../../src/lib/preview/harness.js";

const inner = (sample: string) => buildInner("hero", sample);

describe("preview harness: sample fragment sanitising", () => {
	it("renders the block inside the section > wrapper DOM aem.js builds", () => {
		const html = inner('<div class="hero block"><div><div><h2>Hi</h2></div></div></div>');
		expect(html).toMatch(
			/<main data-eds-stage>\s*<div class="section hero-container"><div class="hero-wrapper">\s*<div class="hero block">/,
		);
		expect(html).toContain("document.querySelector('.hero-wrapper > .hero')");
	});

	it("puts the header in the page's own header element", () => {
		expect(buildInner("header", '<div class="header block"></div>')).toMatch(
			/<header class="header-wrapper" data-eds-stage>\s*<div class="header block"/,
		);
	});

	it("keeps a menu open when only the frame's height changes, in the header and footer alone", () => {
		// Runs the frame's first script, then resizes it: does the block's own listener hear it?
		const hears = (name: string, widths: number[]) => {
			let onResize = (_e: { stopImmediatePropagation: () => void }) => {};
			const frame = createContext({
				innerWidth: 390,
				addEventListener: (type: string, listener: typeof onResize) => {
					if (type === "resize") onResize = listener;
				},
			});
			const script = buildInner(name, "").match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
			runInContext(script, frame);
			return widths.map((width) => {
				frame.innerWidth = width;
				let heard = true;
				onResize({
					stopImmediatePropagation: () => {
						heard = false;
					},
				});
				return heard;
			});
		};
		expect(hears("header", [390, 768, 768])).toEqual([false, true, false]);
		expect(hears("footer", [390])).toEqual([false]);
		expect(hears("hero", [390])).toEqual([true]);
	});

	it("keeps a bare block fragment intact", () => {
		const html = inner('<div class="hero block"><div><div><h2>Hi</h2></div></div></div>');
		expect(html).toContain('<div class="hero block">');
		expect(html).toContain("<h2>Hi</h2>");
	});

	it("reduces a full HTML document to just its body contents (white-screen fix)", () => {
		const fullDoc = `<!DOCTYPE html>
<html>
<head>
  <link rel="stylesheet" href="../../../styles/styles.css" />
  <style>body { background: #ffffff; }</style>
</head>
<body>
  <!-- a comment -->
  <div class="hero block"><h2>Title</h2></div>
  <script>console.log('nope');</script>
</body>
</html>`;
		const html = inner(fullDoc);
		const bodyOpen = html.indexOf(">", html.indexOf("<body")) + 1;
		const body = html.slice(bodyOpen, html.indexOf("</body>"));

		// The authored block survives…
		expect(body).toContain('<div class="hero block">');
		expect(body).toContain("<h2>Title</h2>");
		// …but the document scaffolding injected by the agent is gone.
		expect(body).not.toMatch(/<html|<head|<\/head>|<\/html>/i);
		expect(body).not.toContain("background: #ffffff");
		expect(body).not.toContain('styles.css" />'); // the mock's own <link> is stripped
		expect(body).not.toContain("console.log");
		expect(body).not.toContain("<!-- a comment -->");
	});

	it("loads project styles.css and the block css in the frame head", () => {
		const html = inner('<div class="hero block"></div>');
		expect(html).toContain('<link rel="stylesheet" href="/styles/styles.css" />');
		expect(html).toContain('<link rel="stylesheet" href="/blocks/hero/hero.css" />');
	});

	it("takes the import map from head.html, and nothing else of it", () => {
		const map =
			'<script nonce="aem" type="importmap">{"imports":{"@dropins/tools/":"/x/"}}</script>';
		const head = `<script src="/scripts/scripts.js" type="module"></script>\n${map}\n<link rel="preload" href="/y">`;
		const html = buildInner("hero", "", head);
		expect(html).toContain(map);
		expect(html.indexOf(map)).toBeLessThan(html.indexOf('type="module"'));
		expect(html).not.toContain("/scripts/scripts.js");
		expect(html).not.toContain("preload");
	});

	it("reveals the body past the EDS body.appear visibility gate", () => {
		// styles.css hides the body until scripts.js adds .appear; the preview
		// doesn't run scripts.js, so the harness must reveal it itself.
		const html = inner('<div class="hero block"></div>');
		expect(html).toContain('<body class="appear">');
		expect(html).toContain("display:block!important");
	});

	it("loads the block script defensively so a bad import doesn't blank the frame", () => {
		const html = inner('<div class="hero block"></div>');
		// Dynamic import wrapped in try/catch, not a bare top-level import.
		expect(html).toContain("await import('/blocks/hero/hero.js')");
		expect(html).toContain("catch");
	});

	it("posts the block's height to an embedding tool", () => {
		const html = inner('<div class="hero block"></div>');
		expect(html).toContain("type: 'eds-preview-size'");
		expect(html).toContain("window.parent === window");
	});

	it("sends what DevTools shows with a pick, and its page scripts parse", () => {
		const html = inner('<div class="hero block"><div><div><h2>Hi</h2></div></div></div>');
		expect(html).toContain("style: styleOf(el)");
		expect(html).toContain("window.__edsInspect = (sel) =>");
		// Every inline script is valid JavaScript (escapes survive the template string).
		const scripts = html
			.split("<script>")
			.slice(1)
			.map((part) => part.split("</script>")[0]);
		expect(scripts.length).toBeGreaterThan(0);
		for (const code of scripts) expect(() => new Function(code)).not.toThrow();
		// The colour regex reached the page with its backslashes.
		expect(html).toContain("match(/rgba?\\(([\\d.]+)");
	});

	it("lets the framing page pick elements and pin them, listening to its parent only", () => {
		const html = buildInner("hero", "");
		expect(html).toContain("e.data.type === 'eds-pick'");
		expect(html).toContain("type: 'eds-picked'");
		expect(html).toContain("e.data.type === 'eds-pins'");
		expect(html).toContain("if (e.source !== window.parent || !e.data) return;");
		// The block's own wrapper is the root the selectors start from.
		expect(html).toContain("document.querySelector('.hero-wrapper > .hero')");
		// No template literal leaked from the kit into the page's script.
		expect(html).not.toMatch(/\$\{(r|c|same|top)\b/);
	});
});

describe("preview gallery", () => {
	it("keeps quotes in names and links inside their attributes", () => {
		const html = buildGallery([
			{
				blockName: 'a"b',
				breakpoints: [{ label: "Desktop", width: 1280 }],
				variants: ["dark"],
				frameRoute: '/frame/a"b',
				figmaUrl: 'https://figma.com/"x',
			},
		]);
		expect(html).toContain('value="/frame/a&quot;b/dark"');
		expect(html).toContain('href="https://figma.com/&quot;x"');
		expect(html).not.toContain('a"b');
	});
});
