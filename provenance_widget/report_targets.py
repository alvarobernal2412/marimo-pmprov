"""What the report says about a pinned element: plain words for it, and its mark on a Plotly chart.

A pin is recorded as a granularity and a detail (see `resolvers.ts`): a node by its label, a link as
`source -> target (label)`, where the label of a Linear Continuous Process Mapper link is the activity it adds with the
number of cases, such as `A_Cancelled (6840)`. In the report a reader needs those in words, and needs to see which part of
the map the finding is about, so `describe()` words the pin and `mark_sankey()` draws the map with only that part in colour.

Parts of other Plotly charts are pinned as `series <name>`, `bar <x> (<trace>) = <y>`, `tile <label> = <value>` and `line <case>`
(see `plotly-marks.ts`, whose text `value_text()` reproduces). A detail is never parsed to find its part: the details of all the
candidates of the figure are built and compared with it, and `mark_figure()` marks the part only when exactly one matches.
"""
from __future__ import annotations

import base64
import datetime as dt
import math
import re
from decimal import Decimal
from typing import Any

MARK_COLOR = "rgba(245, 158, 11, 0.95)"
MARK_EDGE = "#B45309"
FADED_ALPHA = 0.2
_MAX_LABEL_CHARS = 70


def _flat(text: Any) -> str:
    """A label as one line of text: Plotly allows HTML and line breaks in labels."""
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", str(text))).strip()


def _split_link(detail: str) -> tuple[str, str, str] | None:
    """`source -> target (label)` as (source, target, label); a node label can hold commas and brackets."""
    source, arrow, rest = detail.partition(" -> ")
    if not arrow:
        return None
    if rest.startswith("{"):
        depth, end = 0, -1
        for index, char in enumerate(rest):
            depth += char == "{"
            depth -= char == "}"
            if depth == 0:
                end = index + 1
                break
        target, tail = rest[:end], rest[end:]
    else:
        target, _, tail = rest.partition(" (")
        tail = " (" + tail if tail else ""
    tail = tail.strip()
    if not (tail.startswith("(") and tail.endswith(")")):
        return None
    return source.strip(), target.strip(), tail[1:-1].strip()


def _activity_and_count(label: str) -> tuple[str, int | None]:
    match = re.fullmatch(r"(.*?)\s*\((\d[\d,]*)\)", label)
    if not match:
        return label, None
    return match.group(1), int(match.group(2).replace(",", ""))


def _shorten(label: str) -> str:
    if len(label) <= _MAX_LABEL_CHARS:
        return label
    names = [part.strip() for part in label.strip("{}").split(",")]
    return f"a state of {len(names)} activities"


def _stored_traces(trace: Any) -> list[dict]:
    """The traces a Linear Continuous Process Mapper figure carries in the `meta` of its Sankey trace."""
    meta = getattr(trace, "meta", None)
    lcm = meta.get("lcm") if isinstance(meta, dict) else None
    traces = lcm.get("traces") if isinstance(lcm, dict) else None
    return [t for t in traces or () if isinstance(t, dict)]


def _find_trace(trace: Any, name: str) -> dict | None:
    """The one stored trace with this name, or None (a truncated map does not store every trace)."""
    found = [t for t in _stored_traces(trace) if t.get("name") == name]
    return found[0] if len(found) == 1 else None


_SHOWN_WHOLE = 6


def _short_trace(name: str) -> str:
    """A trace's name for reading: whole up to six steps, else its first three and last two with the number of steps.

    The same shortening as the panel (`shortTraceName` in traces.ts); the recorded name stays whole for matching.
    """
    steps = name.split(" → ")
    if len(steps) <= _SHOWN_WHOLE:
        return name
    return f"{' → '.join(steps[:3])} → … ({len(steps)} steps) … → {' → '.join(steps[-2:])}"


