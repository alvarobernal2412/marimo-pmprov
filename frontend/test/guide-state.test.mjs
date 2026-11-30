// Tests of guide-state.ts, the pure logic behind the guide's page, run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [new URL("../src/guide-state.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const { stopRows, stopGroups, reachedLabel, sectionOpen, intersectBoxes, annotationsFound, popupPages, pinWords, controlOf, isArtifactRef, allReached } = await import(
  "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64")
);

const note = (id, granularity = "node", detail = null, artifactName = "whole map") => ({
  annotationId: id,
  title: id,
  note: "",
  tags: [],
  artifacts: [{ artifactId: "x", artifactName, granularity, detail }],
});
const byId = new Map(["a", "b", "c", "d"].map((id) => [id, note(id)]));
const guide = (current, reached = {}) => ({
  title: "Tour",
  stops: [
    { id: "s0", title: "Zero", goal: "g0", annotations: ["a"] },
    { id: "s1", title: "One", goal: "g1", annotations: ["b", "c"] },
    { id: "s2", title: "Two", goal: "g2", annotations: ["d"] },
  ],
  current,
  next: {},
  message: "",
  reached,
  counts: { steps: 0, detours: 0 },
});
const ids = (list) => list.map((x) => ("stop" in x ? x.annotation : x).annotationId);

test("stops below current are done, current is current, the rest are later", () => {
  assert.deepEqual(
    stopRows(guide(1)).map((r) => [r.index, r.title, r.goal, r.state]),
    [[0, "Zero", "g0", "done"], [1, "One", "g1", "current"], [2, "Two", "g2", "later"]],
  );
});

test("annotations found come newest stop first, each stop's annotations in recorded order, unknown ids skipped", () => {
  const found = annotationsFound(guide(3), byId);
  assert.deepEqual(ids(found), ["d", "b", "c", "a"]);
  assert.deepEqual(found.map((f) => f.stop), [2, 1, 1, 0]);
  const partial = new Map([["a", byId.get("a")], ["c", byId.get("c")]]);
  assert.deepEqual(ids(annotationsFound(guide(3), partial)), ["c", "a"]);
  assert.deepEqual(annotationsFound(guide(0), byId), []);
});

test("popup pages are the annotations of the stop just reached", () => {
  assert.deepEqual(ids(popupPages(guide(2, { stop: 1, token: 1 }), byId)), ["b", "c"]);
  assert.deepEqual(popupPages(guide(0), byId), []);
});

test("pin words for each granularity and for a whole-artifact ref", () => {
  assert.equal(pinWords(note("n", "trace", "A → K → L → Z")), "trace A → K → L → Z");
  assert.equal(pinWords(note("n", "node", "A → K")), "node A → K");
  assert.equal(pinWords(note("n", "link", "L -> K (K (1))")), "link L → K");
  assert.equal(pinWords(note("n", "chart_selection", null, "process_map")), "the whole process map");
  assert.equal(pinWords(note("n", "dataset", null, "event_log")), "the whole event log");
  assert.equal(pinWords({ ...note("n"), artifacts: [] }), "");
});

test("control and artifact refs are told apart", () => {
  assert.equal(controlOf({ control: "branch" }), "branch");
  assert.equal(controlOf({ artifactName: "m", granularity: "node", detail: null }), null);
  assert.equal(isArtifactRef({ artifactName: "m", granularity: "node", detail: null }), true);
  assert.equal(isArtifactRef({ control: "branch" }), false);
});

test("all reached once current is past the last stop", () => {
  assert.equal(allReached(guide(2)), false);
  assert.equal(allReached(guide(3)), true);
});

// pinOnPage (highlight.ts) says whether a note's pin is on the page now. The page is stood in for: `find` gives the artifact roots
// by name, `locate` what a ref pins in a root.
const highlight = await build({
  entryPoints: [new URL("../src/highlight.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const { pinOnPage } = await import("data:text/javascript;base64," + Buffer.from(highlight.outputFiles[0].text).toString("base64"));

const page = { process_map: [{ pins: { "trace A → K → L → Z": ["link 0", "link 1"] } }] };
const find = (names) => names.flatMap((name) => page[name] ?? []);
const locate = (root, granularity, detail) => root.pins[`${granularity} ${detail}`] ?? [];

test("a pin the map on the page holds is found", () => {
  assert.equal(pinOnPage({ artifactName: "process_map", granularity: "trace", detail: "A → K → L → Z" }, find, locate), "found");
});

test("a pin the map on the page does not hold is missing", () => {
  assert.equal(pinOnPage({ artifactName: "process_map", granularity: "trace", detail: "A → L → K → Z" }, find, locate), "missing");
});

test("a pin on an artifact that is not on the page has no artifact", () => {
  assert.equal(pinOnPage({ artifactName: "event_log", granularity: "column", detail: "case:concept:name" }, find, locate), "no-artifact");
});

test("a ref to the whole artifact is found when the artifact is on the page", () => {
  assert.equal(pinOnPage({ artifactName: "process_map", granularity: "chart_selection", detail: null }, find, locate), "found");
});

test("stop groups split the rows into reached, current and later", () => {
  const groups = stopGroups(stopRows(guide(1)));
  assert.deepEqual(groups.reached.map((r) => r.index), [0]);
  assert.equal(groups.current.index, 1);
  assert.deepEqual(groups.later.map((r) => r.index), [2]);
  const first = stopGroups(stopRows(guide(0)));
  assert.deepEqual([first.reached.length, first.current.index, first.later.length], [0, 0, 2]);
  const done = stopGroups(stopRows(guide(3)));
  assert.deepEqual([done.reached.length, done.current, done.later.length], [3, null, 0]);
});

test("the folded row counts the reached stops", () => {
  assert.equal(reachedLabel(1), "1 stop reached");
  assert.equal(reachedLabel(3), "3 stops reached");
});

test("sections default to open, the reached stops to folded, and a choice is kept", () => {
  assert.equal(sectionOpen(undefined, "timeline"), true);
  assert.equal(sectionOpen(undefined, "annotations"), true);
  assert.equal(sectionOpen({}, "reached"), false);
  assert.equal(sectionOpen({ reached: true, timeline: false }, "reached"), true);
  assert.equal(sectionOpen({ reached: true, timeline: false }, "timeline"), false);
});

test("a box is cut to the box that clips it, and is none when it lies outside", () => {
  const clip = { top: 0, left: 0, right: 100, bottom: 50 };
  assert.deepEqual(intersectBoxes({ top: -10, left: 20, right: 60, bottom: 20 }, clip), { top: 0, left: 20, right: 60, bottom: 20 });
  assert.equal(intersectBoxes({ top: 60, left: 20, right: 60, bottom: 80 }, clip), null);
  assert.equal(intersectBoxes({ top: 50, left: 20, right: 60, bottom: 80 }, clip), null);
});
