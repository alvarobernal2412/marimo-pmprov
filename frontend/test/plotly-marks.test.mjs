// Tests of plotly-marks.ts, run with `npm test`: which part of a Plotly chart (a legend entry, a bar, a day of a calendar, one line of a
// WebGL trace) a point is on, its detail, and where that part is again from the detail. Plots are plain objects with a fake linear
// axis; how the outlines look is checked in a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [new URL("../src/plotly-marks.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const { markAt, shapeOf, valueText } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

// An axis as Plotly has it: `c2p` is the distance from `_offset` along the axis; on a y axis it runs down from the top, so that the
// first value of the range is at the bottom.
const axis = (kind, offset, length, [r0, r1], extra = {}) => ({
  _offset: offset,
  _length: length,
  range: [r0, r1],
  type: "linear",
  c2p: kind === "x" ? (v) => ((v - r0) / (r1 - r0)) * length : (v) => length * (1 - (v - r0) / (r1 - r0)),
  ...extra,
});

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
// In the browser Plotly gives a trace without a name the name "trace N" in `_fullData`; `_input` is the trace as the figure gave it.
const legendEntry = (name, box, given = { name }) => ({ __data__: [{ trace: { name, _input: given } }], getBBox: () => box, getCTM: () => IDENTITY });

// One helper for all the plots: `subplots` is [[id, xaxis, yaxis]], `traces` is [[_fullData entry, calcdata]], `legend` the entries of the
// legend (and `legendBox`, the box that is visible in it).
function plotOf({ subplots, traces, legend = [], legendBox = null }) {
  return {
    _fullLayout: { _plots: Object.fromEntries(subplots.map(([id, xaxis, yaxis]) => [id, { xaxis, yaxis }])) },
    _fullData: traces.map(([fullData]) => fullData),
    calcdata: traces.map(([, calc]) => calc),
    querySelectorAll: (selector) => (selector === "g.legend g.traces" ? legend : []),
    querySelector: (selector) => (selector === "g.legend rect.bg" && legendBox ? { getBBox: () => legendBox, getCTM: () => IDENTITY } : null),
  };
}

const round = (shape) => Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v]));
const MARCH_7 = "2016-03-07T00:00:00.000000000";
const MARCH_8 = "2016-03-08T00:00:00.000000000";

// Two stacked traces on a date axis: x pixels 60..140 and 160..240 (offset 50), y pixels 20 (value 10) to 220 (value 0).
function stackedBars({ upperVisible = true, legend = [], legendBox = null } = {}) {
  const xa = axis("x", 50, 400, [0, 400], { type: "date" });
  const ya = axis("y", 20, 200, [0, 10]);
  return plotOf({
    subplots: [["xy", xa, ya]],
    traces: [
      [
        { type: "bar", name: "A", _input: { name: "A" }, visible: true, x: [MARCH_7, MARCH_8], y: [3, 0] },
        [
          { p0: 10, p1: 90, s0: 0, s1: 3, i: 0 },
          { p0: 110, p1: 190, s0: 0, s1: 0, i: 1 },
        ],
      ],
      [
        { type: "bar", name: "B", _input: { name: "B" }, visible: upperVisible ? true : "legendonly", x: [MARCH_7], y: [4] },
        [{ p0: 10, p1: 90, s0: 3, s1: 7, i: 0 }],
      ],
    ],
    legend,
    legendBox,
  });
}

test("a point in a stacked bar's lower segment and in its upper segment gives each its own mark", () => {
  const plot = stackedBars();
  const lower = markAt(plot, 100, 190);
  assert.equal(lower.granularity, "bar");
  assert.equal(lower.detail, "2016-03-07 (A) = 3");
  assert.deepEqual(round(lower.shape), { kind: "rect", x: 60, y: 160, width: 80, height: 60 });
  const upper = markAt(plot, 100, 120);
  assert.equal(upper.detail, "2016-03-07 (B) = 4");
  assert.deepEqual(round(upper.shape), { kind: "rect", x: 60, y: 80, width: 80, height: 80 });
});