def describe(granularity: str | None, detail: str | None, figure: Any = None) -> str | None:
    """The pin in words, or None when it is not a node, a link or a trace.

    The figure is optional and only gives the number of cases of a trace.
    """
    if not detail:
        return None
    if granularity == "trace":
        text = f"trace {_short_trace(detail)}"
        sankey = _sankey(figure) if figure is not None else None
        stored = _find_trace(sankey, detail) if sankey is not None else None
        cases = stored.get("cases") if stored else None
        if isinstance(cases, int):
            text += f", {cases:,} case" + ("" if cases == 1 else "s")
        return text
    if granularity in _PLOT_KINDS:
        try:
            return _describe_part(granularity, detail, figure)
        except Exception:
            return f"{_PLOT_WORDS[granularity]} {detail}"
    if granularity == "node":
        return f"node {_shorten(detail)}"
    if granularity == "link":
        parts = _split_link(detail)
        if parts is None:
            return None
        source, target, label = parts
        activity, count = _activity_and_count(label)
        text = f"link into {activity}"
        if count is not None:
            text += f", {count:,} cases"
        if "{" not in source and "{" not in target:
            text += f" (from {source} to {target})"
        return text
    return None


# CSS names of the colours a map can use for its nodes (the Linear Continuous Process Mapper colours them white, lightgrey,
# dimgrey and black), as red, green, blue.
_NAMED = {
    "white": (255, 255, 255),
    "black": (0, 0, 0),
    "lightgrey": (211, 211, 211),
    "lightgray": (211, 211, 211),
    "dimgrey": (105, 105, 105),
    "dimgray": (105, 105, 105),
    "grey": (128, 128, 128),
    "gray": (128, 128, 128),
    "darkgrey": (169, 169, 169),
    "darkgray": (169, 169, 169),
    "silver": (192, 192, 192),
    "gainsboro": (220, 220, 220),
    "whitesmoke": (245, 245, 245),
}


def _rgb(color: Any) -> tuple[int, int, int] | None:
    """The red, green, blue of a colour given as a name the map uses, `#rgb`, `#rrggbb` or `rgb()`/`rgba()`; else None."""
    text = str(color or "").strip()
    named = _NAMED.get(text.lower())
    if named:
        return named
    match = re.fullmatch(r"#([0-9a-fA-F]{3})", text)
    if match:
        red, green, blue = (int(digit * 2, 16) for digit in match.group(1))
        return red, green, blue
    match = re.fullmatch(r"#([0-9a-fA-F]{6})", text)
    if match:
        value = match.group(1)
        red, green, blue = (int(value[i : i + 2], 16) for i in (0, 2, 4))
        return red, green, blue
    match = re.fullmatch(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*[\d.]+\s*)?\)", text)
    if match:
        return int(match.group(1)), int(match.group(2)), int(match.group(3))
    return None


def _alpha(color: Any, alpha: float) -> str:
    """The colour with another opacity; anything not understood becomes a neutral grey."""
    red, green, blue = _rgb(color) or (148, 163, 184)
    return f"rgba({red}, {green}, {blue}, {alpha})"


def _per_mark(colors: Any, count: int) -> list:
    if isinstance(colors, str) or colors is None:
        return [colors] * count
    return list(colors)[:count] + [None] * max(count - len(colors), 0)


def _sankey(figure: Any):
    for trace in getattr(figure, "data", None) or ():
        if getattr(trace, "type", "") == "sankey":
            return trace
    return None


def _find(trace: Any, granularity: str, detail: str) -> int | None:
    """The index of the one node or link a pin names, or None when it is not there or is ambiguous."""
    labels = [_flat(label) for label in (trace.node.label or ())]
    wanted = _flat(detail)
    if granularity == "node":
        found = [i for i, label in enumerate(labels) if label == wanted]
    else:
        link_labels = trace.link.label
        if link_labels is None:
            return None
        sources, targets = trace.link.source or (), trace.link.target or ()
        found = [
            i
            for i in range(len(sources))
            if f"{labels[sources[i]]} -> {labels[targets[i]]} ({_flat(link_labels[i])})" == wanted
        ]
    return found[0] if len(found) == 1 else None


