"""Which legend entries of a Plotly chart are shown and which axis ranges it has, so that a notebook can record them as a step.

Clicking in the legend (one entry, or a double-click that isolates it) and zooming happen in the browser only: no cell runs,
nothing is recorded, and an annotation written after it is attached to the chart as it was drawn. A notebook uses this module to
make the *view* of the chart a step, without drawing the chart again:

    views = mo.ui.anywidget(FigureViews())                       # a cell of its own, shown (it draws nothing)

    view = view_of(views.value, figure_state)                    # None until this chart's view changes
    shown = record(["viewed"], viewed, figure, view) if view is not None else figure
    watched_view(mo, show_chart(mo.as_html(figure), ...), figure_state, last_view(adapter, "viewed", figure_state) or "{}")

A view is JSON text with sorted keys, "{}" for the chart as the notebook drew it. Its keys are "only" (the names of the traces
shown) or "hidden" (the names hidden, all of them: "hidden": [] shows every entry), whichever list is shorter, and "ranges" ({"xaxis": [from, to], ...}), only for the axes the
student changed. A view is always relative to the chart as the notebook drew it without any view, so one that is applied again
(`with_view`) gives the chart the student saw, and "{}" gives the chart back as drawn.
"""
from __future__ import annotations

import html
import json
import re

import anywidget
import traitlets

_AXIS = re.compile(r"^[xy]axis\d*$")