test("a bar of a trace without a name has no name in its detail, and the value is the one in the figure", () => {
  const xa = axis("x", 0, 100, [0, 10]);
  const ya = axis("y", 0, 100, [0, 100]);
  const plot = plotOf({
    subplots: [["xy", xa, ya]],
    traces: [
      [
        { type: "bar", name: "trace 0", _input: {}, visible: true, x: [2.5, 3.5], y: [40, 25.123456789] },
        [
          { p0: 2, p1: 3, s0: 0, s1: 40, i: 0 },
          { p0: 3, p1: 4, s0: 0, s1: 25.1, i: 1 },
        ],
      ],
    ],
  });
  assert.equal(markAt(plot, 25, 80).detail, "2.5 = 40");
  assert.equal(markAt(plot, 35, 90).detail, "3.5 = 25.1235");
});

test("a legend entry that only has the name Plotly gave its trace is not a series", () => {
  const plot = stackedBars({
    legend: [legendEntry("trace 0", { x: 500, y: 50, width: 80, height: 20 }, {}), legendEntry("A", { x: 500, y: 70, width: 80, height: 20 })],
    legendBox: { x: 490, y: 40, width: 100, height: 120 },
  });
  assert.equal(markAt(plot, 520, 60), null);
  assert.equal(shapeOf(plot, "series", "trace 0"), null);
  assert.equal(markAt(plot, 520, 80).detail, "A");
});

test("a trace the legend has hidden is never hit, and its bar has no shape", () => {
  const plot = stackedBars({ upperVisible: false });
  assert.equal(markAt(plot, 100, 120), null);
  assert.equal(shapeOf(plot, "bar", "2016-03-07 (B) = 4"), null);
  assert.ok(shapeOf(plot, "bar", "2016-03-07 (A) = 3"));
});

test("a bar with no height is not hit and has no shape", () => {
  const plot = stackedBars();
  assert.equal(markAt(plot, 200, 220), null);
  assert.equal(shapeOf(plot, "bar", "2016-03-08 (A) = 0"), null);
});

test("a bar partly out of the range is cut to the plot area and one wholly out of it has no shape", () => {
  const xa = axis("x", 50, 100, [0, 100]);
  const ya = axis("y", 20, 100, [0, 10]);
  const plot = plotOf({
    subplots: [["xy", xa, ya]],
    traces: [
      [
        { type: "bar", name: "A", visible: true, x: [90, 200], y: [5, 5] },
        [
          { p0: 80, p1: 120, s0: 0, s1: 5, i: 0 },
          { p0: 150, p1: 190, s0: 0, s1: 5, i: 1 },
        ],
      ],
    ],
  });
  assert.deepEqual(round(shapeOf(plot, "bar", "90 (A) = 5")), { kind: "rect", x: 130, y: 70, width: 20, height: 50 });
  assert.equal(shapeOf(plot, "bar", "200 (A) = 5"), null);
});

// A calendar: twelve month grids of 7 weekdays by 6 weeks on a 4 by 3 arrangement, with reversed y axes. A month's tiles are
// 180/7 pixels wide and 20 high.
function calendar({ custom = true, only = null } = {}) {
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const weeks = ["W1", "W2", "W3", "W4", "W5", "W6"];
  const subplots = [];
  const traces = [];
  for (let month = 1; month <= 12; month++) {
    if (only !== null && month !== only) continue;
    const col = (month - 1) % 4;
    const row = Math.floor((month - 1) / 4);
    const ids = month === 1 ? ["x", "y"] : [`x${month}`, `y${month}`];
    const xa = axis("x", 50 + col * 200, 180, [-0.5, 6.5]);
    const ya = axis("y", 20 + row * 150, 120, [5.5, -0.5]);
    const z = Array.from({ length: 6 }, () => Array(7).fill(NaN));
    const customdata = Array.from({ length: 6 }, () => Array(7).fill(null));
    const mm = String(month).padStart(2, "0");
    z[1][2] = 5; // a day with a value
    z[0][3] = 0; // a day without events
    customdata[1][2] = [`2016-${mm}-07`, 5];
    customdata[0][3] = [`2016-${mm}-01`, 0];
    subplots.push([ids.join(""), xa, ya]);
    traces.push([
      { type: "heatmap", visible: true, xaxis: ids[0], yaxis: ids[1], x: weekdays, y: weeks, z, ...(custom ? { customdata } : {}) },
      [{ x: [0, 1, 2, 3, 4, 5, 6], y: [0, 1, 2, 3, 4, 5], z }],
    ]);
  }
  return plotOf({ subplots, traces });
}

