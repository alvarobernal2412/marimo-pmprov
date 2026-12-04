// Parts of a Plotly chart that a note can be anchored to: a legend entry (`series`), one bar (`bar`), one tile of a heatmap such as a
// day of a calendar (`tile`), one line of a WebGL line chart (`line`). Plotly covers the plot area with a drag layer, and heatmaps and
// WebGL lines have no element per mark, so a part is found by geometry: the traces of the plot (`_fullData`, decoded, and `calcdata`)
// and the axes of their subplot (`_fullLayout._plots`, `c2p`), in the pixels of the chart's SVG.
//
// The detail of a part is text built from the figure (see `valueText`), never parsed back: to find a part again, the details of all
// the parts of its kind are built and compared with the recorded one. Two parts with the same detail cannot be told apart, so they
// are no part at all (null), and the caller marks the whole chart.
//
//   series  <trace name>                                   the legend entry
//   bar     <x> (<trace name>) = <y>                       no " (<trace name>)" for a trace without a name
//   tile    <customdata[0], else "x, y"> = <value>         the value is customdata[1], else z
//   line    <customdata of its first point>                a line without customdata is not a target
//
// Outlines are drawn in the overlay of the chart's SVG (overlay.ts), which ignores the pointer; nothing is written on Plotly's own
// elements.
import { boxInSvg, overlays, svgElement } from "./overlay";

export type Shape = { kind: "rect"; x: number; y: number; width: number; height: number } | { kind: "line"; x1: number; y1: number; x2: number; y2: number };

export interface PlotMarkInfo {
  granularity: string;
  detail: string;
  shape: Shape;
}

export const PLOT_GRANULARITIES = ["series", "bar", "tile", "line"];
export const isPlotGranularity = (granularity: string | null | undefined): boolean => PLOT_GRANULARITIES.includes(granularity ?? "");

const LINE_REACH = 6; // how far from a line, in pixels, a point still picks it

// ---- values as text ----

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?Z?$/;

function dateText(year: string, month: string, day: string, hours = "00", minutes = "00", seconds = "00"): string {
  let text = `${year}-${month}-${day}`;
  if (seconds !== "00") text += ` ${hours}:${minutes}:${seconds}`;
  else if (hours !== "00" || minutes !== "00") text += ` ${hours}:${minutes}`;
  return text;
}

// A number without an exponent, however large or small.
function plain(n: number): string {
  if (n === 0) return "0";
  const text = String(n);
  return /e/i.test(text) ? n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 }) : text;
}

/**
 * A value as the text a detail holds, so that Python can write the same string. A date is "YYYY-MM-DD", plus " HH:MM" when not
 * midnight, plus ":SS" when there are seconds (fractions of a second are dropped); Plotly data is an ISO string such as
 * "2016-03-07T00:00:00.000000000", or a number of milliseconds on a date axis (`onDateAxis`). An integer is plain digits, with no
 * separators; any other number is rounded to 6 significant digits and written without an exponent; anything else is its text.
 */
export function valueText(value: unknown, onDateAxis = false): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return String(value);
    if (onDateAxis && !Number.isNaN(new Date(value).getTime())) { // outside the range of dates: the number itself
      const iso = new Date(value).toISOString(); // YYYY-MM-DDTHH:MM:SS.mmmZ
      return dateText(iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10), iso.slice(11, 13), iso.slice(14, 16), iso.slice(17, 19));
    }
    return Number.isInteger(value) ? plain(value) : plain(Number(value.toPrecision(6)));
  }
  if (typeof value === "string") {
    const m = DATE_TEXT.exec(value);
    return m ? dateText(m[1], m[2], m[3], m[4], m[5], m[6]) : value;
  }
  return String(value);
}

// ---- reading the plot ----

interface AxisLike {
  _offset: number;
  _length: number;
  type?: string;
  c2p(value: number): number;
  d2c?(value: unknown): number;
}

interface TraceLike {
  type?: string;
  name?: unknown;
  _input?: { name?: unknown };
  visible?: unknown;
  mode?: string;
  orientation?: string;
  xaxis?: string;
  yaxis?: string;
  x?: ArrayLike<unknown>;
  y?: ArrayLike<unknown>;
  z?: ArrayLike<unknown>;
  customdata?: ArrayLike<unknown>;
}

interface PlotLike {
  _fullData?: TraceLike[];
  calcdata?: Record<string, unknown>[][];
  _fullLayout?: { _plots?: Record<string, { xaxis?: AxisLike; yaxis?: AxisLike }> };
  querySelectorAll?(selector: string): ArrayLike<LegendElement>;
  querySelector?(selector: string): LegendElement | null;
}

