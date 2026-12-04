import pytest

go = pytest.importorskip("plotly.graph_objects")

from provenance_widget.report_targets import FADED_ALPHA, MARK_COLOR, _alpha, describe, mark_sankey  # noqa: E402

NAME = "A → K → L → Z"


def _figure(meta=True):
    # nodes: A K L M Z ; links: A>K, A>M, K>L, M>Z, L>Z
    extra = {}
    if meta:
        extra["meta"] = {
            "lcm": {
                "traces": [
                    {"name": NAME, "sequence": ["A", "K", "L", "Z"], "cases": 2, "links": [0, 2, 4], "nodes": [0, 1, 2, 4]},
                ],
                "truncated": False,
            }
        }
    return go.Figure(
        go.Sankey(
            node={"label": ["A", "K", "L", "M", "Z"], "color": ["#112233"] * 5},
            link={
                "source": [0, 0, 1, 3, 2],
                "target": [1, 3, 2, 4, 4],
                "value": [2, 1, 2, 1, 2],
                "label": ["a", "b", "c", "d", "e"],
                "color": ["rgba(10, 20, 30, 0.5)"] * 5,
            },
            **extra,
        )
    )


def test_mark_sankey_marks_the_links_of_a_trace():
    figure = _figure()
    marked, done = mark_sankey(figure, "trace", NAME)
    assert done is True
    trace = marked.data[0]
    assert trace.link.color[0] == "rgba(10, 20, 30, 1)"
    assert trace.link.color[1] == f"rgba(10, 20, 30, {FADED_ALPHA})"
    # Plotly draws a Sankey's link outlines with one colour and width for all links (a list is drawn as a thin black line), so no
    # link gets an outline: the marked ones stand out by their full colour
    assert trace.link.line.color == "rgba(0, 0, 0, 0)" and trace.link.line.width == 0
    assert trace.node.color[1] == "rgba(17, 34, 51, 1)"
    assert trace.node.color[3] == f"rgba(17, 34, 51, {FADED_ALPHA})"
    assert figure.data[0].link.color[0] == "rgba(10, 20, 30, 0.5)"
    assert NAME in marked.layout.annotations[0].text and "2 cases" in marked.layout.annotations[0].text


def test_unknown_trace_is_not_marked():
    figure = _figure()
    assert mark_sankey(figure, "trace", "A → Z") == (figure, False)


def test_figure_without_traces_is_not_marked():
    figure = _figure(meta=False)
    assert mark_sankey(figure, "trace", NAME) == (figure, False)


def test_describe_words_a_trace():
    assert describe("trace", NAME, _figure()) == f"trace {NAME}, 2 cases"
    assert describe("trace", NAME) == f"trace {NAME}"
    assert describe("trace", NAME, _figure(meta=False)) == f"trace {NAME}"


def test_node_and_link_marks_are_unchanged():
    figure = _figure()
    marked, done = mark_sankey(figure, "node", "K")
    assert done and marked.data[0].link.color[0] == f"rgba(10, 20, 30, {FADED_ALPHA})"
    marked, done = mark_sankey(figure, "link", "A -> K (a)")
    assert done and marked.data[0].link.color[0] == MARK_COLOR
    assert describe("node", "K") == "node K"


def test_named_colours_keep_their_colour():
    assert _alpha("dimgrey", 1) == "rgba(105, 105, 105, 1)"
    assert _alpha("DimGray", 0.2) == "rgba(105, 105, 105, 0.2)"
    assert _alpha("white", 0.2) == "rgba(255, 255, 255, 0.2)"
    assert _alpha("lightgrey", 1) == _alpha("lightgray", 1) == "rgba(211, 211, 211, 1)"
    assert _alpha("black", 1) == "rgba(0, 0, 0, 1)"
    assert _alpha("#abc", 1) == "rgba(170, 187, 204, 1)"
    assert _alpha("no such colour", 1) == "rgba(148, 163, 184, 1)"


def test_marked_trace_nodes_keep_their_named_colours():
    figure = _figure()
    figure.data[0].node.color = ["white", "lightgrey", "dimgrey", "black", "black"]
    marked, done = mark_sankey(figure, "trace", NAME)
    assert done
    assert list(marked.data[0].node.color) == [
        "rgba(255, 255, 255, 1)", "rgba(211, 211, 211, 1)", "rgba(105, 105, 105, 1)", f"rgba(0, 0, 0, {FADED_ALPHA})", "rgba(0, 0, 0, 1)",
    ]


