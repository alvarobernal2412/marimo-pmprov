// Tests of the "not found" mark on anchor chips (components/artifact-badge.ts), run with `npm test`.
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
globalThis.document = {
  createElement: () => ({ className: "", textContent: "", dataset: {}, title: "" }),
};
const { artifactBadge, syncPresentNames } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

const entry = (name) => ({ name, label: name.split("#")[0], kind: "table", cell: "c1", objectId: "o1", chartIndex: null, artifactId: "a-" + name });
const model = (host_names, names) => ({ get: (k) => (k === "host_names" ? host_names : k === "artifact_map" ? names.map(entry) : null) });
const ref = (artifactName, extra = {}) => ({ artifactId: "x", artifactName, granularity: "cell", detail: "table row 1, column a = 2", ...extra });
const MISSING = "pw-artifact-badge--missing";

test("a name present in the map reads as before", () => {
  syncPresentNames(model(true, ["df@2#5ebf239c"]));
  const el = artifactBadge(ref("df@2#5ebf239c"));
  assert.equal(el.textContent, "df@2 · Cell: table row 1, column a = 2");
  assert.ok(!el.className.includes(MISSING));
});

test("a name absent from the map reads not found, with the missing class", () => {
  syncPresentNames(model(true, ["other"]));
  const el = artifactBadge(ref("df@2#5ebf239c"));
  assert.equal(el.textContent, "df@2 · not found");
  assert.ok(el.className.includes(MISSING));
});

test("without host_names nothing changes, even when absent", () => {
  syncPresentNames(model(false, []));
  const el = artifactBadge(ref("df@2#5ebf239c"));
  assert.equal(el.textContent, "df@2 · Cell: table row 1, column a = 2");
  assert.ok(!el.className.includes(MISSING));
});

test("same label with another guard is not found", () => {
  syncPresentNames(model(true, ["df@2#6d160698"]));
  assert.equal(artifactBadge(ref("df@2#5ebf239c")).textContent, "df@2 · not found");
});

test("a map update with the name clears the mark", () => {
  syncPresentNames(model(true, []));
  assert.equal(artifactBadge(ref("df@2#5ebf239c")).textContent, "df@2 · not found");
  syncPresentNames(model(true, ["df@2#5ebf239c"]));
  assert.ok(!artifactBadge(ref("df@2#5ebf239c")).className.includes(MISSING));
});

test("an anchor with no artifact name is never marked", () => {
  syncPresentNames(model(true, []));
  const el = artifactBadge(ref("", { granularity: "dataset", detail: "" }));
  assert.ok(!el.className.includes(MISSING));
});