interface LegendElement {
  __data__?: unknown;
  getBBox(): { x: number; y: number; width: number; height: number };
  getCTM(): { a: number; b: number; c: number; d: number; e: number; f: number } | null;
}

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Placed {
  index: number;
  trace: TraceLike;
  calc: Record<string, unknown>[];
  xa: AxisLike;
  ya: AxisLike;
  area: Area;
}

// What a part is: where it is (cut to its plot area) and, built only when asked for, its detail.
interface Part {
  shape: Shape;
  detail: () => string;
}

const list = (values: unknown): unknown[] => (values && typeof (values as ArrayLike<unknown>).length === "number" ? Array.from(values as ArrayLike<unknown>) : []);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const hasName = (name: unknown): boolean => name !== null && name !== undefined && name !== "";
// The name the figure gave a trace: Plotly fills in "trace 0" in `_fullData` for a trace without one;
// `_input` is the trace as given.
type Named = { name?: unknown; _input?: { name?: unknown } };
const givenName = (trace: Named): unknown => (trace._input ? trace._input.name : trace.name);

/** Whether the plot has anything of the kinds above to anchor to (anything but a Sankey). */
export function hasParts(plot: PlotLike): boolean {
  return (plot._fullData ?? []).some((trace) => trace && trace.type !== undefined && trace.type !== "sankey");
}

// The traces that are shown, with their calcdata and the axes of their subplot.
function placed(plot: PlotLike): Placed[] {
  const out: Placed[] = [];
  (plot._fullData ?? []).forEach((trace, index) => {
    if (!trace || trace.visible !== true) return;
    const subplot = plot._fullLayout?._plots?.[`${trace.xaxis ?? "x"}${trace.yaxis ?? "y"}`];
    const xa = subplot?.xaxis;
    const ya = subplot?.yaxis;
    if (!xa || !ya) return;
    out.push({ index, trace, calc: plot.calcdata?.[index] ?? [], xa, ya, area: { x: xa._offset, y: ya._offset, width: xa._length, height: ya._length } });
  });
  return out;
}

const px = (xa: AxisLike, value: number) => xa._offset + xa.c2p(value);

// the part of a rectangle that is inside the area, or null when none is
function cutRect(x0: number, y0: number, x1: number, y1: number, area: Area): Shape | null {
  const left = Math.max(Math.min(x0, x1), area.x);
  const right = Math.min(Math.max(x0, x1), area.x + area.width);
  const top = Math.max(Math.min(y0, y1), area.y);
  const bottom = Math.min(Math.max(y0, y1), area.y + area.height);
  return right > left && bottom > top ? { kind: "rect", x: left, y: top, width: right - left, height: bottom - top } : null;
}

// the part of a line inside the area (Liang-Barsky), or null when none is
function cutLine(x1: number, y1: number, x2: number, y2: number, area: Area): Shape | null {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const sides: [number, number][] = [
    [-dx, x1 - area.x],
    [dx, area.x + area.width - x1],
    [-dy, y1 - area.y],
    [dy, area.y + area.height - y1],
  ];
  for (const [p, q] of sides) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  return t0 > t1 ? null : { kind: "line", x1: x1 + t0 * dx, y1: y1 + t0 * dy, x2: x1 + t1 * dx, y2: y1 + t1 * dy };
}

function barParts(t: Placed): Part[] {
  const { trace, calc, xa, ya } = t;
  if (trace.type !== "bar") return [];
  const horizontal = trace.orientation === "h";
  const xs = list(trace.x);
  const ys = list(trace.y);
  const parts: Part[] = [];
  calc.forEach((di, j) => {
    const { p0, p1, s0, s1 } = di as Record<string, number>;
    if (![p0, p1, s0, s1].every(isNumber) || s0 === s1 || p0 === p1) return; // a bar with no size is nothing to point at
    const shape = horizontal
      ? cutRect(px(xa, s0), px(ya, p0), px(xa, s1), px(ya, p1), t.area)
      : cutRect(px(xa, p0), px(ya, s0), px(xa, p1), px(ya, s1), t.area);
    if (!shape) return;
    const i = typeof di.i === "number" ? di.i : j;
    parts.push({
      shape,
      detail: () => {
        const given = givenName(trace);
        const name = hasName(given) ? ` (${String(given)})` : "";
        return `${valueText(xs[i], xa.type === "date")}${name} = ${valueText(ys[i], ya.type === "date")}`;
      },
    });
  });
  return parts;
}