def mark_sankey(figure: Any, granularity: str | None, detail: str | None) -> tuple[Any, bool]:
    """(a copy of the figure with the pinned node or link emphasised and the rest faded, True), else (figure, False).

    The pin has to name exactly one node or link of the map. A figure that is not a Sankey, a pin of another kind, or a pin
    that cannot be found leaves the figure as it is, so the report never marks the wrong element.
    """
    if granularity not in ("node", "link", "trace") or not detail:
        return figure, False
    try:
        import plotly.graph_objects as go

        trace = _sankey(figure)
        if trace is None:
            return figure, False
        if granularity == "trace":
            stored = _find_trace(trace, detail)
            if stored is None:
                return figure, False
            index = None
        else:
            index = _find(trace, granularity, detail)
            if index is None:
                return figure, False
        marked = go.Figure(figure)
        marked_trace = _sankey(marked)
        node_count = len(marked_trace.node.label or ())
        link_count = len(marked_trace.link.source or ())
        node_colors = [_alpha(c, FADED_ALPHA) for c in _per_mark(marked_trace.node.color, node_count)]
        link_colors = [_alpha(c, FADED_ALPHA) for c in _per_mark(marked_trace.link.color, link_count)]
        if granularity == "trace":
            own_nodes, own_links = _per_mark(trace.node.color, node_count), _per_mark(trace.link.color, link_count)
            for i in stored.get("nodes") or ():
                if 0 <= i < node_count:
                    node_colors[i] = _alpha(own_nodes[i], 1)
            for i in stored.get("links") or ():
                if 0 <= i < link_count:
                    link_colors[i] = _alpha(own_links[i], 1)
        elif granularity == "node":
            node_colors[index] = _alpha(_per_mark(trace.node.color, node_count)[index], 1)
        else:
            link_colors[index] = MARK_COLOR
        marked_trace.node.color = node_colors
        marked_trace.link.color = link_colors
        # Plotly 7 draws the outline of every link with one colour and width: lists of them are drawn as a thin black line around
        # each link (and lists for the nodes are ignored the same way). So no link gets an outline, the nodes keep the map's own,
        # and what is marked stands out by its full colour against the faded rest.
        marked_trace.link.line = {"color": "rgba(0, 0, 0, 0)", "width": 0}
        # A picture has no tooltip, so the number the reader would hover for is written on the figure.
        top = max((marked.layout.margin.t or 0), 60)
        marked.update_layout(margin={"t": top})
        marked.add_annotation(
            text=f"<b>Marked:</b> {describe(granularity, detail, figure)}",
            xref="paper", yref="paper", x=0, y=1, yshift=14, xanchor="left", yanchor="bottom", showarrow=False,
            font={"size": 16, "color": MARK_EDGE},
        )
        return marked, True
    except Exception:
        return figure, False


# --- parts of other Plotly charts ------------------------------------------------------------------------------------------------

_PLOT_KINDS = ("series", "bar", "tile", "line")
_PLOT_WORDS = {"series": "series", "bar": "bar", "tile": "day", "line": "case"}
_DATE_TEXT = re.compile(r"(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?Z?", re.ASCII)
_HIDDEN = (False, "legendonly")
_NO_LEGEND = ("heatmap", "sankey")  # types whose traces have no legend entry


def _date_text(year: str, month: str, day: str, hours: str = "00", minutes: str = "00", seconds: str = "00") -> str:
    text = f"{year}-{month}-{day}"
    if seconds != "00":
        return f"{text} {hours}:{minutes}:{seconds}"
    if hours != "00" or minutes != "00":
        return f"{text} {hours}:{minutes}"
    return text


def _plain_number(number: float) -> str:
    """An integral number as digits, any other rounded to 6 significant digits and written without an exponent."""
    if isinstance(number, int):
        return str(number)
    if number == int(number):
        return str(int(number))
    rounded = float(f"{number:.6g}")
    if rounded == int(rounded):
        return str(int(rounded))
    return format(Decimal(repr(rounded)), "f")


def value_text(value: Any, on_date_axis: bool = False) -> str:
    """A value as the text of a detail, the same as `valueText` in plotly-marks.ts.

    A date is `YYYY-MM-DD`, plus ` HH:MM` when not midnight, plus `:SS` when there are seconds; on a date axis a number is epoch
    milliseconds. An integer is plain digits; any other number is rounded to 6 significant digits, no exponent; the rest is its text.
    """
    value = _plain(value)
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            return "NaN" if math.isnan(value) else ("Infinity" if value > 0 else "-Infinity")
        if on_date_axis:
            try:
                moment = dt.datetime(1970, 1, 1) + dt.timedelta(milliseconds=int(value))
                return _date_text(
                    f"{moment.year:04d}", f"{moment.month:02d}", f"{moment.day:02d}",
                    f"{moment.hour:02d}", f"{moment.minute:02d}", f"{moment.second:02d}",
                )
            except (OverflowError, ValueError):
                pass  # outside the range of dates: the number itself
        return _plain_number(value)
    if isinstance(value, str):
        match = _DATE_TEXT.fullmatch(value)
        return _date_text(*(group or "00" for group in match.groups())) if match else value
    return str(value)


