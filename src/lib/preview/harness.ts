import { esc, isPageChrome } from "./sample.js";

/**
 * Generates the in-memory HTML for `eds block preview`.
 *
 * Two documents are produced:
 *  - `inner`: renders ONLY the block (authored content + its CSS + decorate).
 *    Loaded inside an <iframe> whose width is the chosen breakpoint, so the
 *    block's media queries fire against that width, not the real monitor.
 *  - `outer`: neutral grayscale chrome: a breakpoint dropdown and an optional
 *    "Open in Figma" link. Deliberately colourless so it never tints the
 *    perception of the design being previewed.
 *
 * Asset paths are root-absolute (`/blocks/<name>/...`) so they resolve no
 * matter which route serves the HTML.
 */

export interface Breakpoint {
	width: number;
	label: string;
	/** True if this width has a real Figma frame behind it (pixel-perfect). */
	figma: boolean;
}

interface OuterOptions {
	blockName: string;
	breakpoints: Breakpoint[];
	/** The block's variants; `<frameRoute>/<variant>` renders one. */
	variants: string[];
	figmaUrl?: string;
	/** Route the outer page points its iframe at. */
	frameRoute: string;
	/** True when the content is sample text for the block's fields (shows a hint). */
	placeholder?: boolean;
}

/**
 * Reduce an authored-content mock to the bare block fragment the harness can
 * inject into its own `<body>`. Agents sometimes emit a full HTML document
 * (`<html><head>…<body>…`) for `_<name>.preview.html`; nesting that inside the
 * harness body yields a broken, often blank render. Keep only the body's
 * contents and strip document scaffolding, stylesheets, inline styles, scripts
 * and comments (the harness supplies the real block CSS and decorate script).
 */
function sampleFragment(raw: string): string {
	let s = raw;
	const body = s.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
	if (body) s = body[1];
	return s
		.replace(/<!DOCTYPE[^>]*>/gi, "")
		.replace(/<\/?(?:html|head|body)[^>]*>/gi, "")
		.replace(/<link\b[^>]*>/gi, "")
		.replace(/<style[\s\S]*?<\/style>/gi, "")
		.replace(/<script[\s\S]*?<\/script>/gi, "")
		.replace(/<!--[\s\S]*?-->/g, "")
		.trim();
}

/** The import map in a page's head, which its scripts need to find bare names such as `@dropins/tools/`. */
function importMapOf(head: string): string {
	return (
		head.match(/<script\b[^>]*\btype\s*=\s*["']?importmap\b[^>]*>[\s\S]*?<\/script>/i)?.[0] ?? ""
	);
}

/**
 * An open menu makes the frame taller, which its page sees as a window resize, and many
 * headers close their menu on one. Only a new width reaches the block's own listeners.
 */
const KEEP_MENU_OPEN = `  let frameWidth = innerWidth;
  addEventListener('resize', (e) => {
    if (innerWidth === frameWidth) e.stopImmediatePropagation();
    frameWidth = innerWidth;
  });`;

/** The DOM aem.js gives a block on a real page, so the styles of what is around it apply too. */
function pageAround(blockName: string, block: string): string {
	if (isPageChrome(blockName))
		return `<${blockName} class="${blockName}-wrapper" data-eds-stage>
${block}
</${blockName}>`;
	return `<main data-eds-stage>
<div class="section ${blockName}-container"><div class="${blockName}-wrapper">
${block}
</div></div>
</main>`;
}

/**
 * The page inside the frame. `content` is the block's markup (`<div class="<name> block">…</div>`),
 * `head` the project's head.html, for its import map.
 */
export function buildInner(blockName: string, content: string, head = ""): string {
	const sampleContent = sampleFragment(content);
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${importMapOf(head)}
<link rel="stylesheet" href="/styles/styles.css" />
<link rel="stylesheet" href="/blocks/${blockName}/${blockName}.css" />
<!-- Project styles.css gates visibility on body.appear (added by scripts.js on a
     real page). The preview doesn't run scripts.js, so set it here and force the
     body visible, else the whole frame stays display:none → blank. main is a flow
     root so its height has the section's margins. -->
<style>*{box-sizing:border-box}html,body{margin:0;padding:0}body{display:block!important}main{display:flow-root}</style>
<script>
  // A picture that doesn't load shows the placeholder, whether or not the block handles it.
  addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || img.dataset.edsPlaceholder) return;
    img.dataset.edsPlaceholder = 'true';
    img.closest('picture')?.querySelectorAll('source').forEach((s) => s.remove());
    img.removeAttribute('srcset');
    img.src = '/images/placeholder.svg';
  }, true);