def test_a_long_trace_is_shortened_in_words():
    steps = [f"S{i}" for i in range(1, 12)]
    name = " → ".join(steps)
    assert describe("trace", name) == "trace S1 → S2 → S3 → … (11 steps) … → S10 → S11"
    assert describe("trace", " → ".join(steps[:6])) == "trace " + " → ".join(steps[:6])


# --- parts of other Plotly charts: series, bar, tile, line -----------------------------------------------------------------------


import json  # noqa: E402

import numpy as np  # noqa: E402

from provenance_widget.report_targets import mark_figure, value_text  # noqa: E402

DAYS = ["2016-03-07", "2016-03-08", "2016-03-09"]


def _bars():
    return go.Figure(
        [
            go.Bar(name="A_Pending", x=DAYS, y=[412, 5, 7], marker={"color": "#1f77b4"}),
            go.Bar(name="A_Accepted", x=DAYS, y=[3, 9, 1], marker={"color": "#ff7f0e"}),
        ],
        layout={"barmode": "stack"},
    )


def _calendar():
    figure = go.Figure(
        go.Heatmap(
            z=[[1, 2], [3, 4]],
            x=["Mon", "Tue"],
            y=["W1", "W2"],
            customdata=[[["2016-03-07", 412], ["2016-03-08", 5]], [["2016-03-14", 7], ["2016-03-15", 9]]],
            xaxis="x2",
            yaxis="y2",
        )
    )
    figure.add_trace(go.Scatter(x=[0, 1], y=[0, 1], name="other"))
    figure.update_layout(xaxis2={"domain": [0.6, 1], "anchor": "y2"}, yaxis2={"domain": [0, 1], "anchor": "x2"})
    return figure


def _spectrum():
    return go.Figure(
        [go.Scattergl(x=[1, 2, 3, None, 1, 2, 3], y=[1, 2, 1, None, 5, 4, 5], mode="lines",
                    customdata=["Application_12"] * 3 + [None] + ["Application_13"] * 3)]
    )


def test_the_four_kinds_are_worded():
    assert describe("series", "A_Pending") == "series A_Pending"
    assert describe("bar", "2016-03-07 (A_Pending) = 412") == "bar 2016-03-07 of A_Pending, 412"
    assert describe("bar", "2016-03-07 = 412") == "bar 2016-03-07, 412"
    assert describe("tile", "2016-03-07 = 412") == "day 2016-03-07, 412"
    assert describe("line", "Application_12") == "case Application_12"
    assert describe("bar", "weird = text = here (x)") and describe("tile", "no equals")  # best effort, never raises
    assert describe("bar", "A (B) = 1", _bars()) == "bar A of B, 1"


def test_values_as_text_like_the_page():
    import pandas as pd

    cases = [
        ("2016-03-07T00:00:00.000000000", False, "2016-03-07"), ("2016-03-07", False, "2016-03-07"),
        ("2016-03-07T05:30:00", False, "2016-03-07 05:30"), ("2016-03-07 05:30:15.250", False, "2016-03-07 05:30:15"),
        ("2016-03-07T00:00:30Z", False, "2016-03-07 00:00:30"), (1457308800000, True, "2016-03-07"),
        (1457328600000, True, "2016-03-07 05:30"), (1457328615000, True, "2016-03-07 05:30:15"),
        (1457328600000, False, "1457328600000"), (7, False, "7"), (-3, False, "-3"), (3.0, False, "3"), (1234567, False, "1234567"),
        (0.1 + 0.2, False, "0.3"), (2.718281828, False, "2.71828"), (1234567.5, False, "1234570"),
        (0.000123456789, False, "0.000123457"), (1.23456789e-7, False, "0.000000123457"), (1e21, False, "1000000000000000000000"),
        (-0.0, False, "0"), ("Mon", False, "Mon"), ("W2", False, "W2"), ("2016-03-07 and more", False, "2016-03-07 and more"),
        (True, False, "true"), (None, False, ""), (1e18, True, "1000000000000000000"),
        ("2016-03-07T05:30:00+02:00", False, "2016-03-07T05:30:00+02:00"),
        (np.int64(7), False, "7"), (np.float32(2.5), False, "2.5"), (np.datetime64("2016-03-07T05:30"), False, "2016-03-07 05:30"),
    ]
    for value, on_date, text in cases:
        assert value_text(value, on_date) == text, (value, on_date)
    assert value_text(pd.Timestamp("2016-03-07")) == "2016-03-07" == value_text(np.datetime64("2016-03-07")) == value_text("2016-03-07")