def _plain(value: Any) -> Any:
    """Python values for what a figure holds: numpy arrays and scalars, Plotly 7 `{"dtype", "bdata"}` arrays, dates."""
    import numpy as np

    if isinstance(value, float):
        return value if math.isfinite(value) else None  # the page gets such a number as null
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, dict):
        if "bdata" in value and "dtype" in value:
            array = np.frombuffer(base64.b64decode(value["bdata"]), dtype=np.dtype(value["dtype"]))
            shape = value.get("shape")
            if shape:
                array = array.reshape([int(part) for part in str(shape).split(",")])
            return _plain(array)
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, np.ndarray):
        if value.dtype.kind == "M":
            text = np.datetime_as_string(value, unit="ms")
            return [None if item == "NaT" else item for item in text.ravel().tolist()] if text.ndim <= 1 else _plain(text.tolist())
        return _plain(value.tolist())
    if isinstance(value, np.datetime64):
        return None if np.isnat(value) else str(np.datetime_as_string(value, unit="ms"))
    if isinstance(value, np.generic):
        return _plain(value.item())
    if isinstance(value, (dt.datetime, dt.date)):
        return value.isoformat()  # a pandas Timestamp too; NaT is not a datetime
    if isinstance(value, (list, tuple)):
        return [_plain(item) for item in value]
    if hasattr(value, "tolist"):
        return _plain(value.tolist())
    return value if type(value).__name__ != "NaTType" else None


def _list(value: Any) -> list:
    value = _plain(value)
    return value if isinstance(value, list) else []


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _has_name(name: Any) -> bool:
    return name is not None and name != ""


def _date_ms(text: Any) -> float | None:
    match = _DATE_TEXT.fullmatch(text) if isinstance(text, str) else None
    if not match:
        return None
    try:
        parts = [int(group or 0) for group in match.groups()]
        moment = dt.datetime(*parts, tzinfo=dt.timezone.utc)
    except ValueError:
        return None
    return moment.timestamp() * 1000


def _ms_text(milliseconds: float) -> str:
    moment = dt.datetime(1970, 1, 1) + dt.timedelta(milliseconds=milliseconds)
    return moment.strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


class _Axis:
    """One axis of a figure as the marks need it: its kind (date, category or number), where a value lies, and its fixed range."""

    def __init__(self, layout: dict, traces: list[dict], letter: str, ref: str | None):
        ref = ref or letter
        self.letter, self.ref = letter, ref
        spec = layout.get(f"{letter}axis{ref[1:]}")
        self.spec = _plain(spec) if isinstance(spec, dict) else {}
        self._traces = traces
        self._values: list | None = None
        self._kind: str | None = None
        self._cats: list | None = None

    def _data(self) -> list:
        if self._values is None:
            self._values = []
            for trace in self._traces:
                own = trace.get(f"{self.letter}axis") or self.letter
                if own == self.ref and trace.get("type") != "sankey":
                    self._values += [v for v in _list(trace.get(self.letter)) if v is not None and v != ""]
        return self._values

    @property
    def kind(self) -> str:
        if self._kind is None:
            declared = self.spec.get("type")
            if declared in ("date", "category"):
                self._kind = declared
            elif declared in ("linear", "log"):
                self._kind = "number"
            else:
                data = self._data()
                if all(_is_number(v) for v in data):
                    self._kind = "number"
                elif all(isinstance(v, str) and _date_ms(v) is not None for v in data):
                    self._kind = "date"
                else:
                    self._kind = "category"
        return self._kind

    @property
    def date(self) -> bool:
        return self.kind == "date"

    def coord(self, value: Any) -> float | None:
        """Where a value lies on the axis (milliseconds, a category's position, a number), or None when that is not known."""
        value = _plain(value)
        if value is None or isinstance(value, bool):
            return None
        if self.kind == "category":
            if self._cats is None:
                given = [str(c) for c in _list(self.spec.get("categoryarray"))]
                self._cats = given + [c for c in dict.fromkeys(str(v) for v in self._data()) if c not in given]
            text = str(value)
            return float(self._cats.index(text)) if text in self._cats else None
        if isinstance(value, str):
            return _date_ms(value) if self.kind == "date" else None
        return float(value) if _is_number(value) else None

    def layout_value(self, coord: float) -> Any:
        return _ms_text(coord) if self.kind == "date" else coord

    @property
    def span(self) -> tuple[float, float] | None:
        """The range the student zoomed to (or the figure fixes), or None for an axis that fits its data."""
        shown = _list(self.spec.get("range"))
        if len(shown) != 2 or self.spec.get("autorange") in (True, "reversed", "min reversed", "max reversed"):
            return None
        low, high = (float(v) if _is_number(v) else self.coord(v) for v in shown)  # a category axis is ranged by position
        if low is None or high is None:
            return None
        return (min(low, high), max(low, high))

    def sees(self, start: float | None, end: float | None) -> bool:
        """Whether anything from `start` to `end` is inside the range; with no range, or no position known, it is."""
        span = self.span
        if span is None or start is None or end is None:
            return True
        low, high = min(start, end), max(start, end)
        if low == high:
            return span[0] <= low <= span[1]
        return high > span[0] and low < span[1]