// the edges between the centres of a heatmap's cells, the outer ones as far out as the first and last cell are wide
function edgesOf(centres: number[]): number[] {
  if (centres.length === 0) return [];
  if (centres.length === 1) return [centres[0] - 0.5, centres[0] + 0.5];
  const edges = [centres[0] - (centres[1] - centres[0]) / 2];
  for (let i = 0; i < centres.length - 1; i++) edges.push((centres[i] + centres[i + 1]) / 2);
  edges.push(centres[centres.length - 1] + (centres[centres.length - 1] - centres[centres.length - 2]) / 2);
  return edges;
}

function tileParts(t: Placed): Part[] {
  const { trace, calc, xa, ya } = t;
  if (trace.type !== "heatmap") return [];
  const cd0 = calc[0] ?? {};
  const z = list(cd0.z ?? trace.z).map(list);
  const cx = list(cd0.x).filter(isNumber);
  const cy = list(cd0.y).filter(isNumber);
  const cols = z.reduce((n, row) => Math.max(n, row.length), 0);
  const xEdges = edgesOf(cx.length === cols ? cx : Array.from({ length: cols }, (_, i) => i));
  const yEdges = edgesOf(cy.length === z.length ? cy : z.map((_, i) => i));
  const xs = list(trace.x);
  const ys = list(trace.y);
  const custom = list(trace.customdata).map(list);
  const parts: Part[] = [];
  z.forEach((row, r) => {
    row.forEach((value, c) => {
      if (!isNumber(value)) return; // a blank tile
      const shape = cutRect(px(xa, xEdges[c]), px(ya, yEdges[r]), px(xa, xEdges[c + 1]), px(ya, yEdges[r + 1]), t.area);
      if (!shape) return;
      parts.push({
        shape,
        detail: () => {
          const data = custom[r]?.[c];
          const given = Array.isArray(data) ? data : null;
          const label = given && given[0] !== null && given[0] !== undefined ? valueText(given[0]) : `${valueText(xs[c] ?? c)}, ${valueText(ys[r] ?? r)}`;
          const shown = given && given.length > 1 && given[1] !== null && given[1] !== undefined ? given[1] : value;
          return `${label} = ${valueText(shown)}`;
        },
      });
    });
  });
  return parts;
}

// One part per run of points between gaps (a null in the data) that has customdata at its first point; the line goes from the first
// point of the run to its last.
function lineParts(t: Placed): Part[] {
  const { trace, xa, ya } = t;
  if ((trace.type !== "scattergl" && trace.type !== "scatter") || !(trace.mode ?? "lines").includes("lines")) return [];
  const custom = list(trace.customdata);
  if (custom.length === 0) return [];
  const xs = list(trace.x);
  const ys = list(trace.y);
  const toPx = (axis: AxisLike, value: unknown): number => {
    if (value === null || value === undefined || value === "") return NaN;
    const c = axis.d2c ? axis.d2c(value) : Number(value);
    return isNumber(c) ? px(axis, c) : NaN;
  };
  const parts: Part[] = [];
  let start = -1;
  const close = (end: number) => {
    // `end` is the index after the run's last point
    if (start < 0 || end - start < 2) return;
    const first = start;
    const datum = custom[first];
    const id = Array.isArray(datum) ? datum[0] : datum;
    if (id === null || id === undefined || id === "") return;
    const shape = cutLine(toPx(xa, xs[first]), toPx(ya, ys[first]), toPx(xa, xs[end - 1]), toPx(ya, ys[end - 1]), t.area);
    if (shape) parts.push({ shape, detail: () => valueText(id) });
  };
  const count = Math.max(xs.length, ys.length);
  for (let i = 0; i < count; i++) {
    const ok = Number.isFinite(toPx(xa, xs[i])) && Number.isFinite(toPx(ya, ys[i]));
    if (ok && start < 0) start = i;
    if (!ok) {
      close(i);
      start = -1;
    }
  }
  close(count);
  return parts;
}