def test_a_marked_bar_keeps_its_colour_and_the_others_are_faded():
    figure = _bars()
    before = figure.to_json()
    marked, done = mark_figure(figure, "bar", "2016-03-07 (A_Pending) = 412")
    assert done and figure.to_json() == before
    assert marked.data[0].marker.color[0] == "rgba(31, 119, 180, 1)"
    assert list(marked.data[0].marker.color[1:]) == [f"rgba(31, 119, 180, {FADED_ALPHA})"] * 2
    assert list(marked.data[1].marker.color) == [f"rgba(255, 127, 14, {FADED_ALPHA})"] * 3
    assert "bar 2016-03-07 of A_Pending, 412" in marked.layout.annotations[0].text


def test_a_bar_without_a_colour_gets_one_from_the_colourway():
    figure = go.Figure([go.Bar(name="a", x=["p", "q"], y=[1, 2])], layout={"colorway": ["#112233"]})
    marked, done = mark_figure(figure, "bar", "q (a) = 2")
    assert done and list(marked.data[0].marker.color) == [f"rgba(17, 34, 51, {FADED_ALPHA})", "rgba(17, 34, 51, 1)"]


def test_a_series_fades_the_other_traces():
    figure = _bars()
    marked, done = mark_figure(figure, "series", "A_Accepted")
    assert done and marked.data[0].opacity == FADED_ALPHA and marked.data[1].opacity is None
    assert mark_figure(figure, "series", "nobody") == (figure, False)


def test_a_tile_adds_one_rectangle_on_its_own_axes():
    figure = _calendar()
    marked, done = mark_figure(figure, "tile", "2016-03-08 = 5")
    assert done and len(marked.layout.shapes) == 1 and len(figure.layout.shapes) == 0
    shape = marked.layout.shapes[0]
    assert (shape.type, shape.xref, shape.yref) == ("rect", "x2", "y2")
    assert (shape.x0, shape.x1, shape.y0, shape.y1) == (0.5, 1.5, -0.5, 0.5)
    assert len(marked.data) == len(figure.data)
    # without customdata the tile is "x, y = z"
    plain = go.Figure(go.Heatmap(z=[[1, 2]], x=["Mon", "Tue"], y=["W1"]))
    assert mark_figure(plain, "tile", "Tue, W1 = 2")[1] is True


def test_a_line_adds_one_mark_trace():
    figure = _spectrum()
    marked, done = mark_figure(figure, "line", "Application_13")
    assert done and len(marked.data) == 2 and len(figure.data) == 1
    extra = marked.data[1]
    assert extra.line.color == MARK_COLOR and list(extra.y) == [5, 4, 5] and extra.type == "scatter"
    assert mark_figure(figure, "line", "Application_99") == (figure, False)


def test_a_missing_or_ambiguous_part_is_not_marked():
    figure = _bars()
    assert mark_figure(figure, "bar", "2016-03-07 (A_Pending) = 999") == (figure, False)
    twice = go.Figure([go.Bar(name="a", x=["p", "p"], y=[1, 1])])
    assert mark_figure(twice, "bar", "p (a) = 1") == (twice, False)
    names = go.Figure([go.Bar(name="a", x=["p"], y=[1]), go.Bar(name="a", x=["q"], y=[2])])
    assert mark_figure(names, "series", "a") == (names, False)
    assert mark_figure("not a figure", "bar", "x") == ("not a figure", False)
    assert mark_figure(figure, "bar", None) == (figure, False)


def test_details_with_equals_signs_and_brackets_are_matched_as_text():
    figure = go.Figure([go.Bar(name="a (b) = c", x=["p = q"], y=[2])])
    marked, done = mark_figure(figure, "bar", "p = q (a (b) = c) = 2")
    assert done and "Marked" in marked.layout.annotations[0].text


def test_a_sankey_is_still_marked_through_mark_figure():
    marked, done = mark_figure(_figure(), "node", "K")
    assert done and marked.data[0].node.color[1] == "rgba(17, 34, 51, 1)"