test("a day in the twelfth month of a calendar is found by its date, and its value is the one it was recorded with", () => {
  const plot = calendar();
  // the tile of the second week, third column: x 650 + 2.5 * 180 / 7, y 320 + 1.5 * 20
  const mark = markAt(plot, 650 + (2.5 * 180) / 7, 350);
  assert.equal(mark.granularity, "tile");
  assert.equal(mark.detail, "2016-12-07 = 5");
  assert.deepEqual(round(mark.shape), round({ kind: "rect", x: 650 + (2 * 180) / 7, y: 340, width: 180 / 7, height: 20 }));
  assert.equal(markAt(plot, 650 + (3.5 * 180) / 7, 330).detail, "2016-12-01 = 0");
});

test("a blank tile is not a mark", () => {
  assert.equal(markAt(calendar(), 650 + (0.5 * 180) / 7, 330), null);
});

test("a tile of a heatmap without customdata is named by its column and row, and the same name twice is no mark", () => {
  assert.equal(markAt(calendar({ custom: false }), 650 + (2.5 * 180) / 7, 350), null);
  assert.equal(markAt(calendar({ custom: false, only: 12 }), 650 + (2.5 * 180) / 7, 350).detail, "Wed, W2 = 5");
});

// The spectrum: one trace, a line per case from (x, 1) down to (x, 0), the lines separated by null; x pixels 50 + 40 * x, y pixels
// 36.667 (value 1) to 203.333 (value 0).
function spectrum({ customdata = ["c1", "c1", "c1", "c2", "c2", "c2"] } = {}) {
  const xa = axis("x", 50, 400, [0, 10]);
  const ya = axis("y", 20, 200, [-0.1, 1.1]);
  return plotOf({
    subplots: [["xy", xa, ya]],
    traces: [
      [
        {
          type: "scattergl",
          mode: "lines",
          visible: true,
          x: [0, 5, null, 1, 6, null],
          y: [1, 0, null, 1, 0, null],
          ...(customdata ? { customdata } : {}),
        },
        [{}],
      ],
    ],
  });
}

test("the line nearest to a point within 6 pixels is picked, and none beyond", () => {
  const plot = spectrum();
  const near = markAt(plot, 156, 120);
  assert.equal(near.granularity, "line");
  assert.equal(near.detail, "c1");
  assert.deepEqual(round(near.shape), round({ kind: "line", x1: 50, y1: 20 + (200 * 0.1) / 1.2, x2: 250, y2: 20 + (200 * 1.1) / 1.2 }));
  assert.equal(markAt(plot, 170, 120), null);
  assert.equal(markAt(plot, 185, 120).detail, "c2");
});

test("a line without customdata is not a target", () => {
  const plot = spectrum({ customdata: null });
  assert.equal(markAt(plot, 150, 120), null);
  assert.equal(shapeOf(plot, "line", "c1"), null);
});

test("a trace drawn as text or markers is never a line target", () => {
  const plot = spectrum();
  plot._fullData[0].mode = "markers";
  assert.equal(markAt(plot, 150, 120), null);
});

// the legend, in the SVG's pixels: three entries, the third scrolled out of the visible box
function withLegend() {
  return stackedBars({
    legend: [
      legendEntry("A", { x: 500, y: 50, width: 80, height: 20 }),
      legendEntry("B", { x: 500, y: 70, width: 80, height: 20 }),
      legendEntry("C", { x: 500, y: 400, width: 80, height: 20 }),
    ],
    legendBox: { x: 490, y: 40, width: 100, height: 120 },
  });
}

