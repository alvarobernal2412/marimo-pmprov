"""What a picked element carries into an annotation (and so into the exported report), as plain JSON.

A snapshot is {"kind": "table" | "text" | "image", ...}; `snapshot_of()` builds one from the value an element shows
and the report draws it back (see export_pdf.py). Targets without a snapshot (or with an unknown kind) fall back to
looking the output up at the recorded step.
"""
from __future__ import annotations

import base64
import io
import threading
from typing import Any

SNAPSHOT_ROWS = 20
SNAPSHOT_COLUMNS = 12
SNAPSHOT_CELL_CHARS = 60
SNAPSHOT_TEXT_CHARS = 2000
SNAPSHOT_IMAGE_MAX_BYTES = 600_000  # a snapshot travels in the page, the widget state and the annotation target
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
# A Sankey this large (a sequence-based process map of a real log can have thousands of nodes) takes many seconds to
# render to an image and comes out unreadable, and the render blocks the cell that shows it.
MAX_DRAWN_SANKEY_NODES = 1500


def _too_big_to_draw(figure: Any) -> bool:
    data = getattr(figure, "data", None)
    if not isinstance(data, (list, tuple)):  # a Plotly figure's data is a tuple of traces; an Altair chart's is a DataFrame
        return False
    for trace in data:
        labels = getattr(getattr(trace, "node", None), "label", None)
        if labels is not None and len(labels) > MAX_DRAWN_SANKEY_NODES:
            return True
    return False


# Why the last figure could not be drawn, for a report to say. Plotly draws a figure with kaleido, which needs a Chrome browser on
# the machine; a hosted notebook has none.
last_problem: str | None = None
_browser_tried = False


def _fetch_browser() -> bool:
    """Download the browser kaleido draws with, once. A big download, so only a report being exported does it."""
    global _browser_tried
    if _browser_tried:
        return False
    _browser_tried = True
    try:
        import plotly.io as pio

        get = getattr(pio, "get_chrome", None)
        if get is None:
            import kaleido

            get = kaleido.get_chrome_sync
        get()
        return True
    except Exception:
        return False


DRAW_TIMEOUT = 30.0  # seconds a Plotly figure may take to draw; a healthy machine needs a few
_drawing_stuck = False


def _plotly_png(obj: Any, scale: float) -> bytes:
    """`obj.to_image`, given up on after DRAW_TIMEOUT. The browser kaleido draws with can fail to answer, and a notebook must not
    wait on it for ever. Once that happened, later figures are not tried: each would wait just as long."""
    global _drawing_stuck
    problem = "Drawing the figure took too long: the browser that draws it did not answer."
    if _drawing_stuck:
        raise TimeoutError(problem)
    done: dict = {}

    def work() -> None:
        try:
            done["png"] = obj.to_image(format="png", scale=scale)  # needs the kaleido package, and Chrome
        except BaseException as error:
            done["error"] = error

    worker = threading.Thread(target=work, name="pmprov-draw", daemon=True)
    worker.start()
    worker.join(DRAW_TIMEOUT)
    if worker.is_alive():
        _drawing_stuck = True
        raise TimeoutError(problem)
    if "error" in done:
        raise done["error"]
    return done["png"]


def _without_webgl(figure: Any) -> Any:
    """A copy of a Plotly figure with its `Scattergl` traces as `Scatter` (a headless Chrome may have no WebGL to draw them with);
    the figure itself when it has none, or when the copy cannot be made."""
    try:
        if not any(getattr(trace, "type", "") == "scattergl" for trace in getattr(figure, "data", ()) or ()):
            return figure
        import plotly.graph_objects as go

        parts = figure.to_dict()
        for trace in parts["data"]:
            if trace.get("type") == "scattergl":
                trace["type"] = "scatter"
        return go.Figure(parts)
    except Exception:
        return figure


_LEGEND_ENTRY = 20  # pixels a legend entry takes
_MAX_PICTURE_HEIGHT = 1000
_NO_ENTRY = ("heatmap", "sankey")


def _hidden(trace: Any) -> bool:
    return trace.visible in (False, "legendonly")


def _fit_legend(figure: Any) -> Any:
    """The figure for its picture: when a vertical legend does not fit the height (Plotly cuts it off, and the part of it that shows
    which entry is on can be the part that is cut), its hidden entries are left out, and if it still does not fit the picture is made
    higher, up to 1000 pixels. A figure whose legend fits is returned as it is; the caller's figure is never changed."""
    try:
        layout = figure.layout
        if layout.showlegend is False or (layout.legend.orientation or "v") == "h":
            return figure
        entries = [
            i for i, t in enumerate(figure.data)
            if getattr(t, "name", None) not in (None, "") and t.showlegend is not False and t.type not in _NO_ENTRY
        ]
        if not entries:
            return figure
        top = 100 if layout.margin.t is None else layout.margin.t
        bottom = 80 if layout.margin.b is None else layout.margin.b
        # a range slider takes about 16 % of the height off the plot, and the legend is cut at the bottom of the plot
        share = 0.84 if any(getattr(getattr(layout[axis], "rangeslider", None), "visible", None) for axis in layout if axis.startswith("xaxis")) else 1.0
        title = 24 if getattr(layout.legend.title, "text", None) else 0
        height = layout.height or 500
        spare = top + bottom + title + 10

        def fits(count: int, tall: float) -> bool:
            return count * _LEGEND_ENTRY + spare <= tall * share

        if fits(len(entries), height):
            return figure
        import plotly.graph_objects as go

        copy = go.Figure(figure)
        for index in entries:
            if _hidden(figure.data[index]):
                copy.data[index].showlegend = False
        kept = [index for index in entries if not _hidden(figure.data[index])]
        if kept:
            copy.update_layout(showlegend=True)  # a single shown trace gets no legend by default
        if not fits(len(kept), height):
            copy.update_layout(height=int(max(height, min(_MAX_PICTURE_HEIGHT, (len(kept) * _LEGEND_ENTRY + spare) / share))))
        return copy
    except Exception:
        return figure


