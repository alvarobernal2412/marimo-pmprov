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
    _esm = "export default { render({ el }) { el.style.display = 'none'; } };"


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
    `kit.last_arrangement` compares). A notebook that is opened again shows the chart as it was left."""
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
