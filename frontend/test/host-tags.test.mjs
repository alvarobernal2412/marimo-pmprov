// Tests of host-tags.ts, run with `npm test`. The page is a tiny stand-in DOM (tags, attributes, classes, parents, and the few
// selectors the module asks for); how the tags behave in a real browser is checked there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [new URL("../src/host-tags.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const { applyHostTags, labelOf, locate, parseHostMap, plainCharts } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

class El {
  constructor(tag, attrs = {}, parent = null) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = parent;
  }
  get parentElement() { return this.parent && this.parent.tagName !== "ROOT" ? this.parent : null; }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  removeAttribute(n) { delete this.attrs[n]; }
  hasAttribute(n) { return n in this.attrs; }
  get classList() {
    const el = this;
    const list = () => (el.attrs.class ?? "").split(/\s+/).filter(Boolean);
    return {
      contains: (c) => list().includes(c),
      add: (c) => { if (!list().includes(c)) el.attrs.class = [...list(), c].join(" "); },
      remove: (c) => { const rest = list().filter((x) => x !== c); if (rest.length) el.attrs.class = rest.join(" "); else delete el.attrs.class; },
    };
  }
  matches(selector) {
    return selector.split(",").some((part) => {
      const m = part.trim().match(/^([a-z-]+)?(#[\w-]+)?(\.[\w-]+)?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/);
      if (!m) throw new Error("shim cannot match " + part);
      const [, tag, id, cls, attr, value] = m;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      if (id && this.attrs.id !== id.slice(1)) return false;
      if (cls && !this.classList.contains(cls.slice(1))) return false;
      if (attr && !(attr in this.attrs)) return false;
      if (attr && value !== undefined && this.attrs[attr] !== value) return false;
      return true;
    });
  }
  closest(selector) {
    for (let el = this; el; el = el.parent) if (el.matches?.(selector)) return el;
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (el) => { for (const c of el.children) { if (c.matches(selector)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

// <tag attr="v" ...>children</tag> or <tag ...></tag>; enough for the pages below
function page(html) {
  const root = new El("root");
  let at = root;
  for (const m of html.matchAll(/<(\/?)([a-z-]+)((?:\s+[\w-]+="[^"]*")*)\s*>/g)) {
    if (m[1]) { at = at.parent; continue; }
    const attrs = Object.fromEntries([...m[3].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
    const el = new El(m[2], attrs, at);
    at.children.push(el);
    at = el;
  }
  return root;
}
const entry = (o) => ({ name: "x", label: "x", kind: "table", cell: "Hbol", objectId: null, chartIndex: null, artifactId: "id-" + o.name, ...o });

test("a table is tagged by object id and a chart by its position in the cell output", () => {
  const doc = page(`<div id="output-Hbol"><marimo-ui-element object-id="Hbol-0"><marimo-table></marimo-table></marimo-ui-element>
                    <marimo-vega></marimo-vega><marimo-plotly></marimo-plotly></div>`);
  const n = applyHostTags(doc, [entry({ name: "fines", kind: "table", cell: "Hbol", objectId: "Hbol-0" }),
                                entry({ name: "chart@Hbol.2#ab12cd34", kind: "chart", cell: "Hbol", chartIndex: 1 })]);
  assert.equal(n, 2);
  const table = doc.querySelector('[object-id="Hbol-0"]');
  assert.equal(table.getAttribute("data-pw-artifact-name"), "fines");
  assert.equal(table.getAttribute("data-pw-artifact-id"), "id-fines");
  assert.equal(table.getAttribute("data-pw-granularity"), "dataset");
  assert.equal(table.getAttribute("data-pw-host"), "1");
  assert.ok(table.classList.contains("pw-annotatable"));
  const plotly = doc.querySelector("marimo-plotly");
  assert.equal(plotly.getAttribute("data-pw-granularity"), "chart_selection");
  assert.equal(plotly.getAttribute("data-pw-artifact-name"), "chart@Hbol.2#ab12cd34");
  assert.equal(doc.querySelector("marimo-vega").getAttribute("data-pw-host"), null);
});

test("a chart inside a marimo-ui-element is not counted by position", () => {
  const doc = page(`<div id="output-Hbol"><marimo-ui-element object-id="Hbol-0"><marimo-vega></marimo-vega></marimo-ui-element><marimo-vega></marimo-vega></div>`);
  const found = locate(doc, entry({ name: "c", kind: "chart", chartIndex: 0 }));
  assert.equal(found.parent.getAttribute("id"), "output-Hbol");
  assert.equal(locate(doc, entry({ name: "c", kind: "chart", chartIndex: 1 })), null);
});

const chartsOf = (html) => plainCharts(page(`<div id="output-Hbol">${html}</div>`).children[0]);

test("an hstack of an Altair and a Plotly chart counts the mime renderer first, then the plotly", () => {
  const doc = page(`<div id="output-Hbol"><marimo-mime-renderer data-mime="application/vnd.vegalite.v5+json"></marimo-mime-renderer><marimo-plotly></marimo-plotly></div>`);
  assert.equal(locate(doc, entry({ name: "a", kind: "chart", chartIndex: 0 })).tagName, "MARIMO-MIME-RENDERER");
  assert.equal(locate(doc, entry({ name: "b", kind: "chart", chartIndex: 1 })).tagName, "MARIMO-PLOTLY");
});

test("a bare vega-embed output is chart 0", () => {
  const doc = page(`<div id="output-Hbol"><div class="vega-embed"></div></div>`);
  assert.equal(locate(doc, entry({ name: "a", kind: "chart", chartIndex: 0 })).tagName, "DIV");
});

test("an iframe counts only when its srcdoc holds plotly", () => {
  const found = chartsOf(`<iframe srcdoc="<div class=plotly-graph-div>"></iframe><iframe srcdoc="<p>hello</p>"></iframe>`);
  assert.equal(found.length, 1);
  assert.match(found[0].getAttribute("srcdoc"), /plotly/);
});

test("a mime renderer that is not vega-lite or plotly is not a chart", () => {
  assert.equal(chartsOf(`<marimo-mime-renderer data-mime="text/markdown"></marimo-mime-renderer>`).length, 0);
});

test("a chart inside a marimo-ui-element is not a plain chart", () => {
  assert.equal(chartsOf(`<marimo-ui-element object-id="Hbol-0"><div class="vega-embed"></div><marimo-plotly></marimo-plotly></marimo-ui-element>`).length, 0);
});

test("a vega-embed inside a marimo-vega is counted once", () => {
  const found = chartsOf(`<marimo-vega><div class="vega-embed"></div></marimo-vega>`);
  assert.equal(found.length, 1);
  assert.equal(found[0].tagName, "MARIMO-VEGA");
});

test("a show_table wrapper keeps its own tag", () => {
  const doc = page(`<div id="output-Hbol"><div class="pw-annotatable" data-pw-artifact-name="log.events"><marimo-ui-element object-id="Hbol-0"></marimo-ui-element></div></div>`);
  assert.equal(applyHostTags(doc, [entry({ name: "log", objectId: "Hbol-0" })]), 0);
  assert.equal(doc.querySelector("marimo-ui-element").getAttribute("data-pw-host"), null);
  assert.equal(doc.querySelector(".pw-annotatable").getAttribute("data-pw-artifact-name"), "log.events");
});

test("tags of names that left the map are removed, and applying twice changes nothing", () => {
  const doc = page(`<div id="output-Hbol"><marimo-ui-element object-id="Hbol-0"></marimo-ui-element><marimo-vega></marimo-vega></div>`);
  const both = [entry({ name: "fines", objectId: "Hbol-0" }), entry({ name: "c", kind: "chart", chartIndex: 0 })];
  assert.equal(applyHostTags(doc, both), 2);
  assert.equal(applyHostTags(doc, both), 0);
  assert.equal(applyHostTags(doc, [both[0]]), 1);
  const chart = doc.querySelector("marimo-vega");
  assert.equal(chart.getAttribute("data-pw-host"), null);
  assert.equal(chart.getAttribute("data-pw-artifact-name"), null);
  assert.equal(chart.classList.contains("pw-annotatable"), false);
  assert.equal(doc.querySelector("marimo-ui-element").getAttribute("data-pw-artifact-name"), "fines");
});

test("a changed name or id on a tagged element is updated", () => {
  const doc = page(`<div id="output-Hbol"><marimo-ui-element object-id="Hbol-0"></marimo-ui-element></div>`);
  applyHostTags(doc, [entry({ name: "a", objectId: "Hbol-0" })]);
  assert.equal(applyHostTags(doc, [entry({ name: "b", objectId: "Hbol-0" })]), 1);
  assert.equal(doc.querySelector("marimo-ui-element").getAttribute("data-pw-artifact-name"), "b");
});

test("labelOf drops the guard", () => {
  assert.equal(labelOf("df@2#3fa9c1d0"), "df@2");
  assert.equal(labelOf("fines"), "fines");
});

test("parseHostMap drops malformed entries", () => {
  const good = entry({ name: "fines", objectId: "Hbol-0" });
  assert.deepEqual(parseHostMap([good, { ...good, name: undefined }, { ...good, kind: "x" }, { ...good, objectId: 3 }, null, "s"]), [good]);
  assert.deepEqual(parseHostMap("nope"), []);
});