def figure_png(obj: Any, dpi: int = 200, scale: float = 2, install_browser: bool = False) -> bytes | None:
    """PNG bytes for a matplotlib, Altair, Plotly or PIL figure, else None (`last_problem` says why, when it is known).

    With `install_browser`, a Plotly figure on a machine without Chrome first downloads one (once)."""
    global last_problem
    last_problem = None
    module = type(obj).__module__
    try:
        if module.startswith("matplotlib"):
            figure = obj if hasattr(obj, "savefig") else getattr(obj, "figure", None) or obj.get_figure()
            buffer = io.BytesIO()
            figure.savefig(buffer, format="png", dpi=dpi, bbox_inches="tight")
            return buffer.getvalue()
        if module.startswith("altair"):
            import vl_convert

            return vl_convert.vegalite_to_png(obj.to_dict(), scale=scale)
        if module.startswith("plotly"):
            drawn = _fit_legend(_without_webgl(obj))
            try:
                return _plotly_png(drawn, scale)
            except RuntimeError as problem:
                if install_browser and "Chrome" in str(problem) and _fetch_browser():
                    return _plotly_png(drawn, scale)
                raise
        if module.startswith("PIL"):
            buffer = io.BytesIO()
            obj.save(buffer, format="PNG")
            return buffer.getvalue()
    except Exception as problem:
        last_problem = " ".join(str(problem).split())
        return None
    return None


def _cell(value) -> str:
    try:
        if value is None or value != value:  # None or NaN
            return ""
    except Exception:
        pass
    text = str(value)
    return text if len(text) <= SNAPSHOT_CELL_CHARS else text[: SNAPSHOT_CELL_CHARS - 1] + "…"


def table_snapshot(data) -> dict | None:
    """The head of a table as {"kind": "table", "columns", "rows", "total_rows", "total_columns"}, or None."""
    try:
        frame = data
        if not hasattr(frame, "iloc"):
            if hasattr(frame, "to_pandas"):
                frame = frame.to_pandas()
            else:
                import pandas as pd

                frame = pd.DataFrame(frame)
        # a named index (e.g. the activity of a per-activity summary) is shown by marimo as a column
        if any(name is not None for name in frame.index.names):
            frame = frame.reset_index()
        # marimo adds bookkeeping columns (such as _marimo_row_id) that its table does not show
        frame = frame.drop(columns=[c for c in frame.columns if str(c).startswith("_marimo_")])
        head = frame.iloc[:SNAPSHOT_ROWS, :SNAPSHOT_COLUMNS]
        return {
            "kind": "table",
            "columns": [str(c) for c in head.columns],
            "rows": [[_cell(v) for v in row] for row in head.itertuples(index=False, name=None)],
            # a notebook that stores the first rows of a table only tells its size in `attrs`
            "total_rows": int(frame.attrs.get("pw_total_rows") or len(frame)),
            "total_columns": int(frame.attrs.get("pw_total_columns") or frame.shape[1]),
        }
    except Exception:
        return None


def text_snapshot(value: Any) -> dict | None:
    try:
        text = value if isinstance(value, str) else repr(value)
    except Exception:
        return None
    if len(text) > SNAPSHOT_TEXT_CHARS:
        text = text[: SNAPSHOT_TEXT_CHARS - 1] + "…"
    return {"kind": "text", "text": text}


def image_snapshot(png: bytes | None) -> dict | None:
    if not png or len(png) > SNAPSHOT_IMAGE_MAX_BYTES:
        return None
    return {"kind": "image", "png": base64.b64encode(png).decode("ascii")}


def snapshot_of(value: Any) -> dict | None:
    """A snapshot of whatever an element shows: a table, a figure / image, or plain text. None if unsupported."""
    if value is None:
        return None
    if isinstance(value, (bytes, bytearray)):
        return image_snapshot(bytes(value)) if bytes(value[:8]) == _PNG_MAGIC else None
    if isinstance(value, (str, int, float, bool, dict, list, tuple)):
        return text_snapshot(value)
    if hasattr(value, "columns") and hasattr(value, "shape") and len(value.shape) == 2:
        return table_snapshot(value)
    if _too_big_to_draw(value):
        return None  # the report then draws it from the recorded step, once, when it is exported
    # reduced resolution: the picture has to travel with the annotation
    return image_snapshot(figure_png(value, dpi=110, scale=1.5))