${isPageChrome(blockName) ? KEEP_MENU_OPEN : ""}
</script>
</head>
<body class="appear">
${pageAround(blockName, sampleContent)}
<script type="module">
  // Load the block defensively: a bad import inside the block (e.g. a missing
  // scripts/*.js) must not blank the frame: fall back to the authored markup.
  (async () => {
    try {
      const mod = await import('/blocks/${blockName}/${blockName}.js');
      const block = document.querySelector('.${blockName}-wrapper > .${blockName}');
      if (block && typeof mod.default === 'function') await mod.default(block);
    } catch (e) {
      console.error('block script failed: showing authored content only:', e);
      window.__edsBlockError = String(e?.message ?? e);
    }
    // styles.css hides the header and footer until aem.js marks them loaded, which it does after an error too.
    const shown = document.querySelector('.${blockName}-wrapper > .${blockName}');
    if (shown) shown.dataset.blockStatus = 'loaded';
    window.__edsBlockDone = true;
    dispatchEvent(new Event('eds-block-done'));
  })();
</script>
<script>
  // Tools that embed this frame (EDSX Studio) size it to the block: post the
  // content height to the parent whenever it changes, and whether there is anything
  // to see, so a block that shows nothing gets an explanation instead of a blank frame.
  (() => {
    if (window.parent === window) return;
    const main = document.querySelector('[data-eds-stage]');
    const state = () => {
      if (window.__edsBlockError) return 'failed';
      if (!window.__edsBlockDone) return 'loading';
      return main.innerText.trim() || main.querySelector('img,svg,video,canvas,iframe,input') ? 'ready' : 'empty';
    };
    // A fixed header and an open menu take no room in the page, so what they reach is measured.
    const bottom = () => [...main.querySelectorAll('*')]
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      .reduce((low, el) => Math.max(low, el.getBoundingClientRect().bottom + scrollY), 0);
    const chrome = ${isPageChrome(blockName)};
    const height = () => Math.ceil(chrome ? Math.max(main.offsetHeight, bottom()) : main.scrollHeight);
    const post = () => window.parent.postMessage({ type: 'eds-preview-size', height: height(), state: state(), error: window.__edsBlockError }, '*');
    if ('ResizeObserver' in window) new ResizeObserver(post).observe(main);
    addEventListener('load', post);
    addEventListener('eds-block-done', post);
    // Its menus open on a click or under the pointer, with no change in the page's size.
    if (chrome)
      for (const type of ['click', 'mouseover', 'mouseout', 'transitionend'])
        addEventListener(type, () => requestAnimationFrame(post));

    // A frame as tall as its block can't be what vh is measured by: the block would
    // follow the frame. The parent says how high the device is with
    // {type:'eds-viewport', height}, and vh is taken from that.
    let deviceHeight = 0;
    const fixVh = (rules) => {
      for (const rule of rules) {
        if (rule.style && /\\d[dsl]?vh\\b/.test(rule.style.cssText))
          rule.style.cssText = rule.style.cssText.replace(/(-?[\\d.]+)[dsl]?vh\\b/g, 'calc($1 * var(--eds-vh))');
        if (rule.cssRules) fixVh(rule.cssRules);
      }
    };
    const applyViewport = () => {
      if (!deviceHeight) return;
      document.documentElement.style.setProperty('--eds-vh', deviceHeight / 100 + 'px');
      for (const sheet of document.styleSheets) {
        try { fixVh(sheet.cssRules); } catch { /* another site's stylesheet can't be read */ }
      }
      post();
    };
    addEventListener('eds-block-done', applyViewport);
    addEventListener('message', (e) => {
      if (e.source !== window.parent || e.data?.type !== 'eds-viewport' || !(e.data.height > 0)) return;
      deviceHeight = e.data.height;
      applyViewport();
    });
  })();