// The legend entries that can be seen: the d3 data of each `g.traces` of a tagged chart's legend carries its trace, the box of the
// group is the shape. A legend can be scrolled; an entry outside the legend's visible box (its background) is not shown.
function legendParts(plot: PlotLike): Part[] {
  const entries = Array.from(plot.querySelectorAll?.("g.legend g.traces") ?? []);
  const background = plot.querySelector?.("g.legend rect.bg") ?? null;
  const visible = background ? inSvg(background) : null;
  const parts: Part[] = [];
  for (const entry of entries) {
    const datum = entry.__data__;
    const first = (Array.isArray(datum) ? datum[0] : datum) as { trace?: Named } | undefined;
    const name = first?.trace ? givenName(first.trace) : undefined;
    if (!hasName(name)) continue;
    const box = inSvg(entry);
    if (!box || box.width <= 0 || box.height <= 0) continue;
    if (visible && (box.x < visible.x || box.y < visible.y || box.x + box.width > visible.x + visible.width || box.y + box.height > visible.y + visible.height)) continue;
    parts.push({ shape: { kind: "rect", ...box }, detail: () => String(name) });
  }
  return parts;
}

function inSvg(el: LegendElement): Area | null {
  const matrix = el.getCTM();
  return matrix ? boxInSvg(el.getBBox(), matrix) : null;
}

function partsOf(plot: PlotLike, granularity: string): Part[] {
  if (granularity === "series") return legendParts(plot);
  const make = { bar: barParts, tile: tileParts, line: lineParts }[granularity];
  return make ? placed(plot).flatMap(make) : [];
}

// ---- finding parts ----

function distanceToLine(x: number, y: number, s: { x1: number; y1: number; x2: number; y2: number }): number {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - s.x1) * dx + (y - s.y1) * dy) / length2));
  return Math.hypot(x - (s.x1 + t * dx), y - (s.y1 + t * dy));
}

// The part of one kind a point is on: the topmost (last drawn) rectangle holding it, the nearest line within reach.
function partAt(plot: PlotLike, granularity: string, x: number, y: number): Part | null {
  let found: Part | null = null;
  let nearest = Infinity;
  for (const part of partsOf(plot, granularity)) {
    const s = part.shape;
    if (s.kind === "rect") {
      if (x >= s.x && x <= s.x + s.width && y >= s.y && y <= s.y + s.height) found = part;
    } else {
      const distance = distanceToLine(x, y, s);
      if (distance <= LINE_REACH && distance < nearest) {
        nearest = distance;
        found = part;
      }
    }
  }
  return found;
}

/**
 * What is at a point of the chart (in the pixels of its SVG): a legend entry, else a bar, a tile or a line, with the detail that
 * names it and the shape to outline. Null when nothing is there, or when what is there cannot be told from another part.
 */
export function markAt(plot: PlotLike, x: number, y: number): PlotMarkInfo | null {
  if (!hasParts(plot)) return null;
  for (const granularity of PLOT_GRANULARITIES) {
    const part = partAt(plot, granularity, x, y);
    if (!part) continue;
    const detail = part.detail();
    const shape = shapeOf(plot, granularity, detail);
    return shape ? { granularity, detail, shape } : null;
  }
  return null;
}

/** Where the part with this detail is now, or null when it is not there (hidden, out of the range, scrolled away) or is not one. */
export function shapeOf(plot: PlotLike, granularity: string, detail: string): Shape | null {
  if (!isPlotGranularity(granularity) || !hasParts(plot)) return null;
  const matches = partsOf(plot, granularity).filter((part) => part.detail() === detail);
  return matches.length === 1 ? matches[0].shape : null;
}

// ---- in the page ----

/** The Plotly chart with parts to anchor to (not a Sankey) that an event's path goes through, or null. */
export function partsPlotIn(path: EventTarget[]): Element | null {
  for (const node of path) {
    if (node instanceof Element && node.classList.contains("js-plotly-plot")) return hasParts(node as unknown as PlotLike) ? node : null;
  }
  return null;
}

/**
 * The SVG the outlines of parts go in: Plotly 7 draws three `svg.main-svg` of the same box, the first with the traces, the second
 * with the layer above them and the `.infolayer` (legend, titles), the third with the hover layer. The outlines go in the
 * one that holds the infolayer, so that the legend's own background does not cover them; without one, the first.
 */
export function svgOf(plot: Element): SVGSVGElement | null {
  const info = plot.querySelector(".infolayer");
  return (info?.closest("svg.main-svg") as SVGSVGElement | null) ?? plot.querySelector<SVGSVGElement>("svg.main-svg");
}

/** A mouse event's position in the pixels of the chart's SVGs (they all have the same box). */
export function pointIn(plot: Element, event: { clientX: number; clientY: number }): { x: number; y: number } | null {
  const svg = svgOf(plot);
  if (!svg) return null;
  const box = svg.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}