_TRACE_KEYS = ("type", "name", "visible", "mode", "orientation", "xaxis", "yaxis", "x", "y", "z", "customdata", "showlegend", "legendgroup")


class _Candidate:
    def __init__(self, detail: str, trace: int, **where: Any):
        self.detail, self.trace, self.where = detail, trace, where


class _Plot:
    """A figure read as plain Python: its traces, layout and axes, and the candidate parts of each kind."""

    def __init__(self, figure: Any):
        parts = figure.to_dict()
        self.layout = parts.get("layout") or {}
        self.traces = [{key: trace[key] for key in _TRACE_KEYS if key in trace} for trace in parts.get("data") or ()]
        self._axes: dict[tuple[str, str], _Axis] = {}

    def axis(self, letter: str, trace: dict) -> _Axis:
        ref = trace.get(f"{letter}axis") or letter
        if (letter, ref) not in self._axes:
            self._axes[(letter, ref)] = _Axis(self.layout, self.traces, letter, ref)
        return self._axes[(letter, ref)]

    def shown(self, trace: dict) -> bool:
        return trace.get("visible") not in _HIDDEN

    def candidates(self, granularity: str) -> list[_Candidate]:
        return {"series": self._series, "bar": self._bars, "tile": self._tiles, "line": self._lines}[granularity]()

    def _series(self) -> list[_Candidate]:
        if self.layout.get("showlegend") is False:
            return []
        return [
            _Candidate(str(trace["name"]), index)
            for index, trace in enumerate(self.traces)
            if _has_name(trace.get("name")) and trace.get("showlegend") is not False and trace.get("type") not in _NO_LEGEND
        ]

    def _bars(self) -> list[_Candidate]:
        stacked = (self.layout.get("barmode") or "group") in ("stack", "relative")
        totals: dict[tuple, list[float]] = {}
        found = []
        for index, trace in enumerate(self.traces):
            if trace.get("type") != "bar" or not self.shown(trace):
                continue
            xa, ya = self.axis("x", trace), self.axis("y", trace)
            horizontal = trace.get("orientation") == "h"
            xs, ys = _list(trace.get("x")), _list(trace.get("y"))
            where, size = (ya, xa) if horizontal else (xa, ya)
            places, values = (ys, xs) if horizontal else (xs, ys)
            name = f" ({trace['name']})" if _has_name(trace.get("name")) else ""
            for j in range(max(len(xs), len(ys))):
                value = values[j] if j < len(values) else None
                if not _is_number(value) or value == 0:
                    continue  # a bar with no size is nothing to point at
                place = places[j] if j < len(places) and places[j] is not None else None
                key = (xa.ref, ya.ref, horizontal, repr(place if place is not None else j))
                below = totals.setdefault(key, [0.0, 0.0])
                side = 0 if value >= 0 else 1
                base = below[side] if stacked else 0.0
                if stacked:
                    below[side] += value
                centre = where.coord(place) if place is not None else float(j)
                reach = 0.4 if where.kind == "category" else 0.0
                if not where.sees(None if centre is None else centre - reach, None if centre is None else centre + reach):
                    continue
                if not size.sees(base, base + value):
                    continue
                detail = f"{value_text(xs[j] if j < len(xs) else None, xa.date)}{name} = {value_text(ys[j] if j < len(ys) else None, ya.date)}"
                found.append(_Candidate(detail, index, point=j))
        return found

    def _tiles(self) -> list[_Candidate]:
        found = []
        for index, trace in enumerate(self.traces):
            if trace.get("type") != "heatmap" or not self.shown(trace):
                continue
            xa, ya = self.axis("x", trace), self.axis("y", trace)
            rows = [_list(row) for row in _list(trace.get("z"))]
            columns = max((len(row) for row in rows), default=0)
            xs, ys = _list(trace.get("x")), _list(trace.get("y"))
            custom = [_list(row) for row in _list(trace.get("customdata"))]
            x_edges = _edges(_centres(xa, xs, columns))
            y_edges = _edges(_centres(ya, ys, len(rows)))
            for r, row in enumerate(rows):
                for c, value in enumerate(row):
                    if not _is_number(value):
                        continue  # a blank tile
                    if not (xa.sees(x_edges[c], x_edges[c + 1]) if x_edges else True) or not (ya.sees(y_edges[r], y_edges[r + 1]) if y_edges else True):
                        continue
                    data = custom[r][c] if r < len(custom) and c < len(custom[r]) else None
                    given = data if isinstance(data, list) else None
                    if given and given[0] is not None:
                        label = value_text(given[0])
                    else:
                        label = f"{value_text(xs[c] if c < len(xs) and xs[c] is not None else c)}, {value_text(ys[r] if r < len(ys) and ys[r] is not None else r)}"
                    shown = given[1] if given and len(given) > 1 and given[1] is not None else value
                    found.append(_Candidate(f"{label} = {value_text(shown)}", index, row=r, column=c, x_edges=x_edges, y_edges=y_edges))
        return found

    def _lines(self) -> list[_Candidate]:
        found = []
        for index, trace in enumerate(self.traces):
            if trace.get("type") not in ("scatter", "scattergl") or not self.shown(trace):
                continue
            if "lines" not in (trace.get("mode") or "lines"):
                continue
            custom = _list(trace.get("customdata"))
            if not custom:
                continue
            xa, ya = self.axis("x", trace), self.axis("y", trace)
            xs, ys = _list(trace.get("x")), _list(trace.get("y"))
            count = max(len(xs), len(ys))

            def ok(i: int) -> bool:
                return all(_usable(items[i] if i < len(items) else None) for items in (xs, ys))

            runs, start = [], -1
            for i in range(count):
                if ok(i) and start < 0:
                    start = i
                if not ok(i):
                    if start >= 0:
                        runs.append((start, i))
                    start = -1
            if start >= 0:
                runs.append((start, count))
            for first, end in runs:
                if end - first < 2 or first >= len(custom):
                    continue
                datum = custom[first]
                ident = datum[0] if isinstance(datum, list) and datum else datum
                if ident is None or ident == "" or isinstance(datum, list) and not datum:
                    continue
                px = [xa.coord(v) for v in xs[first:end]]
                py = [ya.coord(v) for v in ys[first:end]]
                known_x, known_y = [v for v in px if v is not None], [v for v in py if v is not None]
                if known_x and known_y and not (xa.sees(min(known_x), max(known_x)) and ya.sees(min(known_y), max(known_y))):
                    continue
                found.append(_Candidate(value_text(ident), index, first=first, end=end))
        return found


