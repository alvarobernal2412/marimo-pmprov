// Tests of figure-view.ts (the view of a Plotly chart, see figure_view.py), run with `npm test`. A plot is stood in for by a plain
// object with `data` and `_fullLayout`. The same cases are run on the copy of `viewOf` that the widget's browser code carries.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [new URL("../src/figure-view.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const mod = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

// the copy in the widget: the text between its two markers
const python = readFileSync(new URL("../../provenance_widget/figure_view.py", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "utf8");
const copy = python.split("// viewOf begin")[1].split("// viewOf end")[1 - 1];
const copied = new Function(`${copy}; return { viewOf, drawnOf, canon, settle, freshState, freshChart, touch, observe, stale };`)();

const names = Array.from({ length: 26 }, (_, i) => `act ${i}`);
const traces = (visible = {}) => names.map((name) => ({ name, visible: visible[name] }));
const plot = (visible = {}, axes = {}) => ({ data: traces(visible), _fullLayout: axes });
const auto = (extra = {}) => ({ autorange: true, range: [0, 10], ...extra });

for (const [label, api] of [["figure-view.ts", mod], ["the widget's copy", copied]]) {
  const { viewOf, drawnOf, settle, freshState, canon, freshChart, touch, observe, stale } = api;
  const seeing = (p, applied = {}) => viewOf(p, drawnOf(p, applied));

  test(`${label}: an untouched plot has the empty view`, () => {
    const p = plot({}, { xaxis: auto(), yaxis: auto() });
    assert.equal(seeing(p), "{}");
  });

  test(`${label}: a double-click isolating one of 26 names reports only, a click on one reports hidden`, () => {
    const only = Object.fromEntries(names.map((n) => [n, n === "act 3" ? true : "legendonly"]));
    const p = plot({}, { xaxis: auto() });
    const drawn = drawnOf(p, {});
    assert.equal(viewOf(plot(only, { xaxis: auto() }), drawn), '{"only": ["act 3"]}');
    assert.equal(viewOf(plot({ "act 7": "legendonly" }, { xaxis: auto() }), drawn), '{"hidden": ["act 7"]}');
    assert.equal(viewOf(plot({ "act 7": false }, {}), drawn), '{"hidden": ["act 7"]}');
  });

  test(`${label}: ranges are reported only for axes whose autorange became false`, () => {
    const drawn = drawnOf(plot({}, { xaxis: auto(), yaxis: auto(), xaxis2: auto() }), {});
    const zoomed = plot({}, { xaxis: auto({ autorange: false, range: Float64Array.of(1, 2) }), yaxis: auto(), xaxis2: auto() });
    assert.equal(viewOf(zoomed, drawn), '{"ranges": {"xaxis": [1, 2]}}');
  });

  test(`${label}: a reversed heatmap axis, and a fixed range nobody touched, are not changes`, () => {
    const p = plot({}, { xaxis: auto(), yaxis: auto({ autorange: "reversed" }), xaxis3: { autorange: false, range: ["a", "b"] } });
    assert.equal(seeing(p), "{}");
  });

  test(`${label}: zooming a fixed range again is a change, and a reset gives the empty view again`, () => {
    const fixed = plot({}, { yaxis: { autorange: false, range: [0, 5] } });
    const drawn = drawnOf(fixed, {});
    assert.equal(viewOf(plot({}, { yaxis: { autorange: false, range: [1, 2] } }), drawn), '{"ranges": {"yaxis": [1, 2]}}');
    const start = plot({}, { xaxis: auto() });
    const d = drawnOf(start, {});
    assert.equal(viewOf(plot({}, { xaxis: auto({ autorange: false, range: ["2016-03-01", "2016-04-01"] }) }), d), '{"ranges": {"xaxis": ["2016-03-01", "2016-04-01"]}}');
    assert.equal(viewOf(plot({}, { xaxis: auto() }), d), "{}");
  });

  test(`${label}: a plot drawn with a view reports that view unchanged, and showing everything again is "hidden": []`, () => {
    const applied = { only: ["act 3"], ranges: { xaxis: [1, 2] } };
    const shown = plot(Object.fromEntries(names.map((n) => [n, n === "act 3" ? true : "legendonly"])), { xaxis: auto({ autorange: false, range: [1, 2] }) });
    assert.equal(seeing(shown, applied), '{"only": ["act 3"], "ranges": {"xaxis": [1, 2]}}');
    assert.equal(viewOf(plot({}, { xaxis: auto() }), drawnOf(shown, applied)), `{"hidden": []}`); // the figure as drawn is unknown: it says every entry is shown
  });

  test(`${label}: showing every entry again on a chart drawn with hidden ones is the view "hidden": []`, () => {
    const fixed = plot({ "act 1": "legendonly", "act 2": "legendonly" }, { xaxis: auto() });
    const drawn = drawnOf(fixed, {});
    assert.equal(viewOf(fixed, drawn), "{}");
    assert.equal(viewOf(plot({}, { xaxis: auto() }), drawn), '{"hidden": []}');
  });

  test(`${label}: two different isolations of 26 long names differ in their first 200 characters`, () => {
    const long = (n) => `Activity number ${n} with a rather long descriptive name that goes on`;
    const many = Array.from({ length: 26 }, (_, i) => ({ name: long(i) }));
    const isolate = (kept) => ({ data: many.map((t) => ({ name: t.name, visible: t.name === long(kept) ? true : "legendonly" })), _fullLayout: {} });
    const drawn = drawnOf({ data: many, _fullLayout: {} }, {});
    const a = viewOf(isolate(1), drawn);
    const b = viewOf(isolate(2), drawn);
    assert.ok(a.startsWith(`{"only": [`));
    assert.notEqual(a.slice(0, 200), b.slice(0, 200));
  });

  test(`${label}: a chart restored with a view that names the legend gives exactly that view, untouched, and never tells`, () => {
    const everyone = (shown) => plot(Object.fromEntries(names.map((n) => [n, shown(n) ? true : "legendonly"])), { xaxis: auto() });
    const cases = [
      ['{"hidden": []}', plot({}, { xaxis: auto() })],
      ['{"only": ["act 3"]}', everyone((n) => n === "act 3")],
      ['{"hidden": ["act 1"]}', plot({ "act 1": "legendonly" }, { xaxis: auto() })],
    ];
    for (const [applied, page] of cases) {
      const drawn = drawnOf(page, JSON.parse(applied));
      const shown = viewOf(page, drawn);
      assert.equal(shown, applied);
      const s = freshState(canon(applied), 0);
      for (const time of [0, 500, 1000, 5000]) assert.deepEqual(settle(s, shown, [], time, 0), { tell: false, pending: false });
    }
  });

  test(`${label}: everything shown again after a restored isolation is the view "hidden": [], not the empty one`, () => {
    const isolated = plot(Object.fromEntries(names.map((n) => [n, n === "act 3" ? true : "legendonly"])), { xaxis: auto() });
    const drawn = drawnOf(isolated, { only: ["act 3"] });
    assert.equal(viewOf(plot({}, { xaxis: auto() }), drawn), '{"hidden": []}');
  });

  test(`${label}: a chart restored with only ranges, untouched, gives itself`, () => {
    const page = plot({}, { xaxis: auto({ autorange: false, range: [1, 2] }), yaxis: auto() });
    const applied = { ranges: { xaxis: [1, 2] } };
    assert.equal(viewOf(page, drawnOf(page, applied)), '{"ranges": {"xaxis": [1, 2]}}');
  });

  // The notebook draws a chart again: the new attributes are on the page first and Plotly draws a moment later, so for a while the
  // page has the new artifact and the OLD layout. A view changes only by what the student does in that chart.
  const oldIds = () => ({ data: { drawing: "old" }, full: { drawing: "old" } });
  const newIds = () => ({ data: { drawing: "new" }, full: { drawing: "new" } });
  const fixedX = (range) => plot({}, { xaxis: { autorange: false, range } });
  const seeAll = (chart, page, applied, ids, from, to, recorded = []) => {
    const results = [];
    for (let time = from; time <= to; time += 250) results.push(observe(chart, page, applied, ids, recorded, time, 0));
    return results;
  };

  test(`${label}: a chart drawn again with other fixed ranges, seen old layout first, has no view, is not pending and tells nothing`, () => {
    const before = freshChart("s1", oldIds(), null, 0);
    seeAll(before, fixedX([1, 2]), {}, before.ids, 0, 500);
    const after = freshChart("s2", before.ids, before, 1000);
    const ids = newIds();
    const results = [...seeAll(after, fixedX([1, 2]), {}, before.ids, 1000, 2000), ...seeAll(after, fixedX([5, 6]), {}, ids, 2250, 6000)];
    for (const r of results) assert.deepEqual([r.view, r.tell, r.pending], ["{}", false, false]);
  });

  test(`${label}: the same for legend states: the old drawing's hidden entries are not the student's view of the new one`, () => {
    const before = freshChart("s1", oldIds(), null, 0);
    seeAll(before, plot({ "act 1": "legendonly" }, {}), {}, before.ids, 0, 500);
    const after = freshChart("s2", before.ids, before, 1000);
    const results = [
      ...seeAll(after, plot({ "act 1": "legendonly" }, {}), {}, before.ids, 1000, 2000),
      ...seeAll(after, plot({ "act 2": "legendonly" }, {}), {}, newIds(), 2250, 6000),
    ];
    for (const r of results) assert.deepEqual([r.view, r.tell, r.pending], ["{}", false, false]);
  });

  test(`${label}: a real zoom after a redraw is told and pending, against the layout as it was just before the first input`, () => {
    const before = freshChart("s1", oldIds(), null, 0);
    const after = freshChart("s2", before.ids, before, 1000);
    const ids = newIds();
    seeAll(after, fixedX([1, 2]), {}, before.ids, 1000, 2000);
    seeAll(after, fixedX([5, 6]), {}, ids, 2250, 3000);  // drawn: the layout is now the new one
    assert.equal(touch(after, fixedX([5, 6]), {}, ids, 3100), true);  // the first input: the baseline is taken here, synchronously
    const zoomed = fixedX([7, 8]);
    assert.deepEqual(observe(after, zoomed, {}, ids, [], 3200, 0), { view: '{"ranges": {"xaxis": [7, 8]}}', tell: false, pending: true });
    assert.deepEqual(observe(after, zoomed, {}, ids, [], 3700, 0), { view: '{"ranges": {"xaxis": [7, 8]}}', tell: true, pending: true });
  });

  test(`${label}: a double-click directly after a redraw is told as the isolation, not as the single click before it`, () => {
    const before = freshChart("s1", oldIds(), null, 0);
    const after = freshChart("s2", before.ids, before, 1000);
    const ids = newIds();
    observe(after, plot({}, {}), {}, ids, [], 1000, 0);
    assert.equal(touch(after, plot({}, {}), {}, ids, 1100), true);
    const single = plot({ "act 1": "legendonly" }, {});
    const only = plot(Object.fromEntries(names.map((n) => [n, n === "act 1" ? true : "legendonly"])), {});
    assert.equal(observe(after, single, {}, ids, [], 1150, 0).tell, false);
    assert.equal(observe(after, single, {}, ids, [], 1400, 0).tell, false);  // 250 ms: still inside the single-click state
    assert.equal(observe(after, only, {}, ids, [], 1450, 0).tell, false);
    const done = observe(after, only, {}, ids, [], 1900, 0);
    assert.deepEqual([done.view, done.tell, done.pending], ['{"only": ["act 1"]}', true, true]);
  });

  test(`${label}: an untouched restored chart tells nothing and is never pending, however often it is looked at`, () => {
    const applied = { only: ["act 3"], ranges: { xaxis: [1, 2] } };
    const page = plot(Object.fromEntries(names.map((n) => [n, n === "act 3" ? true : "legendonly"])), { xaxis: auto({ autorange: false, range: [1, 2] }) });
    const chart = freshChart("s1", newIds(), null, 0);
    for (const r of seeAll(chart, page, applied, chart.ids, 0, 8000)) {
      assert.deepEqual([r.view, r.tell, r.pending], ['{"only": ["act 3"], "ranges": {"xaxis": [1, 2]}}', false, false]);
    }
  });

  test(`${label}: input while the page still has the old drawing does not count for the new one`, () => {
    const before = freshChart("s1", oldIds(), null, 0);
    const after = freshChart("s2", before.ids, before, 1000);
    assert.equal(stale(after, before.ids, 1100), true);
    assert.equal(touch(after, fixedX([1, 2]), {}, before.ids, 1100), false);  // the old drawing: not an input in the new chart
    assert.equal(after.touched, false);
    assert.equal(touch(after, fixedX([1, 2]), {}, newIds(), 1200), true);  // drawn since
    // a notebook whose redraw leaves the plot as it is must not lose the student's input for ever
    const same = freshChart("s2", before.ids, before, 1000);
    assert.equal(touch(same, fixedX([1, 2]), {}, before.ids, 1000 + 4000), true);
  });

  test(`${label}: input in a chart before it was drawn again does not count for the new drawing`, () => {
    const before = freshChart("s1", oldIds(), null, 0);
    assert.equal(touch(before, plot({}, {}), {}, before.ids, 100), true);
    assert.equal(freshChart("s2", before.ids, before, 1000).touched, false);
  });

  test(`${label}: a change is told only when the view stayed the same for 400 ms, by the clock`, () => {
    const s = freshState("{}", 0);
    const hide = '{"hidden": ["X"]}', only = '{"only": ["Y"]}';
    assert.deepEqual(settle(s, hide, [], 100, 0), { tell: false, pending: true });  // the single-click state of a double-click
    assert.equal(settle(s, hide, [], 350, 0).tell, false);  // two looks, but not 400 ms yet
    assert.equal(settle(s, only, [], 420, 0).tell, false);  // it became the real one
    assert.equal(settle(s, only, [], 700, 0).tell, false);  // 280 ms since it changed
    assert.deepEqual(settle(s, only, [], 830, 0), { tell: true, pending: true });  // told, not recorded yet
    assert.equal(settle(s, only, [], 900, 0).tell, false);  // once
    assert.deepEqual(settle(s, only, [canon(only)], 1000, 0), { tell: false, pending: false });  // recorded
  });

  test(`${label}: after a reset to the base the chart stays pending until the notebook recorded that view`, () => {
    const s = freshState("{}", 0);
    const v1 = '{"hidden": ["X"]}';
    settle(s, v1, [], 0, 0);
    settle(s, v1, [canon(v1)], 500, 0);
    assert.deepEqual(settle(s, "{}", [canon(v1)], 600, 0), { tell: false, pending: true });
    assert.deepEqual(settle(s, "{}", [canon(v1)], 1100, 0), { tell: true, pending: true });
    assert.equal(settle(s, "{}", [canon(v1), "{}"], 1200, 0).pending, false);
  });

  test(`${label}: a chart that never told anything is not pending, restored and untouched included, and a click marks it for a while`, () => {
    const s = freshState('{"only": ["A"]}', 0);
    assert.deepEqual(settle(s, '{"only": ["A"]}', [], 5000, 0), { tell: false, pending: false });
    assert.equal(settle(s, '{"only": ["A"]}', [], 5100, 6000).pending, true);  // a pointer went up a moment ago
    const quick = freshState("{}", 0);
    settle(quick, '{"hidden": ["X"]}', [], 10, 0);
    assert.deepEqual(settle(quick, "{}", [], 20, 0), { tell: false, pending: false });  // undone before it was told: nothing to wait for
  });

  test(`${label}: a notebook that never records stops holding the annotation after 180 s`, () => {
    const s = freshState("{}", 0);
    assert.equal(settle(s, '{"hidden": ["X"]}', [], 1000, 0).pending, true);
    assert.equal(settle(s, '{"hidden": ["X"]}', [], 1000 + 180000, 0).pending, false);
  });

  test(`${label}: views are compared as the same JSON whatever the spacing`, () => {
    assert.equal(api.canon('{"only":["é"]}'), api.canon('{"only": ["\u00e9"]}'));
    assert.equal(api.canon("no json"), null);
  });
}

test("nowFor finds the element a notebook made for an artifact, also inside a shadow root, and one with the view it was told", () => {
  const holder = { dataset: { pwNowFor: "s1", pwViewRecorded: '{"only":["a"]}' }, shadowRoot: null };
  const host = { dataset: {}, shadowRoot: { querySelectorAll: (s) => (s === "*" ? [] : [holder]) } };
  const page = { querySelectorAll: (s) => (s === "*" ? [host] : []) };
  assert.equal(mod.nowFor("s1", page), holder);
  assert.equal(mod.nowFor("s1", page, '{"only": ["a"]}'), holder);
  assert.equal(mod.nowFor("s1", page, "{}"), null);
  assert.equal(mod.nowFor("s2", page), null);
  // with no known current view the last one on the page is taken: a notebook adds the newest record last
  const older = { dataset: { pwNowFor: "s1", pwViewRecorded: "{}" }, shadowRoot: null };
  assert.equal(mod.nowFor("s1", { querySelectorAll: (s) => (s === "*" ? [] : [older, holder]) }), holder);
});