/** `markAt` for a mouse event on the chart. */
export function markUnder(plot: Element, event: { clientX: number; clientY: number }): PlotMarkInfo | null {
  const at = pointIn(plot, event);
  return at ? markAt(plot as unknown as PlotLike, at.x, at.y) : null;
}

/** A part of a chart that is marked, as the highlights see it: something that is drawn (or not) on a chart. */
export class PlotMark {
  constructor(
    readonly plot: Element,
    readonly granularity: string,
    readonly detail: string,
  ) {}
  get isConnected(): boolean {
    return this.plot.isConnected;
  }
  getClientRects(): DOMRectList {
    return this.plot.getClientRects();
  }
  scrollIntoView(options?: ScrollIntoViewOptions): void {
    this.plot.scrollIntoView(options);
  }
  shape(): Shape | null {
    return shapeOf(this.plot as unknown as PlotLike, this.granularity, this.detail);
  }
}

const made = new WeakMap<Element, Map<string, PlotMark>>();

/** The mark of a part of a chart (the same object for the same part, so that looking again finds what was marked), or null. */
export function partOf(plot: Element, granularity: string, detail: string): PlotMark | null {
  if (shapeOf(plot as unknown as PlotLike, granularity, detail) === null) return null;
  let marks = made.get(plot);
  if (!marks) made.set(plot, (marks = new Map()));
  const key = `${granularity}|${detail}`;
  let mark = marks.get(key);
  if (!mark) marks.set(key, (mark = new PlotMark(plot, granularity, detail)));
  return mark;
}

interface Plotly extends Element {
  on?(event: string, handler: () => void): void;
  removeListener?(event: string, handler: () => void): void;
}

const OUTLINES = [
  { width: 5, colour: "#ffffff" },
  { width: 2.5, colour: "#F59E0B" },
];

function draw(layer: SVGElement, shapes: Shape[]): SVGElement[] {
  const drawn: SVGElement[] = [];
  for (const shape of shapes) {
    for (const { width, colour } of OUTLINES) {
      const el = svgElement(shape.kind === "rect" ? "rect" : "line");
      const style = `stroke:${colour};stroke-width:${width};fill:none;pointer-events:none`;
      if (shape.kind === "rect") {
        for (const [k, v] of Object.entries({ x: shape.x, y: shape.y, width: shape.width, height: shape.height })) el.setAttribute(k, String(v));
      } else {
        for (const [k, v] of Object.entries({ x1: shape.x1, y1: shape.y1, x2: shape.x2, y2: shape.y2 })) el.setAttribute(k, String(v));
        el.setAttribute("stroke-linecap", "round");
      }
      el.setAttribute("style", style);
      layer.appendChild(el);
      drawn.push(el);
    }
  }
  return drawn;
}

/**
 * Outlines the marked parts of a chart in the overlay of its SVG until the returned function is called. The outlines are made again
 * when Plotly draws the chart again (a zoom, a resize, a legend click) or the legend is scrolled; when none of the parts is there
 * any more the outlines go and `lost` is called, so that the whole chart is marked instead.
 */
export function outlineParts(plot: Element, parts: PlotMark[], lost: () => void): () => void {
  const svg = svgOf(plot);
  if (!svg) return () => {};
  const overlay = overlays.acquire(svg);
  let drawn: SVGElement[] = [];
  let done = false;
  let frame = 0;

  const apply = () => {
    frame = 0;
    if (done) return;
    const shapes = parts.map((part) => part.shape()).filter((shape): shape is Shape => shape !== null);
    drawn.forEach((el) => el.remove());
    drawn = [];
    if (shapes.length === 0) {
      undo();
      lost();
      return;
    }
    drawn = draw(overlay.lines, shapes);
  };
  const schedule = () => {
    if (!done && !frame) frame = requestAnimationFrame(apply);
  };

  const gd = plot as Plotly;
  gd.on?.("plotly_afterplot", schedule);
  const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  resized?.observe(plot);
  // a scrolled legend moves its entries without drawing the chart again
  const legend = new MutationObserver(schedule);
  const legendEl = plot.querySelector("g.legend");
  if (legendEl) legend.observe(legendEl, { attributes: true, subtree: true, attributeFilter: ["transform"] });

  const undo = () => {
    if (done) return;
    done = true;
    gd.removeListener?.("plotly_afterplot", schedule);
    resized?.disconnect();
    legend.disconnect();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    drawn.forEach((el) => el.remove());
    drawn = [];
    overlays.release(svg);
  };

  apply();
  return undo;
}