def _usable(value: Any) -> bool:
    if value is None or value == "":
        return False
    return not (isinstance(value, float) and math.isnan(value))


def _centres(axis: _Axis, values: list, count: int) -> list[float]:
    """The positions of a heatmap's columns (or rows): those of its labels when it has one for each, else 0, 1, 2..."""
    if len(values) == count:
        coords = [axis.coord(v) for v in values]
        if all(c is not None for c in coords):
            return coords  # type: ignore[return-value]
    return [float(i) for i in range(count)]


def _edges(centres: list[float]) -> list[float]:
    """The edges between the centres of cells, the outer ones as far out as the first and last cell are wide."""
    if not centres:
        return []
    if len(centres) == 1:
        return [centres[0] - 0.5, centres[0] + 0.5]
    edges = [centres[0] - (centres[1] - centres[0]) / 2]
    edges += [(centres[i] + centres[i + 1]) / 2 for i in range(len(centres) - 1)]
    edges.append(centres[-1] + (centres[-1] - centres[-2]) / 2)
    return edges


def _find_part(plot: _Plot, granularity: str, detail: str) -> _Candidate | None:
    """The one candidate whose detail is this text, or None (none, or more than one: they cannot be told apart)."""
    found = [part for part in plot.candidates(granularity) if part.detail == detail]
    if len(found) != 1:
        return None
    part = found[0]
    if granularity == "series" and not plot.shown(plot.traces[part.trace]):
        return None  # its legend entry is crossed out: the part is not in the picture
    return part