test("a legend entry is found by its box, and one scrolled out of view is not", () => {
  const plot = withLegend();
  const mark = markAt(plot, 520, 60);
  assert.equal(mark.granularity, "series");
  assert.equal(mark.detail, "A");
  assert.deepEqual(round(mark.shape), { kind: "rect", x: 500, y: 50, width: 80, height: 20 });
  assert.equal(markAt(plot, 520, 80).detail, "B");
  assert.equal(markAt(plot, 520, 410), null);
  assert.equal(shapeOf(plot, "series", "C"), null);
  assert.equal(shapeOf(plot, "series", "Nothing"), null);
});

test("the shape of each kind of detail is the shape it was found at", () => {
  const cases = [
    [withLegend(), 520, 60],
    [stackedBars(), 100, 190],
    [calendar(), 650 + (2.5 * 180) / 7, 350],
    [spectrum(), 156, 120],
  ];
  for (const [plot, x, y] of cases) {
    const mark = markAt(plot, x, y);
    assert.ok(mark);
    assert.deepEqual(shapeOf(plot, mark.granularity, mark.detail), mark.shape);
  }
});

test("two parts with the same detail are not told apart: no mark and no shape", () => {
  const xa = axis("x", 0, 100, [0, 10]);
  const ya = axis("y", 0, 100, [0, 100]);
  const twin = [{ type: "bar", visible: true, x: [2.5], y: [40] }, [{ p0: 2, p1: 3, s0: 0, s1: 40, i: 0 }]];
  const plot = plotOf({
    subplots: [["xy", xa, ya]],
    traces: [twin, [{ ...twin[0] }, [{ p0: 6, p1: 7, s0: 0, s1: 40, i: 0 }]]],
  });
  assert.equal(markAt(plot, 25, 80), null);
  assert.equal(markAt(plot, 65, 80), null);
  assert.equal(shapeOf(plot, "bar", "2.5 = 40"), null);
});

test("a Sankey plot has no parts: its own resolver keeps it", () => {
  const plot = plotOf({ subplots: [], traces: [[{ type: "sankey", visible: true }, [{}]]] });
  assert.equal(markAt(plot, 100, 100), null);
  assert.equal(shapeOf(plot, "node", "A"), null);
});

test("values are written as text the same way on both sides", () => {
  const cases = [
    ["2016-03-07T00:00:00.000000000", false, "2016-03-07"],
    ["2016-03-07", false, "2016-03-07"],
    ["2016-03-07T05:30:00", false, "2016-03-07 05:30"],
    ["2016-03-07 05:30:15.250", false, "2016-03-07 05:30:15"],
    ["2016-03-07T00:00:30Z", false, "2016-03-07 00:00:30"],
    [1457308800000, true, "2016-03-07"],
    [1457328600000, true, "2016-03-07 05:30"],
    [1457328615000, true, "2016-03-07 05:30:15"],
    [1457328600000, false, "1457328600000"],
    [1e18, true, "1000000000000000000"],
    [7, false, "7"],
    [-3, false, "-3"],
    [3.0, false, "3"],
    [1234567, false, "1234567"],
    [0.1 + 0.2, false, "0.3"],
    [2.718281828, false, "2.71828"],
    [1234567.5, false, "1234570"],
    [0.000123456789, false, "0.000123457"],
    [1.23456789e-7, false, "0.000000123457"],
    [1e21, false, "1000000000000000000000"],
    [-0, false, "0"],
    ["Mon", false, "Mon"],
    ["W2", false, "W2"],
    ["2016-03-07 and more", false, "2016-03-07 and more"],
    [true, false, "true"],
    [null, false, ""],
    [undefined, false, ""],
  ];
  for (const [value, date, text] of cases) assert.equal(valueText(value, date), text, `${String(value)} (date: ${date})`);
});