</script>
<script>
  // Picking, for tools that frame this page (EDSX Studio's review): on
  // {type:'eds-pick', on} from the parent, hovering outlines an element and a
  // click posts back what it is (a selector within the block, its text, a bit
  // of its HTML). {type:'eds-pins', pins:[{n, selector}]} numbers the elements
  // already picked. Only the parent frame is listened to. A page opened on its
  // own (a screenshot) still gets window.__edsInspect.
  (() => {
    const root = () => document.querySelector('.${blockName}-wrapper > .${blockName}') || document.querySelector('[data-eds-stage]');
    const css = (id, rules) => { const s = document.createElement('style'); s.id = id; s.textContent = rules; document.head.append(s); };
    css('eds-pick-css', '.eds-pick-box{position:absolute;pointer-events:none;z-index:2147483646;outline:2px solid #ff5a36;outline-offset:-1px;background:rgba(111,168,220,.35);border-radius:2px}'
      + '.eds-pick-label{position:absolute;left:0;top:-20px;font:600 11px/18px ui-monospace,monospace;color:#0d0d0c;background:#ff5a36;padding:0 6px;border-radius:3px;white-space:nowrap}'
      // As in Chrome DevTools: margin orange, padding green, the content blue.
      + '.eds-margin,.eds-padding{position:absolute;pointer-events:none;z-index:2147483645;border-style:solid}'
      + '.eds-margin{border-color:rgba(246,178,107,.55)}.eds-padding{border-color:rgba(147,196,125,.6)}'
      + '.eds-card{position:absolute;z-index:2147483647;pointer-events:none;font:11px/1.5 ui-monospace,monospace;color:#e6e6e6;background:#1c1c1a;border:1px solid #444;border-radius:6px;padding:6px 8px;white-space:nowrap;box-shadow:0 8px 24px rgba(0,0,0,.35)}'
      + '.eds-card b{color:#ff8a6a;font-weight:600}.eds-card i{display:inline-block;width:9px;height:9px;margin-right:4px;border:1px solid #888;vertical-align:-1px;font-style:normal}'
      + '.eds-pin{position:absolute;pointer-events:none;z-index:2147483645;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:#ff5a36;color:#0d0d0c;font:700 11px/20px ui-monospace,monospace;text-align:center;box-shadow:0 0 0 2px #fff}'
      + '.eds-picking, .eds-picking *{cursor:crosshair!important}');
    const box = document.createElement('div'); box.className = 'eds-pick-box'; box.hidden = true;
    const label = document.createElement('span'); label.className = 'eds-pick-label'; box.append(label);
    const margin = document.createElement('div'); margin.className = 'eds-margin'; margin.hidden = true;
    const padding = document.createElement('div'); padding.className = 'eds-padding'; padding.hidden = true;
    document.body.append(margin, padding, box);
    const px = (v) => Math.round(parseFloat(v) || 0);
    const hex = (c) => {
      const m = (c || '').match(/rgba?\\(([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?/);
      if (!m) return c;
      if (m[4] !== undefined && +m[4] === 0) return 'transparent';
      return '#' + [m[1], m[2], m[3]].map((n) => (+n).toString(16).padStart(2, '0')).join('') + (m[4] !== undefined && +m[4] < 1 ? ' ' + Math.round(+m[4] * 100) + '%' : '');
    };
    const sides = (cs, k) => [cs[k + 'Top'], cs[k + 'Right'], cs[k + 'Bottom'], cs[k + 'Left']].map(px);
    // What QA compares with the design: what DevTools' Computed tab shows for it.
    const styleOf = (el) => {
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      let bg = cs.backgroundColor;
      for (let n = el; n && hex(bg) === 'transparent'; n = n.parentElement) bg = getComputedStyle(n).backgroundColor;
      return {
        width: Math.round(r.width), height: Math.round(r.height),
        font: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
        fontSize: cs.fontSize, fontWeight: cs.fontWeight, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing,
        color: hex(cs.color), background: hex(bg) || 'transparent',
        margin: sides(cs, 'margin').join(' '), padding: sides(cs, 'padding').join(' '),
        radius: cs.borderRadius,
      };
    };
    // The element's margin, padding and content, drawn over it.
    const layers = (el) => {
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      const [mt, mr, mb, ml] = sides(cs, 'margin'); const [pt, pr, pb, pl] = sides(cs, 'padding');
      const at = (node, x, y, w, h, t, rgt, b, l) => {
        node.hidden = false;
        Object.assign(node.style, { left: x + scrollX + 'px', top: y + scrollY + 'px', width: w + 'px', height: h + 'px', borderWidth: t + 'px ' + rgt + 'px ' + b + 'px ' + l + 'px', boxSizing: 'border-box' });
      };
      at(margin, r.left - ml, r.top - mt, r.width + ml + mr, r.height + mt + mb, mt, mr, mb, ml);
      at(padding, r.left, r.top, r.width, r.height, pt, pr, pb, pl);
    };
    const values = (st) => '<b>' + st.width + ' × ' + st.height + '</b><br>'
      + st.font + ' ' + st.fontSize + ' / ' + st.lineHeight + ' · ' + st.fontWeight + '<br>'
      + '<i style="background:' + st.color.split(' ')[0] + '"></i>' + st.color + '  <i style="background:' + st.background.split(' ')[0] + '"></i>' + st.background + '<br>'
      + 'margin ' + st.margin + ' · padding ' + st.padding + (st.radius !== '0px' ? ' · radius ' + st.radius : '');
    // For a screenshot (eds draft shot --element): the box and its values, left on the page.
    window.__edsInspect = (sel) => {
      const el = document.querySelector(sel); if (!el) return false;
      layers(el); place(el, box); box.hidden = false; label.textContent = name(el);
      const card = document.createElement('div'); card.className = 'eds-card'; card.innerHTML = values(styleOf(el));
      const r = el.getBoundingClientRect();
      Object.assign(card.style, { left: Math.max(4, r.left + scrollX) + 'px', top: (r.bottom + scrollY + 8) + 'px' });
      document.body.append(card);
      return true;
    };
    let on = false; let pins = [];
    const place = (el, node) => {
      const r = el.getBoundingClientRect();
      Object.assign(node.style, { left: (r.left + scrollX) + 'px', top: (r.top + scrollY) + 'px', width: r.width + 'px', height: r.height + 'px' });
      // At the top of the page the label goes inside the box, where it can be seen.
      label.style.top = r.top + scrollY < 20 ? '0' : '-20px';
    };
    const name = (el) => el.tagName.toLowerCase() + [...el.classList].slice(0, 2).map((c) => '.' + c).join('');
    // A selector from the block down: tag and classes, with :nth-of-type where siblings share them.
    const selector = (el) => {
      const top = root(); const parts = [];
      for (let n = el; n && n !== top && n !== document.body; n = n.parentElement) {
        let part = name(n);
        const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(n) + 1) + ')';
        parts.unshift(part);
      }
      return [top && top.classList.length ? '.' + top.classList[0] : '[data-eds-stage]', ...parts].join(' > ');
    };
    const target = (e) => { const el = e.target; return el instanceof Element && root() && root().contains(el) ? el : null; };
    const drawPins = () => {
      document.querySelectorAll('.eds-pin').forEach((p) => p.remove());
      for (const p of pins) {
        let el = null; try { el = document.querySelector(p.selector); } catch (e) { /* bad selector */ }
        if (!el) continue;
        const pin = document.createElement('span'); pin.className = 'eds-pin'; pin.textContent = String(p.n);
        const r = el.getBoundingClientRect();
        Object.assign(pin.style, { left: (r.left + scrollX - 8) + 'px', top: (r.top + scrollY - 8) + 'px' });
        document.body.append(pin);
      }
    };
    addEventListener('mousemove', (e) => {
      if (!on) return;
      const el = target(e);
      box.hidden = !el; margin.hidden = !el; padding.hidden = !el;
      if (el) { place(el, box); layers(el); const st = styleOf(el); label.textContent = name(el) + '  ' + st.width + ' × ' + st.height + '  ' + st.fontSize; }
    });
    addEventListener('click', (e) => {
      if (!on) return;
      const el = target(e);
      e.preventDefault(); e.stopPropagation();
      if (!el) return;
      window.parent.postMessage({
        type: 'eds-picked',
        selector: selector(el),
        tag: el.tagName.toLowerCase(),
        classes: [...el.classList],
        text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
        html: el.outerHTML.slice(0, 600),
        style: styleOf(el),
      }, '*');
    }, true);
    addEventListener('message', (e) => {
      if (e.source !== window.parent || !e.data) return;
      if (e.data.type === 'eds-pick') {
        on = !!e.data.on; box.hidden = true; margin.hidden = true; padding.hidden = true;
        document.documentElement.classList.toggle('eds-picking', on);
      }
      if (e.data.type === 'eds-pins') { pins = Array.isArray(e.data.pins) ? e.data.pins : []; drawPins(); }
    });
    addEventListener('resize', drawPins);
    if ('ResizeObserver' in window) new ResizeObserver(drawPins).observe(document.body);
  })();
</script>
<script>
  // Live reload: refresh when eds detects a change to the block. A browser opens six
  // connections to a server at most, and an event stream holds one, so of all the
  // frames open side by side one listens and tells the others.
  (() => {
    if (!navigator.locks) return;
    const others = new BroadcastChannel('eds-reload');
    others.onmessage = () => location.reload();
    navigator.locks.request('eds-events', () => new Promise(() => {
      new EventSource('/__eds_events').onmessage = () => { others.postMessage('reload'); location.reload(); };
    }));
  })();
</script>
</body>
</html>`;
}

interface GalleryItem {
	blockName: string;
	breakpoints: Breakpoint[];
	variants: string[];
	frameRoute: string;
	figmaUrl?: string;
	placeholder?: boolean;
}

/** Pick the default breakpoint: widest Figma-referenced one, else widest overall. */
function defaultBreakpoint(breakpoints: Breakpoint[]): Breakpoint {
	const figmaBps = breakpoints.filter((b) => b.figma);
	return (figmaBps.length ? figmaBps : breakpoints).reduce(
		(m, b) => (b.width > m.width ? b : m),
		breakpoints[0],
	);
}

/** The variant menu's options; none when the block has only its default style. */
const variantOptions = (variants: string[], frameRoute: string) =>
	variants.length
		? [
				`<option value="${esc(frameRoute)}">Default</option>`,
				...variants.map(
					(v) =>
						`<option value="${esc(`${frameRoute}/${encodeURIComponent(v)}`)}">${esc(v)}</option>`,
				),
			].join("")
		: "";

/**
 * The gallery page: one card per block, each with its own breakpoint dropdown
 * and a width-honest iframe. Re-rendered on each request by the preview server's
 * dynamic handler, so newly generated blocks appear on the next reload.
 */
export function buildGallery(items: GalleryItem[]): string {
	const cards = items
		.map((it, i) => {
			const def = defaultBreakpoint(it.breakpoints);
			const options = it.breakpoints
				.map(
					(b) =>
						`<option value="${b.width}"${b.width === def.width ? " selected" : ""}>${esc(b.label)}</option>`,
				)
				.join("");
			const figmaLink = it.figmaUrl
				? `<a class="figma-link" href="${esc(it.figmaUrl)}" target="_blank" rel="noopener">Figma ↗</a>`
				: "";
			const hint = it.placeholder ? `<span class="hint">sample text</span>` : "";
			const variants = variantOptions(it.variants, it.frameRoute);
			return `<section class="card">
    <div class="cardbar">
      <span class="block">${esc(it.blockName)}</span>
      <select class="bp" data-i="${i}">
        ${options}
        <option value="full">Full</option>
      </select>
      ${variants && `<select class="bp variant" data-i="${i}" aria-label="Variant">${variants}</select>`}
      ${hint}
      ${figmaLink}
    </div>
    <div class="stage">
      <div class="device" data-i="${i}" data-w="${def.width}" style="width:${def.width}px">
        <iframe src="${esc(it.frameRoute)}" title="${esc(it.blockName)} preview" loading="lazy"></iframe>
      </div>
    </div>
  </section>`;
		})
		.join("\n");

	const empty = `<p class="empty">No previewable blocks yet. Generate one with <code>eds block from-design</code>.</p>`;

	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>eds preview: gallery (${items.length})</title>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#1f1f1f;color:#eaeaea;font-family:ui-sans-serif,-apple-system,"Segoe UI",sans-serif}
  .topbar{position:sticky;top:0;z-index:20;display:flex;gap:10px;align-items:center;padding:12px 18px;font-size:13px;background:#141414;border-bottom:1px solid #333}
  .topbar .title{font-weight:700}
  .topbar .count{color:#8a8a8a}
  .card{border-bottom:1px solid #2a2a2a}
  .cardbar{position:sticky;top:45px;z-index:10;display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 18px;font-size:12.5px;background:#181818;border-bottom:1px solid #2a2a2a}
  .cardbar .block{font-weight:700;color:#e6e6e6}
  .hint{color:#8a8a8a}
  select.bp{appearance:none;cursor:pointer;color:#eaeaea;background:#232323;border:1px solid #3a3a3a;border-radius:8px;padding:6px 30px 6px 12px;font:inherit;font-size:12px;font-weight:600;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238a8a8a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 9px center;background-size:13px}
  select.bp:hover{border-color:#6a6a6a}
  .figma-link{margin-left:auto;color:#cfcfcf;text-decoration:none;font-weight:600;font-size:12px;padding:6px 11px;border:1px solid #3a3a3a;border-radius:8px;background:#232323}
  .figma-link:hover{border-color:#6a6a6a;color:#fff}
  .stage{padding:24px 18px;display:flex;justify-content:center;overflow-x:auto}
  .device{position:relative;background:#fff;border:1px solid #000;transition:width .2s ease}
  .device::before{content:attr(data-w) "px";position:absolute;top:-19px;left:0;font-size:11px;color:#8a8a8a;font-family:ui-monospace,Menlo,monospace}
  iframe{display:block;width:100%;height:560px;border:0}
  .empty{padding:60px 20px;text-align:center;color:#8a8a8a}
  .empty code{color:#bdbdbd}
</style>
</head>
<body>
  <div class="topbar"><span class="title">eds gallery</span><span class="count">${items.length} block${items.length === 1 ? "" : "s"}</span></div>
  ${items.length ? cards : empty}
  <script>
    for (const sel of document.querySelectorAll('select.variant')) {
      sel.addEventListener('change', () => { document.querySelector('.device[data-i="'+sel.dataset.i+'"] iframe').src = sel.value; });
    }
    for (const sel of document.querySelectorAll('select.bp:not(.variant)')) {
      const device = document.querySelector('.device[data-i="'+sel.dataset.i+'"]');
      const apply = (v) => {
        if (v === 'full') { device.style.width = '100%'; device.dataset.w = Math.round(device.getBoundingClientRect().width); }
        else { device.style.width = v + 'px'; device.dataset.w = v; }
      };
      sel.addEventListener('change', () => apply(sel.value === 'full' ? 'full' : Number(sel.value)));
      apply(Number(sel.value));
    }
    // Full-page reload when eds detects a block change (new blocks appear, too).
    try { new EventSource('/__eds_events').onmessage = () => location.reload(); } catch (e) { /* no SSE */ }
  </script>
</body>
</html>`;
}

export function buildOuter(opts: OuterOptions): string {
	const { blockName, breakpoints, variants, figmaUrl, frameRoute, placeholder } = opts;

	// Default to the widest Figma-referenced breakpoint, else the widest overall.
	const figmaBps = breakpoints.filter((b) => b.figma);
	const def = (figmaBps.length ? figmaBps : breakpoints).reduce(
		(m, b) => (b.width > m.width ? b : m),
		breakpoints[0],
	);

	const options = breakpoints
		.map(
			(b) =>
				`<option value="${b.width}"${b.width === def.width ? " selected" : ""}>${esc(b.label)}</option>`,
		)
		.join("\n      ");

	const figmaLink = figmaUrl
		? `<a class="figma-link" href="${esc(figmaUrl)}" target="_blank" rel="noopener">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
      Open in Figma
    </a>`
		: "";

	const hint = placeholder
		? `<span class="hint">sample text: add <code>blocks/${blockName}/_${blockName}.preview.html</code></span>`
		: "";
	const variantChoices = variantOptions(variants, frameRoute);
	const variantMenu = variantChoices
		? `<label class="label" for="variant" style="margin-left:8px">Variant</label>
    <select id="variant">${variantChoices}</select>`
		: "";

	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>eds preview: ${esc(blockName)}</title>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#1f1f1f;color:#eaeaea;font-family:ui-sans-serif,-apple-system,"Segoe UI",sans-serif}
  .bar{position:sticky;top:0;z-index:10;display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:12px 18px;font-size:13px;background:#141414;border-bottom:1px solid #333}
  .bar .label{color:#8a8a8a;font-weight:600}
  .bar .block{color:#e6e6e6;font-weight:700}
  select#bp,select#variant{appearance:none;cursor:pointer;color:#eaeaea;background:#232323;border:1px solid #3a3a3a;border-radius:8px;padding:7px 34px 7px 13px;font:inherit;font-size:12.5px;font-weight:600;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238a8a8a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center;background-size:14px}
  select#bp:hover,select#variant:hover{border-color:#6a6a6a;background-color:#2e2e2e}
  .hint{color:#8a8a8a;font-size:12px}
  .hint code{color:#bdbdbd}
  .figma-link{margin-left:auto;display:inline-flex;align-items:center;gap:7px;color:#cfcfcf;text-decoration:none;font-weight:600;font-size:12.5px;padding:7px 13px;border:1px solid #3a3a3a;border-radius:8px;background:#232323}
  .figma-link svg{width:15px;height:15px}
  .figma-link:hover{border-color:#6a6a6a;background:#2e2e2e;color:#fff}
  .stage{padding:30px 28px;display:flex;justify-content:center;overflow-x:auto}
  .device{position:relative;background:#fff;border:1px solid #000;transition:width .2s ease}
  .device::before{content:attr(data-w) "px";position:absolute;top:-20px;left:0;font-size:11px;color:#8a8a8a;font-family:ui-monospace,Menlo,monospace}
  iframe{display:block;width:100%;height:820px;border:0}
</style>
</head>
<body>
  <div class="bar">
    <span class="label">Block</span><span class="block">${esc(blockName)}</span>
    <label class="label" for="bp" style="margin-left:8px">Breakpoint</label>
    <select id="bp">
      ${options}
      <option value="full">Full width</option>
    </select>
    ${variantMenu}
    ${hint}
    ${figmaLink}
  </div>
  <div class="stage">
    <div class="device" id="device" data-w="${def.width}" style="width:${def.width}px">
      <iframe id="frame" src="${esc(frameRoute)}" title="${esc(blockName)} preview"></iframe>
    </div>
  </div>
  <script>
    const device = document.getElementById('device');
    const bp = document.getElementById('bp');
    function setWidth(w){
      if(w==='full'){device.style.width='100%';device.dataset.w=Math.round(device.getBoundingClientRect().width);}
      else{device.style.width=w+'px';device.dataset.w=w;}
    }
    bp.addEventListener('change',()=>setWidth(bp.value==='full'?'full':Number(bp.value)));
    setWidth(Number(bp.value));
    document.getElementById('variant')?.addEventListener('change',(e)=>{document.getElementById('frame').src=e.target.value;});
  </script>
</body>
</html>`;
}