def _colorway(figure: Any) -> list[str]:
    way = list(figure.layout.colorway or ())
    if not way:
        try:
            import plotly.io as pio

            way = list(pio.templates[pio.templates.default].layout.colorway or ())
        except Exception:
            way = []
    return way or ["#1f77b4"]


def _annotate(marked: Any, words: str | None) -> None:
    """A picture has no tooltip, so what is marked is written on the figure."""
    # a figure with a title keeps it above the plot: the note goes between the title and the plot
    titled = bool(getattr(marked.layout.title, "text", None))
    # subplot titles are annotations just above their plot: the note goes above them too
    subplots = any(
        getattr(a, "yref", None) == "paper" and (a.y or 0) >= 0.95 and getattr(a, "yanchor", None) in (None, "auto", "bottom")
        for a in marked.layout.annotations or ()
    )
    lift = 30 if subplots else 0
    more_lines = len(re.findall("<br", marked.layout.title.text or ""))  # the title stands in the middle of the margin
    marked.update_layout(margin={"t": max((marked.layout.margin.t or 0), (100 + 24 * more_lines if titled else 60) + lift + (20 if subplots else 0))})
    marked.add_annotation(
        text=f"<b>Marked:</b> {words}",
        xref="paper", yref="paper", x=0, y=1, yshift=14 + lift, xanchor="left", yanchor="bottom", showarrow=False,
        font={"size": 16, "color": MARK_EDGE},
    )


def _mark_bar(marked: Any, plot: _Plot, part: _Candidate) -> None:
    way = _colorway(marked)
    for index, trace in enumerate(marked.data):
        if not plot.shown(plot.traces[index]):
            continue  # a hidden entry keeps its own colour, so its legend swatch stays as it was
        if getattr(trace, "type", "") != "bar":
            if index != part.trace:
                trace.opacity = FADED_ALPHA
            continue
        count = max(len(_list(plot.traces[index].get("x"))), len(_list(plot.traces[index].get("y"))))
        base = trace.marker.color
        colors = _per_mark(base if base is not None else way[index % len(way)], count)
        trace.marker.color = [
            (_alpha(c, 1) if _rgb(c) else MARK_COLOR) if index == part.trace and j == part.where["point"] else _alpha(c, FADED_ALPHA)
            for j, c in enumerate(colors)
        ]
        edge = trace.marker.line.color if isinstance(trace.marker.line.color, str) else "rgba(0, 0, 0, 0)"
        width = trace.marker.line.width if isinstance(trace.marker.line.width, (int, float)) else 0
        trace.marker.line = {
            "color": [MARK_EDGE if index == part.trace and j == part.where["point"] else edge for j in range(count)],
            "width": [2.5 if index == part.trace and j == part.where["point"] else width for j in range(count)],
        }


def _mark_series(marked: Any, plot: _Plot, part: _Candidate) -> None:
    own = plot.traces[part.trace]
    for index, trace in enumerate(marked.data):
        other = plot.traces[index]
        if not plot.shown(other):
            continue
        same = other.get("name") == own.get("name") or (
            own.get("legendgroup") and other.get("legendgroup") == own.get("legendgroup")
        )
        if not same:
            trace.opacity = FADED_ALPHA