class FigureViews(anywidget.AnyWidget):
    """Reports the view of the charts on the page that `watched_view` wraps. Nothing is shown.

    `views` is {figure id (the one given to `watched_view`): view}, one entry per chart: a chart that never changed has none."""

    views = traitlets.Dict({}).tag(sync=True)
    # `viewOf`, `drawnOf` and `canon` between the markers are a copy of frontend/src/figure-view.ts without its types: a test runs the
    # same cases on both.
    _esm = r"""
    // viewOf begin
    const AXIS = /^[xy]axis\d*$/;
    const listOf = (values) => (values ? Array.from(values) : []);
    function dump(value) {
      if (Array.isArray(value)) return "[" + value.map(dump).join(", ") + "]";
      if (value && typeof value === "object") {
        return "{" + Object.keys(value).sort().map((key) => dump(key) + ": " + dump(value[key])).join(", ") + "}";
      }
      return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
    }
    function parse(text) {
      try {
        const value = JSON.parse(String(text));
        return value && typeof value === "object" && !Array.isArray(value) ? value : null;
      } catch (e) {
        return null;
      }
    }
    function canon(text) {
      const value = parse(text);
      return value ? dump(value) : null;
    }
    const legendNames = (plot) => {
      const names = [];
      for (const trace of Array.isArray(plot.data) ? plot.data : []) {
        if (trace && trace.name != null && trace.name !== "" && trace.showlegend !== false && !names.includes(trace.name)) names.push(trace.name);
      }
      return names;
    };
    const isHidden = (visible) => visible === false || visible === "legendonly";
    const hiddenNames = (plot) =>
      legendNames(plot).filter((name) => (plot.data || []).filter((t) => t && t.name === name).every((t) => isHidden(t.visible)));
    const axesOf = (plot) => {
      const layout = plot._fullLayout || {};
      return Object.keys(layout).filter((key) => AXIS.test(key) && layout[key] && typeof layout[key] === "object").map((key) => [key, layout[key]]);
    };
    function drawnOf(plot, applied) {
      const view = applied || {};
      const named = view.ranges || {};
      const axes = {};
      for (const [name, axis] of axesOf(plot)) {
        if (Object.prototype.hasOwnProperty.call(named, name)) continue;
        axes[name] = { auto: axis.autorange !== false, range: listOf(axis.range) };
      }
      // A view that names the legend ("only" or "hidden", even an empty list) is already applied to the page, so what the figure had
      // hidden as the notebook drew it cannot be known from the page: the baseline is unknown (null), and viewOf then always says the legend.
      return { axes, hidden: "only" in view || "hidden" in view ? null : hiddenNames(plot) };
    }
    function viewOf(plot, drawn) {
      const view = {};
      const hidden = hiddenNames(plot);
      const was = drawn ? drawn.hidden : [];
      // with an unknown baseline the legend is always told, so that a restored view is reported as it was applied ("hidden": [] when
      // every entry is shown)
      if (was === null || hidden.length !== was.length || hidden.some((name) => !was.includes(name))) {
        const shown = legendNames(plot).filter((name) => !hidden.includes(name));
        if (hidden.length && shown.length && shown.length < hidden.length) view.only = shown;
        else view.hidden = hidden;
      }
      const ranges = {};
      for (const [name, axis] of axesOf(plot)) {
        const range = listOf(axis.range);
        if (axis.autorange !== false || range.length !== 2) continue;
        const before = drawn && drawn.axes && drawn.axes[name];
        if (before && !before.auto && before.range.length === 2 && before.range.every((v, i) => v === range[i])) continue;
        ranges[name] = range;
      }
      if (Object.keys(ranges).length) view.ranges = ranges;
      return dump(view);
    }
    const SETTLE_MS = 400;
    const GIVE_UP_MS = 180000;
    function freshState(base, time) {
      return { base, seen: base, changedAt: time, told: base, hasTold: false, since: null };
    }
    function settle(state, now, recorded, time, graceUntil) {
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
      return { tell, pending: waits && time - (state.since === null ? time : state.since) < GIVE_UP_MS };
    }
    // What identifies the drawing a plot has: Plotly gives a plot new data and _fullLayout objects when it draws it again.
    const STALE_MS = 3000;
    function freshChart(artifact, ids, previous, time) {
      return Object.assign(freshState("{}", time), { artifact, touched: false, ids, old: previous ? previous.ids : null, createdAt: time, drawn: null });
    }
    function baseline(chart, plot, applied, time) {
      Object.assign(chart, freshState(dump(applied || {}), time), { drawn: drawnOf(plot, applied) });
    }
    // Whether the page still has the drawing of before the notebook drew the chart again: marimo puts the new attributes on the page
    // first and Plotly draws a moment later. Told by the identity of data and _fullLayout; a plot that stays as it is for STALE_MS is
    // taken as drawn, so that a redraw that keeps the objects does not silence the chart for ever.
    function stale(chart, ids, time) {
      return chart.old !== null && ids.data === chart.old.data && ids.full === chart.old.full && time - chart.createdAt < STALE_MS;
    }
    // The first input in a chart since it was drawn: the baseline is taken here for the last time, before the input does anything.
    function touch(chart, plot, applied, ids, time) {
      if (chart.touched) return true;
      chart.ids = ids;
      if (stale(chart, ids, time)) return false;
      baseline(chart, plot, applied, time);
      chart.touched = true;
      return true;
    }
    // One look at a chart. Until the first input the baseline is taken anew each time: nothing is told or pending.
    function observe(chart, plot, applied, ids, recorded, time, graceUntil) {
      chart.ids = ids;
      if (!chart.touched) {
        baseline(chart, plot, applied, time);
        return { view: chart.base, tell: false, pending: false };
      }
      const view = viewOf(plot, chart.drawn);
      return Object.assign({ view }, settle(chart, view, recorded, time, graceUntil));
    }
    // viewOf end
    function deep(root, out = []) {
      for (const element of root.querySelectorAll("*")) {
        out.push(element);
        if (element.shadowRoot) deep(element.shadowRoot, out);
      }
      return out;
    }
    export default {
      render({ model, el }) {
        el.style.display = "none";
        // figure id -> the artifact it is on the page, what the notebook drew it as, the view last seen and last told
        const seen = {};
        const grace = {};  // figure id -> until when a click that just ended in it counts as a change, seen or not
        let waiting = false;  // whether a figure was pending at the last look: it is then looked at more often
        // one message once: the loop runs often
        const warned = new Set();
        const warn = (e) => {
          const message = String((e && e.message) || e);
          if (!warned.has(message)) { warned.add(message); console.warn("marimo-pmprov: FigureViews could not look at a chart:", e); }
        };
        // The chart as it is known: a new one when it is first seen or the notebook drew it again (a new artifact), whose view is the
        // one it was drawn with until the student does something in it (see observe and touch).
        const inspect = (frame, plot, artifact) => {
          const id = frame.dataset.pwView;
          const ids = { data: plot.data, full: plot._fullLayout };
          if (!seen[id] || seen[id].artifact !== artifact) {
            seen[id] = freshChart(artifact, ids, seen[id] || null, Date.now());
            grace[id] = 0;
          }
          return { chart: seen[id], applied: parse(frame.dataset.pwViewApplied) || {}, ids };
        };
        const artifactOf = (frame) => {
          const tagged = deep(frame).find((e) => e.dataset && e.dataset.pwArtifactId);
          return tagged ? tagged.dataset.pwArtifactId : "";
        };
        const plotOf = (frame) =>
          deep(frame).find((e) => e.classList && e.classList.contains("js-plotly-plot") && Array.isArray(e.data) && e._fullLayout);
        const look = () => {
          try {
            if (document.hidden) return;
            let pending = false;
            const page = deep(document);
            for (const frame of page.filter((e) => e.dataset && e.dataset.pwView)) {
              // one chart that fails must not stop the others
              try {
                const id = frame.dataset.pwView;
                const plot = deep(frame).find((e) => e.classList && e.classList.contains("js-plotly-plot") && Array.isArray(e.data) && e._fullLayout);
                if (!plot) { pending = pending || frame.dataset.pwPending === "1"; continue; }  // being drawn
                const artifact = artifactOf(frame);
                const { chart, applied, ids } = inspect(frame, plot, artifact);
                // what the notebook recorded for this artifact: `now_as` elements that say which view
                const recorded = page.filter((e) => e.dataset && e.dataset.pwNowFor === artifact).map((e) => canon(e.dataset.pwViewRecorded));
                const result = observe(chart, plot, applied, ids, recorded, Date.now(), grace[id] || 0);
                const now = result.view;
                frame.dataset.pwViewNow = now;  // for the panel: the view the page shows, to find the element that recorded it
                // the panel waits with adding an annotation while a chart is pending
                if (result.pending) { frame.dataset.pwPending = "1"; pending = true; } else delete frame.dataset.pwPending;
                if (!result.tell) continue;
                model.set("views", Object.assign({}, model.get("views"), { [id]: now }));
                model.save_changes();
              } catch (e) {
                warn(e);
              }
            }
            waiting = pending;
          } catch (e) {
            warn(e);
          }
        };
        // while a chart waits to be recorded, look often: an annotation is waiting for exactly that
        const quick = setInterval(() => { if (waiting) look(); }, 150);
        const timer = setInterval(() => {
          if (!el.isConnected) {
            clearInterval(timer);
            clearInterval(quick);
            document.removeEventListener("pointerup", soon, true);
            document.removeEventListener("pointerdown", pressed, true);
            document.removeEventListener("wheel", input, true);
            document.removeEventListener("keydown", input, true);
            return;
          }
          look();
        }, 700);
        // A click in the legend or a drag to zoom ends with the pointer going up, and Plotly changes the chart a moment later (a
        // legend double-click first looks like a single click). A pointer that went down in a chart marks it at once, so that it is
        // marked before anything else is clicked; the looks say whether the view did change (the mark goes when it did not).
        let down = null;
        const figureOf = (event) => (event.composedPath ? event.composedPath() : []).find((e) => e.dataset && e.dataset.pwView);
        // The first input in a chart since it was drawn (a pointerdown, a wheel turn or a key in it) fixes the baseline its view is compared
        // with, right before the input does anything: this runs in the capture phase. The picker stops presses in capture on the window
        // while it is armed (a pick is not an input in the chart); the class check is for the same.
        const touched = (event) => {
          try {
            const frame = figureOf(event);
            if (!frame || document.body.classList.contains("pw-picking-active")) return null;
            const plot = plotOf(frame);
            if (!plot) return null;
            const { chart, applied, ids } = inspect(frame, plot, artifactOf(frame));
            return touch(chart, plot, applied, ids, Date.now()) ? frame : null;
          } catch (e) {
            warn(e);
            return null;
          }
        };
        const pressed = (event) => { down = touched(event); };
        const input = (event) => { touched(event); };
        const soon = () => {
          if (down) {
            grace[down.dataset.pwView] = Date.now() + 1000;
            down.dataset.pwPending = "1";  // (down is only a chart that took the press as an input)
          }
          down = null;
          // a change is told when it has stayed the same for 400 ms: looks until a second after the click
          for (const after of [60, 250, 500, 750, 1000, 1250]) setTimeout(look, after);
        };
        document.addEventListener("pointerdown", pressed, true);
        document.addEventListener("wheel", input, { capture: true, passive: true });
        document.addEventListener("keydown", input, true);
        document.addEventListener("pointerup", soon, true);
      },
    };
    """