def test_hidden_and_out_of_range_parts_are_not_marked():
    from provenance_widget.figure_view import with_view

    figure = with_view(_bars(), json.dumps({"hidden": ["A_Accepted"]}))
    assert mark_figure(figure, "series", "A_Accepted") == (figure, False)
    assert mark_figure(figure, "bar", "2016-03-07 (A_Accepted) = 3") == (figure, False)
    assert mark_figure(figure, "series", "A_Pending")[1] is True
    zoomed = with_view(_bars(), json.dumps({"ranges": {"xaxis": ["2016-03-08", "2016-03-10"]}}))
    assert mark_figure(zoomed, "bar", "2016-03-07 (A_Pending) = 412") == (zoomed, False)
    assert mark_figure(zoomed, "bar", "2016-03-08 (A_Pending) = 5")[1] is True
    high = with_view(_bars(), json.dumps({"ranges": {"yaxis": [100, 500]}}))
    assert mark_figure(high, "bar", "2016-03-08 (A_Pending) = 5") == (high, False)
    assert mark_figure(high, "bar", "2016-03-07 (A_Pending) = 412")[1] is True
    cal = _calendar()
    cal.update_layout(xaxis2={"range": [-0.5, 0.5], "autorange": False})
    assert mark_figure(cal, "tile", "2016-03-08 = 5") == (cal, False)
    assert mark_figure(cal, "tile", "2016-03-07 = 412")[1] is True
    legend_only = _spectrum()
    legend_only.data[0].visible = "legendonly"
    assert mark_figure(legend_only, "line", "Application_12") == (legend_only, False)


def test_dates_match_across_numpy_pandas_and_text():
    import pandas as pd

    as_numpy = go.Figure(go.Bar(name="a", x=np.array(DAYS, dtype="datetime64[ns]"), y=[1, 2, 3]))
    as_stamps = go.Figure(go.Bar(name="a", x=[pd.Timestamp(day) for day in DAYS], y=[1, 2, 3]))
    as_text = go.Figure(go.Bar(name="a", x=[day + "T00:00:00" for day in DAYS], y=[1, 2, 3]))
    for figure in (as_numpy, as_stamps, as_text):
        assert mark_figure(figure, "bar", "2016-03-08 (a) = 2")[1] is True, figure.data[0].x


def test_binary_encoded_arrays_from_json_are_read():
    figure = go.Figure(go.Bar(name="a", x=["p", "q"], y=np.array([10, 20], dtype="int16")))
    again = go.Figure(json.loads(figure.to_json()))
    assert mark_figure(again, "bar", "q (a) = 20")[1] is True
    raw = {"data": [{"type": "bar", "name": "a", "x": ["p", "q"], "y": {"dtype": "f8", "bdata": "AAAAAAAAIEAAAAAAAAA0QA=="}}]}
    assert mark_figure(go.Figure(raw), "bar", "q (a) = 20")[1] is True


def test_an_unnamed_bar_has_no_trace_in_its_detail():
    figure = go.Figure(go.Bar(x=["p", "q"], y=[1.5, 2.25]))
    assert mark_figure(figure, "bar", "p = 1.5")[1] is True
    assert mark_figure(figure, "bar", "q = 2.25")[1] is True


# --- fix round 1 -----------------------------------------------------------------------------------------------------------------


def test_a_line_mark_does_not_give_the_chart_a_legend():
    marked, done = mark_figure(_spectrum(), "line", "Application_13")
    assert done and marked.layout.showlegend is False
    two = go.Figure([go.Scatter(x=[1, 2], y=[1, 2], name="a"), go.Scatter(x=[1, 2], y=[2, 1], name="b", customdata=["c1", "c1"])])
    assert mark_figure(two, "line", "c1")[0].layout.showlegend is True


def test_hidden_traces_keep_their_own_colour_when_a_part_is_marked():
    from provenance_widget.figure_view import with_view

    figure = with_view(_bars(), json.dumps({"hidden": ["A_Accepted"]}))
    marked, done = mark_figure(figure, "bar", "2016-03-07 (A_Pending) = 412")
    assert done and marked.data[1].marker.color == "#ff7f0e" and marked.data[1].opacity is None
    marked, done = mark_figure(figure, "series", "A_Pending")
    assert done and marked.data[1].opacity is None


