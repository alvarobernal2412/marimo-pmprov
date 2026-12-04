// Tests of watched-figure.ts's currentSelection, run with `npm test`. Elements are stood in for by plain objects: it only reads
// `dataset`. Waiting for the notebook (whenRecorded) reads the page and is checked in a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [new URL("../src/watched-figure.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const { currentSelection } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

const picture = { kind: "image", png: "new" };
const drawnAgain = { pending: false, pictured: true, tagged: { dataset: { pwArtifactId: "state-2", pwArtifactName: "process_map" } } };
const picked = { artifactId: "state-1", artifactName: "process_map", granularity: "link", detail: "a -> b", snapshot: { kind: "image", png: "old" }, figure: "map-1" };

test("a selection picked in a figure that was drawn again names the artifact the figure is now, with its picture", () => {
  const now = currentSelection(picked, drawnAgain, () => picture);
  assert.deepEqual(now, { ...picked, artifactId: "state-2", snapshot: picture });
  assert.equal(picked.artifactId, "state-1"); // the selection itself is not changed
});

test("what was picked in the figure is kept, and a figure without a picture yet has none", () => {
  const now = currentSelection(picked, drawnAgain, () => null);
  assert.equal(now.detail, "a -> b");
  assert.equal(now.granularity, "link");
  assert.equal(now.snapshot, null);
});

test("a selection is left as it is when its figure was not drawn again, is not on the page, or it was picked elsewhere", () => {
  const same = { pending: false, tagged: { dataset: { pwArtifactId: "state-1" } } };
  assert.equal(currentSelection(picked, same, () => picture), picked);
  assert.equal(currentSelection(picked, null, () => picture), picked);
  assert.equal(currentSelection(picked, { pending: true, tagged: null }, () => picture), picked);
  const table = { artifactId: "state-1", artifactName: "case_log", granularity: "dataset", detail: null };
  assert.equal(currentSelection(table, drawnAgain, () => picture), table);
  assert.deepEqual(currentSelection({}, drawnAgain, () => picture), {});
});

// A chart whose view is recorded without drawing it again (figure-view.ts): the artifact on the page stays the old one, and a
// `now_as` element (display.py) says what it is now.
const { whenRecorded, figureNow } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));
const viewed = (view, recorded) => ({
  pending: view,
  viewed: true,
  pictured: true,
  tagged: { dataset: { pwArtifactId: "state-1", pwArtifactName: "chart" } },
  recorded,
});
const nowAs = { dataset: { pwArtifactId: "state-2", pwArtifactName: "chart (viewed)", pwSnapshot: JSON.stringify({ kind: "image", png: "now" }) } };
const chart = { artifactId: "state-1", artifactName: "chart", granularity: "chart_selection", detail: null, figure: "c1" };

test("a selection in a chart whose view was recorded takes the id, name and snapshot of the now_as element", () => {
  const now = currentSelection(chart, viewed(false, nowAs), () => picture);
  assert.deepEqual(now, { ...chart, artifactId: "state-2", artifactName: "chart (viewed)", snapshot: picture });
});

test("a selection in a chart with no now_as element is left as it is", () => {
  assert.equal(currentSelection(chart, viewed(false, null), () => picture), chart);
});

// A small page: elements with a dataset and children, answering the attribute selectors the code asks (`[data-pw-x]`, `[data-pw-x="v"]`
// and lists of them) and "*", also over shadow roots (none here).
const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const matches = (element, selector) =>
  selector.split(",").some((one) => {
    const m = /^\[data-([a-z-]+)(?:="(.*)")?\]$/.exec(one.trim());
    if (!m) return false;
    const value = element.dataset[camel(m[1])];
    return value !== undefined && (m[2] === undefined || value === m[2]);
  });
const node = (dataset = {}, children = []) => {
  const self = {
    dataset,
    children,
    shadowRoot: null,
    all: () => children.flatMap((c) => [c, ...c.all()]),
    querySelectorAll: (selector) => (selector === "*" ? self.all() : self.all().filter((e) => matches(e, selector))),
    querySelector: (selector) => self.querySelectorAll(selector)[0] ?? null,
  };
  return self;
};