def watched_view(mo, chart, figure_id: str, view: str = "{}"):
    """`chart` (a Plotly chart as it is shown) marked as the figure `figure_id`, so that a `FigureViews` on the page reports its view.

    `view` is the view the chart is *already drawn with* (a notebook that is opened again on a recorded view). The page takes the
    axis ranges it first sees as the chart as drawn, except for the axes this view names: so a chart the student does not touch
    reports the view it was drawn with, and a chart with a fixed range reports nothing."""
    return mo.Html(
        f'<div data-pw-view="{html.escape(str(figure_id), quote=True)}" data-pw-view-applied="{html.escape(str(view), quote=True)}">'
        f"{chart.text}</div>"
    )


def view_of(value: dict | None, figure_id: str) -> str | None:
    """The view a `FigureViews` reported (its `.value`) for the chart `figure_id`, else None. "{}" is a view: the student reset it."""
    view = ((value or {}).get("views") or {}).get(figure_id)
    return view if isinstance(view, str) and view else None


def _parsed(view) -> dict:
    try:
        parsed = json.loads(view)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def with_view(figure, view: str):
    """A copy of `figure` (Plotly) as `view` shows it. Names that are not in the figure, axes it does not have and a view that
    cannot be read are ignored: the figure is then as drawn. The figure itself is not changed."""
    result = type(figure)(figure)
    wanted = _parsed(view)
    # the legend entries: named traces that are not kept out of the legend (the page reports only those)
    named = [trace for trace in result.data if getattr(trace, "name", None) and trace.showlegend is not False]
    names = wanted.get("only")
    if isinstance(names, list) and any(trace.name in names for trace in named):
        for trace in named:
            trace.visible = True if trace.name in names else "legendonly"
    # a hidden list is the complete set of hidden entries: the others are shown, and an empty one shows them all
    names = wanted.get("hidden")
    if isinstance(names, list) and (not names or any(trace.name in names for trace in named)):
        for trace in named:
            if trace.name in names:
                trace.visible = "legendonly"
            elif trace.visible in (False, "legendonly"):
                trace.visible = True
    ranges = wanted.get("ranges")
    for axis, span in (ranges.items() if isinstance(ranges, dict) else []):
        if _AXIS.match(str(axis)) and isinstance(span, list) and len(span) == 2:
            try:
                result.update_layout({axis: {"range": span, "autorange": False}})
            except (TypeError, ValueError):
                pass
    return result


def last_view(adapter, step_name: str, figure_state: str) -> str | None:
    """The view the chart `figure_state` was last given in the recorded history, or None: the latest `step_name` step after the
    step that drew the chart, when the chart was not drawn again since (a step of the same kind as the one that drew it, as
    `kit.last_arrangement` compares). A notebook that is opened again shows the chart as it was left. Steps are taken in the order
    they were recorded, whatever their branch: it is for histories without branches."""
    nodes = adapter.get_tree().nodes
    if figure_state not in nodes:
        return None
    drew = nodes[figure_state].operation.name
    drawn, view = None, None
    for state_id, node in nodes.items():
        if node.operation.name == drew:
            drawn, view = state_id, None
        elif node.operation.name == step_name:
            view = node.params.get("view")
    return view if drawn == figure_state and isinstance(view, str) and view else None