def test_the_legend_of_a_long_list_fits_its_picture():
    from provenance_widget.element_snapshot import _fit_legend

    def many(n, hidden=()):
        figure = go.Figure([go.Bar(name=f"act {i}", x=["a"], y=[i + 1], visible="legendonly" if i in hidden else None) for i in range(n)])
        return figure

    short = many(5)
    assert _fit_legend(short) is short
    long = many(26)
    tall = _fit_legend(long)
    assert tall is not long and long.layout.height is None and 500 < tall.layout.height <= 1000
    assert all(t.showlegend is None for t in long.data)
    left_out = _fit_legend(many(26, hidden=range(1, 22)))  # 5 shown: only the hidden are left out, the picture keeps its size
    assert left_out.layout.height is None and left_out.layout.showlegend is True
    assert [t.showlegend for t in left_out.data[1:22]] == [False] * 21 and left_out.data[0].showlegend is None
    one = _fit_legend(many(26, hidden=range(1, 26)))
    assert one.layout.showlegend is True and sum(t.showlegend is not False for t in one.data) == 1
    huge = _fit_legend(many(80))
    assert huge.layout.height == 1000
    explicit = many(26)
    explicit.update_layout(height=1200)
    assert _fit_legend(explicit).layout.height == 1200
    horizontal = many(26)
    horizontal.update_layout(legend={"orientation": "h"})
    assert _fit_legend(horizontal) is horizontal
    slider = many(14)
    slider.update_layout(xaxis={"rangeslider": {"visible": True}})
    assert _fit_legend(slider).layout.height > 500  # 14 fit without a slider, not with one


def test_the_note_clears_subplot_titles_and_the_chart_title():
    figure = go.Figure(go.Heatmap(z=[[1]], customdata=[[["d", 1]]]), layout={"title": "t"})
    figure.add_annotation(text="Jan", xref="paper", yref="paper", x=0, y=1, yanchor="bottom", showarrow=False)
    marked, done = mark_figure(figure, "tile", "d = 1")
    note = marked.layout.annotations[-1]
    assert done and note.yshift > 14 and marked.layout.margin.t >= 150


def test_a_case_id_that_says_case_is_not_worded_twice():
    assert describe("line", "case 023") == "case 023"
    assert describe("line", "Case_7") == "Case_7"
    assert describe("line", "Application_12") == "case Application_12"


def test_stacked_and_negative_bars():
    figure = go.Figure(
        [go.Bar(name="a", x=["p", "q"], y=[3, -2]), go.Bar(name="b", x=["p", "q"], y=[4, -1])], layout={"barmode": "stack"}
    )
    assert mark_figure(figure, "bar", "q (b) = -1")[1] is True
    above = go.Figure(figure).update_layout(yaxis={"range": [0, 3], "autorange": False})
    assert mark_figure(above, "bar", "p (b) = 4") == (above, False)  # stacked on a: from 3 to 7
    assert mark_figure(above, "bar", "p (a) = 3")[1] is True
    assert mark_figure(above, "bar", "q (a) = -2") == (above, False)
    below = go.Figure(figure).update_layout(yaxis={"range": [-2.5, 0], "autorange": False})
    assert mark_figure(below, "bar", "q (b) = -1")[1] is True  # from -2 to -3, partly in view
    assert mark_figure(below, "bar", "p (a) = 3") == (below, False)


def test_heatmap_customdata_as_binary_arrays():
    import base64

    custom = np.array([[[7.0, 412.0], [8.0, 5.0]], [[9.0, 7.0], [10.0, 9.0]]])
    raw = {
        "data": [{
            "type": "heatmap", "z": [[1, 2], [3, 4]], "x": ["Mon", "Tue"], "y": ["W1", "W2"],
            "customdata": {"dtype": "f8", "bdata": base64.b64encode(custom.tobytes()).decode(), "shape": "2, 2, 2"},
        }]
    }
    figure = go.Figure(raw)
    assert mark_figure(figure, "tile", "8 = 5")[1] is True
    assert mark_figure(go.Figure(json.loads(figure.to_json())), "tile", "10 = 9")[1] is True


def test_a_nan_in_customdata_is_none_like_in_the_browser():
    figure = go.Figure(go.Heatmap(z=[[4, 5]], x=["Mon", "Tue"], y=["W1"], customdata=[[["d1", float("nan")], [float("nan"), 7]]]))
    assert mark_figure(figure, "tile", "d1 = 4")[1] is True  # the value is z
    assert mark_figure(figure, "tile", "Tue, W1 = 7")[1] is True  # no label: x, y


def test_there_is_no_series_when_the_legend_is_off():
    off = _bars().update_layout(showlegend=False)
    assert mark_figure(off, "series", "A_Pending") == (off, False)