def _mark_tile(marked: Any, plot: _Plot, part: _Candidate) -> None:
    trace = plot.traces[part.trace]
    xa, ya = plot.axis("x", trace), plot.axis("y", trace)
    r, c = part.where["row"], part.where["column"]
    x_edges, y_edges = part.where["x_edges"], part.where["y_edges"]
    marked.add_shape(
        type="rect", xref=xa.ref, yref=ya.ref,
        x0=xa.layout_value(x_edges[c]), x1=xa.layout_value(x_edges[c + 1]),
        y0=ya.layout_value(y_edges[r]), y1=ya.layout_value(y_edges[r + 1]),
        line={"color": MARK_EDGE, "width": 4}, fillcolor="rgba(0, 0, 0, 0)", layer="above",
    )


def _mark_line(marked: Any, plot: _Plot, part: _Candidate) -> None:
    import plotly.graph_objects as go

    trace = plot.traces[part.trace]
    first, end = part.where["first"], part.where["end"]
    if marked.layout.showlegend is None:
        # a second trace would make Plotly draw a legend the chart did not have
        entries = [t for t in plot.traces if t.get("showlegend") is not False and t.get("type") not in _NO_LEGEND]
        marked.update_layout(showlegend=len(entries) > 1)
    marked.add_trace(
        go.Scatter(
            x=_list(trace.get("x"))[first:end], y=_list(trace.get("y"))[first:end], mode="lines",
            line={"color": MARK_COLOR, "width": 5}, xaxis=trace.get("xaxis") or "x", yaxis=trace.get("yaxis") or "y",
            showlegend=False, hoverinfo="skip",
        )
    )


_MARKERS = {"series": _mark_series, "bar": _mark_bar, "tile": _mark_tile, "line": _mark_line}


def mark_figure(figure: Any, granularity: str | None, detail: str | None) -> tuple[Any, bool]:
    """(a copy of the figure with the pinned part marked, True), else (figure, False).

    A Sankey node, link or trace is marked by `mark_sankey`. On any other Plotly figure a pin is a legend entry (`series`), a bar, a
    heatmap tile or a line: its detail has to be the detail of exactly one part that is in the picture, which a hidden trace, or
    a part outside the range the figure is zoomed to, is not. Anything else leaves the figure as it is, so the report never marks
    the wrong element.
    """
    if granularity in ("node", "link", "trace"):
        return mark_sankey(figure, granularity, detail)
    if granularity not in _PLOT_KINDS or not detail:
        return figure, False
    try:
        import plotly.graph_objects as go

        if not hasattr(figure, "to_dict") or _sankey(figure) is not None:
            return figure, False
        plot = _Plot(figure)
        part = _find_part(plot, granularity, detail)
        if part is None:
            return figure, False
        marked = go.Figure(figure)
        _MARKERS[granularity](marked, plot, part)
        _annotate(marked, describe(granularity, detail, figure))
        return marked, True
    except Exception:
        return figure, False


def _describe_part(granularity: str, detail: str, figure: Any) -> str:
    word = _PLOT_WORDS[granularity]
    if granularity == "line" and detail.lower().startswith("case"):
        return detail  # the id already says what it is
    if granularity in ("series", "line"):
        return f"{word} {detail}"
    left, equals, value = detail.rpartition(" = ")
    if not equals:
        return f"{word} {detail}"
    if granularity == "tile":
        return f"{word} {left}, {value}"
    place, name = left, ""
    split = _bar_parts(detail, figure)
    if split is not None:
        place, name = split
    else:
        head, paren, rest = left.partition(" (")
        if paren and rest.endswith(")"):
            place, name = head, rest[:-1]
    return f"{word} {place}" + (f" of {name}" if name else "") + f", {value}"


def _bar_parts(detail: str, figure: Any) -> tuple[str, str] | None:
    """The place and the trace name of a bar, read from the figure when it holds exactly that bar (names can hold ` (`)."""
    if figure is None or not hasattr(figure, "to_dict"):
        return None
    plot = _Plot(figure)
    found = [part for part in plot.candidates("bar") if part.detail == detail]
    if len(found) != 1:
        return None
    trace = plot.traces[found[0].trace]
    name = str(trace["name"]) if _has_name(trace.get("name")) else ""
    left = detail.rpartition(" = ")[0]
    if name and left.endswith(f" ({name})"):
        return left[: -len(f" ({name})")], name
    return (left, "") if not name else None
