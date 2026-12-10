import marimo as mo
import pandas as pd

from provenance_widget.display import show_chart, show_table, written_name


def test_show_table_wraps_table_with_artifact_data_attributes():
    table = mo.ui.table(data=[{"a": 1}, {"a": 2}])
    wrapped = show_table(table, artifact_id="art-event-log", artifact_name="event_log.csv")
    html = wrapped.text
    assert 'data-pw-artifact-id="art-event-log"' in html
    assert 'data-pw-artifact-name="event_log.csv"' in html
    assert 'data-pw-granularity="dataset"' in html


def test_show_chart_wraps_with_chart_selection_granularity():
    chart_html = mo.Html("<div>fake-chart</div>")
    wrapped = show_chart(chart_html, artifact_id="art-process-map", artifact_name="Chart_ProcessMap")
    html = wrapped.text
    assert 'data-pw-artifact-id="art-process-map"' in html
    assert 'data-pw-granularity="chart_selection"' in html


def test_show_table_carries_a_snapshot_of_the_table_for_the_report():
    import html as htmllib
    import json

    import pandas as pd

    frame = pd.DataFrame({"incidence": [3, 2], "keys": ["x", None]}, index=pd.Index(["A_Create", "O_Create"], name="activity"))
    wrapped = show_table(mo.ui.table(frame), artifact_id="s1", artifact_name="schema_usages")

    raw = wrapped.text.split('data-pw-snapshot="', 1)[1].split('"', 1)[0]
    snapshot = json.loads(htmllib.unescape(raw))
    assert snapshot["columns"] == ["activity", "incidence", "keys"]  # the named index is shown by marimo as a column
    assert snapshot["rows"][0] == ["A_Create", "3", "x"]
    assert snapshot["rows"][1][2] == ""  # a missing value
    assert snapshot["total_rows"] == 2


def test_show_table_without_readable_data_has_no_snapshot():
    class _Unreadable:
        text = "<div>table</div>"
        data = object()

    wrapped = show_table(_Unreadable(), artifact_id="s1", artifact_name="t")
    assert "data-pw-snapshot" not in wrapped.text


def test_snapshot_of_picks_the_kind_from_the_value():
    import pandas as pd
    from matplotlib.figure import Figure

    from provenance_widget.element_snapshot import snapshot_of

    assert snapshot_of(pd.DataFrame({"a": [1]}))["kind"] == "table"
    assert snapshot_of("12000") == {"kind": "text", "text": "12000"}
    assert snapshot_of({"median": 3})["kind"] == "text"
    figure = Figure()
    figure.subplots().plot([1, 2])
    assert snapshot_of(figure)["kind"] == "image"
    assert snapshot_of(object()) is None and snapshot_of(None) is None


def test_a_figure_too_big_to_draw_gets_no_snapshot_instead_of_a_long_render():
    import time

    import plotly.graph_objects as go

    from provenance_widget.element_snapshot import MAX_DRAWN_SANKEY_NODES, snapshot_of

    size = MAX_DRAWN_SANKEY_NODES + 1
    huge = go.Figure(go.Sankey(node={"label": [str(i) for i in range(size)]}, link={"source": [0], "target": [1], "value": [1]}))

    started = time.time()
    assert snapshot_of(huge) is None
    assert time.time() - started < 1  # it never reached the image renderer


def test_snapshot_of_an_altair_chart_does_not_raise():
    import altair as alt
    import pandas as pd

    from provenance_widget.element_snapshot import snapshot_of

    chart = alt.Chart(pd.DataFrame({"x": [1, 2], "y": [3, 4]})).mark_point().encode(x="x", y="y")
    result = snapshot_of(chart)
    assert result is None or result["kind"] == "image"


def test_show_makes_any_element_pickable_with_a_snapshot_of_its_value():
    import html as htmllib
    import json

    from provenance_widget.display import show

    wrapped = show(mo.md("**median**"), artifact_id="s1", artifact_name="median", value="median = 12000")
    assert 'data-pw-artifact-name="median"' in wrapped.text
    raw = wrapped.text.split('data-pw-snapshot="', 1)[1].split('"', 1)[0]
    assert json.loads(htmllib.unescape(raw)) == {"kind": "text", "text": "median = 12000"}

    assert "data-pw-snapshot" not in show(mo.Html("<div>x</div>"), artifact_id="s1", artifact_name="x").text


def test_show_chart_with_a_figure_carries_an_image_snapshot():
    from matplotlib.figure import Figure

    figure = Figure()
    figure.subplots().plot([1, 2])
    wrapped = show_chart(mo.Html("<div>c</div>"), artifact_id="s1", artifact_name="c", figure=figure)
    assert "&quot;kind&quot;: &quot;image&quot;" in wrapped.text


class _SlowFigure:
    """Stands for a Plotly figure whose drawing never finishes (the browser that draws it does not answer)."""

    __module__ = "plotly.graph_objs"
    calls = 0

    def to_image(self, **_):
        import time

        type(self).calls += 1
        time.sleep(30)


_SlowFigure.__module__ = "plotly.graph_objs"


def test_a_figure_whose_drawing_never_finishes_is_given_up_on_and_later_ones_are_not_tried(monkeypatch):
    import time

    from provenance_widget import element_snapshot

    monkeypatch.setattr(element_snapshot, "DRAW_TIMEOUT", 0.3)
    monkeypatch.setattr(element_snapshot, "_drawing_stuck", False)
    _SlowFigure.calls = 0
    started = time.monotonic()

    assert element_snapshot.figure_png(_SlowFigure()) is None
    assert "too long" in element_snapshot.last_problem
    assert element_snapshot.figure_png(_SlowFigure()) is None  # the next one does not wait again

    assert time.monotonic() - started < 5 and _SlowFigure.calls == 1


def test_chart_snapshot_is_a_hidden_element_that_names_the_chart_it_pictures():
    import html as htmllib
    import json

    from matplotlib.figure import Figure

    from provenance_widget.display import chart_snapshot

    figure = Figure()
    figure.subplots().plot([1, 2])
    text = chart_snapshot(figure, artifact_id="s1").text
    assert 'data-pw-snapshot-for="s1"' in text and " hidden" in text
    raw = text.split('data-pw-snapshot="', 1)[1].split('"', 1)[0]
    assert json.loads(htmllib.unescape(raw))["kind"] == "image"

    assert "data-pw-snapshot" not in chart_snapshot(object(), artifact_id="s1").text  # nothing to picture: nothing to find


def test_show_table_remembers_its_written_name():
    table = mo.ui.table(pd.DataFrame({"a": [1]}))
    show_table(table, "s1", "log.events")
    assert written_name(table) == "log.events"


def test_a_written_name_follows_the_element_not_its_object_id():
    old = mo.ui.table(pd.DataFrame({"a": [1]}))
    show_table(old, "s1", "log.events")
    new = mo.ui.table(pd.DataFrame({"a": [2]}))
    new._id = old._id  # marimo hands out the same ids again when a cell reruns
    assert written_name(new) is None
    assert written_name(old._id) is None  # an id alone names nothing
