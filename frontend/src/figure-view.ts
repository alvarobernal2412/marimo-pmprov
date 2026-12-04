// The view of a Plotly chart: which legend entries it shows and which axis ranges it has (see figure_view.py). The widget in
// figure_view.py watches the charts on the page in the browser with a copy of `viewOf`, `drawnOf` and `canon` below (a test runs the
// same cases on both); the panel uses `nowFor` to find what the notebook says a chart has become.

export interface Axis {
  autorange?: boolean | string;
  range?: ArrayLike<unknown> | null;
}

// What `viewOf` reads of a Plotly plot element: its traces and the layout as drawn (`_fullLayout`), whose arrays may be typed arrays.
export interface PlotLike {
  data?: { name?: unknown; visible?: unknown; showlegend?: unknown }[];
  _fullLayout?: Record<string, unknown>;
}

export interface Drawn {
  axes: Record<string, { auto: boolean; range: unknown[] }>; // the axes as first seen on the page (not those the applied view names)
  hidden: unknown[] | null; // the names hidden as first seen; null (unknown) when the chart is drawn with a view that names the legend
}

const AXIS = /^[xy]axis\d*$/;
const listOf = (values: ArrayLike<unknown> | null | undefined): unknown[] => (values ? Array.from(values) : []);

// JSON as Python writes it with sort_keys: ", " and ": " between, non-ASCII escaped, so that a view is the same text on both sides.
export function dump(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(dump).join(", ") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map((key) => dump(key) + ": " + dump(record[key])).join(", ") + "}";
  }
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