const recordedView = (artifact, id, view, extra = {}) =>
  node({ pwNowFor: artifact, pwArtifactId: id, pwArtifactName: `chart (${id})`, pwViewRecorded: view, ...extra });
const snap = (png) => JSON.stringify({ kind: "image", png });
const chartFrame = (dataset) => node({ pwView: "c1", ...dataset }, [node({ pwArtifactId: "state-1", pwArtifactName: "chart" })]);

const withPage = (children, run) => {
  const timers = [];
  const before = { document: globalThis.document, window: globalThis.window };
  globalThis.document = node({}, children);
  globalThis.window = { setInterval: (fn) => timers.push(fn) && timers.length, clearInterval: () => {} };
  try {
    return run(timers);
  } finally {
    globalThis.document = before.document;
    globalThis.window = before.window;
  }
};

test("figureNow of a data-pw-view frame gives the element that recorded the view the page shows, not an older one", () => {
  const older = recordedView("state-1", "state-2", '{"only":["a"]}');
  const newer = recordedView("state-1", "state-3", '{"hidden": ["b"]}', { pwSnapshot: snap("v2") });
  const frame = chartFrame({ pwViewNow: '{"hidden": ["b"]}', pwPending: "1" });
  withPage([frame, older, newer], () => {
    const now = figureNow("c1");
    assert.equal(now.viewed, true);
    assert.equal(now.pending, true);
    assert.equal(now.recorded, newer);
    assert.equal(now.pictured, true);
  });
  const reset = chartFrame({ pwViewNow: "{}" });
  withPage([reset, older, newer], () => assert.equal(figureNow("c1").recorded, null)); // nothing recorded "{}" yet: not a stale one
});

test("an annotation waits while the chart is pending, then takes the id, name and snapshot of the element that recorded the view", () => {
  const frame = chartFrame({ pwViewNow: '{"hidden": ["b"]}', pwPending: "1" });
  const record = recordedView("state-1", "state-2", '{"hidden": ["b"]}', { pwSnapshot: snap("v1") });
  withPage([frame, record], (timers) => {
    const calls = [];
    whenRecorded(() => chart, (id) => id === "state-2", () => calls.push("done"), () => calls.push("waiting"));
    assert.deepEqual(calls, ["waiting"]); // pending: it waits, although the record is already on the page
    delete frame.dataset.pwPending;
    timers[0]();
    assert.deepEqual(calls, ["waiting", "done"]);
    const now = currentSelection(chart, figureNow("c1"));
    assert.equal(now.artifactId, "state-2");
    assert.equal(now.artifactName, "chart (state-2)");
    assert.deepEqual(now.snapshot, { kind: "image", png: "v1" });
  });
});

test("after a reset to the empty view the annotation waits for its own record, not the previous view's", () => {
  const frame = chartFrame({ pwViewNow: "{}", pwPending: "1" });
  const previous = recordedView("state-1", "state-2", '{"hidden": ["b"]}', { pwSnapshot: snap("v1") });
  withPage([frame, previous], (timers) => {
    const calls = [];
    whenRecorded(() => chart, () => true, () => calls.push("done"), () => calls.push("waiting"));
    assert.deepEqual(calls, ["waiting"]);
    // the notebook records "{}": the element says so, and the watcher clears the mark
    const reset = recordedView("state-1", "state-3", "{}", { pwSnapshot: snap("v0") });
    globalThis.document.children.push(reset);
    delete frame.dataset.pwPending;
    timers[0]();
    assert.deepEqual(calls, ["waiting", "done"]);
    assert.equal(currentSelection(chart, figureNow("c1")).artifactId, "state-3");
  });
});

test("a chart whose view is not pending and was never recorded does not hold the annotation", () => {
  withPage([chartFrame({})], () => {
    const calls = [];
    whenRecorded(() => chart, () => true, () => calls.push("done"));
    assert.deepEqual(calls, ["done"]);
  });
});
