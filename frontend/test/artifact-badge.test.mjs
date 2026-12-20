// Tests of the "not shown now" mark on anchor chips (components/artifact-badge.ts), run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [new URL("../src/components/artifact-badge.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
// A chip is a tiny element; a root answers querySelectorAll with its chips. Elements are kept (never rebuilt) across a refresh.
const chip = () => {
  const attrs = new Set(["pw-artifact-badge"]);
  return {
    dataset: {}, title: "", textContent: "",
    set className(v) { attrs.clear(); v.split(/\s+/).filter(Boolean).forEach((c) => attrs.add(c)); },
    get className() { return [...attrs].join(" "); },
    classList: { add: (c) => attrs.add(c), remove: (c) => attrs.delete(c), contains: (c) => attrs.has(c) },
  };
};
globalThis.document = { createElement: chip };
const { artifactBadge, refreshBadges } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));
const rootOf = (...chips) => ({ querySelectorAll: () => chips });

const entry = (name) => ({ name, label: name.split("#")[0], kind: "table", cell: "c1", objectId: "o1", chartIndex: null, artifactId: "a-" + name });
const model = (host_names, names) => ({ get: (k) => (k === "host_names" ? host_names : k === "artifact_map" ? names.map(entry) : null) });
const ref = (artifactName, extra = {}) => ({ artifactId: "x", artifactName, granularity: "cell", detail: "table row 1, column a = 2", ...extra });
const MISSING = "pw-artifact-badge--missing";
const NORMAL = "df@2 · Cell: table row 1, column a = 2";
const shown = (names, r, host = true) => {
  const el = artifactBadge(r);
  refreshBadges(model(host, names), [rootOf(el)]);
  return el;
};

test("a freshly built chip reads as before", () => {
  const el = artifactBadge(ref("df@2#5ebf239c"));
  assert.equal(el.textContent, NORMAL);
  assert.ok(!el.className.includes(MISSING));
});

test("a name present in the map reads as before", () => {
  const el = shown(["df@2#5ebf239c"], ref("df@2#5ebf239c"));
  assert.equal(el.textContent, NORMAL);
  assert.ok(!el.className.includes(MISSING));
});

test("a name absent from the map reads not shown now, with the missing class", () => {
  const el = shown(["other"], ref("df@2#5ebf239c"));
  assert.equal(el.textContent, "df@2 · not shown now");
  assert.ok(el.className.includes(MISSING));
});

test("without host_names nothing changes, even when absent", () => {
  const el = shown([], ref("df@2#5ebf239c"), false);
  assert.equal(el.textContent, NORMAL);
  assert.ok(!el.className.includes(MISSING));
});

test("same label with another guard is not shown now", () => {
  assert.equal(shown(["df@2#6d160698"], ref("df@2#5ebf239c")).textContent, "df@2 · not shown now");
});

test("a map update changes the same chip in place, both ways", () => {
  const el = artifactBadge(ref("df@2#5ebf239c"));
  const root = rootOf(el);
  refreshBadges(model(true, []), [root]);
  assert.equal(el.textContent, "df@2 · not shown now");
  refreshBadges(model(true, ["df@2#5ebf239c"]), [root]);
  assert.equal(el.textContent, NORMAL);
  assert.ok(!el.className.includes(MISSING));
});

test("an anchor with no artifact name is never marked", () => {
  const el = shown([], ref("", { granularity: "dataset", detail: "" }));
  assert.ok(!el.className.includes(MISSING));
});

test("two panels do not affect each other", () => {
  const hosted = artifactBadge(ref("df@2#5ebf239c"));
  const plain = artifactBadge(ref("df@2#5ebf239c"));
  refreshBadges(model(true, []), [rootOf(hosted)]);
  refreshBadges(model(false, []), [rootOf(plain)]);
  assert.equal(hosted.textContent, "df@2 · not shown now");
  assert.equal(plain.textContent, NORMAL);
});