/** A view's text as an object, or null when it is not a JSON object. */
export function parse(text: unknown): Record<string, unknown> | null {
  try {
    const value = JSON.parse(String(text));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** A view's text in one form whatever its spacing and escapes, to compare two; null when it cannot be read. */
export function canon(text: unknown): string | null {
  const value = parse(text);
  return value ? dump(value) : null;
}

const legendNames = (plot: PlotLike): unknown[] => {
  const names: unknown[] = [];
  for (const trace of Array.isArray(plot.data) ? plot.data : []) {
    if (trace && trace.name != null && trace.name !== "" && trace.showlegend !== false && !names.includes(trace.name)) names.push(trace.name);
  }
  return names;
};
const isHidden = (visible: unknown): boolean => visible === false || visible === "legendonly";
// a name is hidden when every trace of that name is
const hiddenNames = (plot: PlotLike): unknown[] =>
  legendNames(plot).filter((name) => (plot.data ?? []).filter((t) => t && t.name === name).every((t) => isHidden(t.visible)));
const axesOf = (plot: PlotLike): [string, Axis][] => {
  const layout = plot._fullLayout ?? {};
  return Object.keys(layout).filter((key) => AXIS.test(key) && layout[key] && typeof layout[key] === "object").map((key) => [key, layout[key] as Axis]);
};

/** The plot as the notebook drew it, read when it is first seen. `applied` is the view it is drawn with, as an object. */
export function drawnOf(plot: PlotLike, applied: Record<string, unknown> | null): Drawn {
  const view = applied ?? {};
  const named = (view.ranges ?? {}) as Record<string, unknown>;
  const axes: Drawn["axes"] = {};
  for (const [name, axis] of axesOf(plot)) {
    if (Object.prototype.hasOwnProperty.call(named, name)) continue;
    axes[name] = { auto: axis.autorange !== false, range: listOf(axis.range) };
  }
  // A view that names the legend ("only" or "hidden", even an empty list) is already applied to the page, so what the figure had
  // hidden as the notebook drew it cannot be known from the page: the baseline is unknown, and `viewOf` then always says the legend.
  return { axes, hidden: "only" in view || "hidden" in view ? null : hiddenNames(plot) };
}

/** The view of the plot (JSON text, sorted keys) relative to `drawn`: "{}" when it is as drawn. */
export function viewOf(plot: PlotLike, drawn: Drawn): string {
  const view: Record<string, unknown> = {};
  const hidden = hiddenNames(plot);
  const was = drawn ? drawn.hidden : [];
  // a hidden list is the complete set of hidden entries, so showing every entry again is "hidden": [] (replaying it shows them all)
  // with an unknown baseline the legend is always told, so that a restored view is reported as it was applied ("hidden": [] when
  // every entry is shown)
  if (was === null || hidden.length !== was.length || hidden.some((name) => !was.includes(name))) {
    const shown = legendNames(plot).filter((name) => !hidden.includes(name));
    if (hidden.length && shown.length && shown.length < hidden.length) view.only = shown;
    else view.hidden = hidden;
  }
  const ranges: Record<string, unknown[]> = {};
  for (const [name, axis] of axesOf(plot)) {
    const range = listOf(axis.range);
    if (axis.autorange !== false || range.length !== 2) continue;
    const before = drawn?.axes?.[name];
    if (before && !before.auto && before.range.length === 2 && before.range.every((v, i) => v === range[i])) continue;
    ranges[name] = range;
  }
  if (Object.keys(ranges).length) view.ranges = ranges;
  return dump(view);
}

export interface ChartState {
  base: string; // the view the notebook drew the chart with
  seen: string; // the view at the last look, and since when it has been that
  changedAt: number;
  told: string; // the view last reported
  hasTold: boolean; // whether anything was reported: such a chart waits for the notebook to record what it shows, whatever it shows
  since: number | null; // since when the chart has waited
}

export const SETTLE_MS = 400; // a legend double-click shows the state of a single click for about 300 ms
export const GIVE_UP_MS = 180_000;

export function freshState(base: string, time: number): ChartState {
  return { base, seen: base, changedAt: time, told: base, hasTold: false, since: null };
}

/**
 * The decision of the watcher about one chart, a pure function of the clock (ms). Given the view the page shows now, the views the
 * notebook recorded for this artifact (`recorded`, in `canon` form), the time and until when a click counts as a change
 * (`graceUntil`): whether to tell the notebook the view (it has stayed the same for SETTLE_MS) and whether the chart is pending. A
 * chart is pending while it shows something the notebook has not recorded, and also after it told something, whatever it shows, so
 * that a reset to the base waits for its own record (else the old one would be taken). One that never changed is not, a restored
 * one included. Gives up after GIVE_UP_MS.
 */
export function settle(state: ChartState, now: string, recorded: (string | null)[], time: number, graceUntil: number): { tell: boolean; pending: boolean } {
  if (now !== state.seen) {
    state.seen = now;
    state.changedAt = time;
  }
  const tell = time - state.changedAt >= SETTLE_MS && now !== state.told;
  if (tell) {
    state.told = now;
    state.hasTold = true;
  }
  const waits = time < graceUntil || ((now !== state.base || state.hasTold) && !recorded.includes(now));
  if (!waits) state.since = null;
  else if (state.since === null) state.since = time;
  return { tell, pending: waits && time - (state.since ?? time) < GIVE_UP_MS };
}

// What identifies the drawing a plot has: Plotly gives a plot new `data` and `_fullLayout` objects when it draws it again.
export interface Ids {
  data: unknown;
  full: unknown;
}

export interface Chart extends ChartState {
  artifact: string; // the artifact the chart is on the page as
  touched: boolean; // whether the student did anything in it since it was drawn
  ids: Ids; // the drawing at the last look
  old: Ids | null; // the drawing the page had when the notebook drew the chart again (null: it was not seen before)
  createdAt: number;
  drawn: Drawn | null;
}

export const STALE_MS = 3000; // how long a plot that still has the old drawing counts as not drawn yet

/** A chart as first seen, or just drawn again by the notebook (`previous` is what was seen before under this id). */
export function freshChart(artifact: string, ids: Ids, previous: Chart | null, time: number): Chart {
  return { ...freshState("{}", time), artifact, touched: false, ids, old: previous ? previous.ids : null, createdAt: time, drawn: null };
}

/** The chart as the notebook drew it: the baseline, taken anew from what the page shows (`applied` is the view it is drawn with). */
export function baseline(chart: Chart, plot: PlotLike, applied: Record<string, unknown> | null, time: number): void {
  Object.assign(chart, freshState(dump(applied ?? {}), time), { drawn: drawnOf(plot, applied) });
}

/**
 * Whether the page still has the drawing of before the notebook drew the chart again. marimo puts the new attributes on the page
 * first and Plotly draws a moment later; the plot then still has the old data and layout, which must not be taken for the new
 * chart. Told by the identity of `data` and `_fullLayout` (both are new objects after a draw); a plot that stays as it is for
 * STALE_MS is taken as drawn, so that a redraw that keeps the objects does not silence the chart for ever.
 */
export function stale(chart: Chart, ids: Ids, time: number): boolean {
  return chart.old !== null && ids.data === chart.old.data && ids.full === chart.old.full && time - chart.createdAt < STALE_MS;
}

/**
 * The first input (pointerdown, wheel, key) in a chart since it was drawn. Until then a view changes by nothing the student did, so
 * the baseline is taken anew at every look (`observe`); here it is taken for the last time, synchronously, before the input does
 * anything. Returns false, and counts for nothing, when the page still has the old drawing. Later inputs change nothing here.
 */
export function touch(chart: Chart, plot: PlotLike, applied: Record<string, unknown> | null, ids: Ids, time: number): boolean {
  if (chart.touched) return true;
  chart.ids = ids;
  if (stale(chart, ids, time)) return false;
  baseline(chart, plot, applied, time);
  chart.touched = true;
  return true;
}

/** One look at a chart: the view it shows and what to do about it (see `settle`). Nothing is told or pending before the first input. */
export function observe(
  chart: Chart, plot: PlotLike, applied: Record<string, unknown> | null, ids: Ids, recorded: (string | null)[], time: number, graceUntil: number,
): { view: string; tell: boolean; pending: boolean } {
  chart.ids = ids;
  if (!chart.touched) {
    baseline(chart, plot, applied, time);
    return { view: chart.base, tell: false, pending: false };
  }
  const view = viewOf(plot, chart.drawn as Drawn);
  return { view, ...settle(chart, view, recorded, time, graceUntil) };
}

// Every element that matches, also inside shadow roots (marimo draws some outputs, such as the contents of tabs, in one).
export function deepAll(root: ParentNode, selector: string, out: HTMLElement[] = []): HTMLElement[] {
  out.push(...Array.from(root.querySelectorAll<HTMLElement>(selector)));
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
    if (element.shadowRoot) deepAll(element.shadowRoot, selector, out);
  }
  return out;
}

/**
 * The element a notebook made (`now_as` in display.py) to say what the artifact `artifactId` on the page is now, or null. With
 * `view`, only one that says it recorded that view (the same view whatever its spacing).
 */
export function nowFor(artifactId: string, page: ParentNode = document, view?: string): HTMLElement | null {
  const wanted = view === undefined ? null : canon(view);
  const found = deepAll(page, "[data-pw-now-for]").filter(
    (e) => e.dataset.pwNowFor === artifactId && (view === undefined || (wanted !== null && canon(e.dataset.pwViewRecorded) === wanted)),
  );
  // With no view to match, the last one on the page: a notebook that records view after view adds the newest last, and the first
  // would be a stale one.
  return found[found.length - 1] ?? null;
}
