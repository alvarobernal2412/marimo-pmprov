"""Which legend entries a Plotly chart shows and which axis ranges it has can be recorded as a step, without drawing it again."""
import html as htmllib
import json
from types import SimpleNamespace

import pytest

go = pytest.importorskip("plotly.graph_objects")

from provenance_widget.display import now_as  # noqa: E402
from provenance_widget.figure_view import FigureViews, last_view, view_of, watched_view, with_view  # noqa: E402


def bars(*names):
    return go.Figure([go.Bar(name=name, x=[1], y=[1]) for name in names])


FIGURE = bars("A", "B", "C")
MO = SimpleNamespace(Html=lambda text: SimpleNamespace(text=text))


def test_only_shows_the_named_traces_and_leaves_the_figure():
    figure = bars("A", "B", "C")
    shown = with_view(figure, '{"only": ["B"]}')
    assert [t.visible for t in shown.data] == ["legendonly", True, "legendonly"]
    assert [t.visible for t in figure.data] == [None, None, None]


def test_a_hidden_list_is_the_complete_set_of_hidden_entries():
    drawn = bars("A", "B", "C")
    drawn.data[0].visible = drawn.data[1].visible = "legendonly"
    assert [t.visible for t in with_view(drawn, '{"hidden": []}').data] == [True, True, None]  # every entry is shown again
    assert [t.visible for t in with_view(drawn, '{"hidden": ["C"]}').data] == [True, True, "legendonly"]


def test_traces_that_are_not_in_the_legend_are_left_alone():
    figure = bars("A", "B")
    figure.data[1].showlegend = False
    assert [t.visible for t in with_view(figure, '{"only": ["A"]}').data] == [True, None]
    assert [t.visible for t in with_view(figure, '{"hidden": ["A"]}').data] == ["legendonly", None]


def test_hidden_hides_the_named_traces():
    shown = with_view(FIGURE, '{"hidden": ["A", "C"]}')
    assert [t.visible for t in shown.data] == ["legendonly", None, "legendonly"]


def test_ranges_are_set():
    shown = with_view(FIGURE, json.dumps({"ranges": {"xaxis": ["2016-03-01", "2016-04-01"], "yaxis": [0, 5]}}))
    assert tuple(shown.layout.xaxis.range) == ("2016-03-01", "2016-04-01") and shown.layout.xaxis.autorange is False
    assert tuple(shown.layout.yaxis.range) == (0, 5) and shown.layout.yaxis.autorange is False
    assert FIGURE.layout.xaxis.range is None


def test_the_empty_view_is_the_figure_as_drawn():
    assert with_view(FIGURE, "{}") == FIGURE


@pytest.mark.parametrize("view", ['{"only": ["Z"]}', '{"hidden": ["Z"]}', "no json", None, "[]", '{"ranges": {"bogus": [1, 2], "xaxis": [1]}}'])
def test_unknown_names_and_bad_text_change_nothing(view):
    assert with_view(FIGURE, view) == FIGURE


def test_an_isolation_of_26_long_names_is_applied():
    names = [f"Activity number {i} with a rather long name" for i in range(26)]
    shown = with_view(bars(*names), json.dumps({"only": [names[1]]}))
    assert [t.name for t in shown.data if t.visible is True] == [names[1]]  # that two isolations differ early is tested on viewOf


def test_views_of_two_charts_do_not_overwrite_each_other():
    value = {"views": {"a": '{"only": ["A"]}', "b": "{}"}}
    assert view_of(value, "a") == '{"only": ["A"]}'
    assert view_of(value, "b") == "{}"  # a reset is a view like any other
    assert view_of(value, "c") is None and view_of(None, "a") is None and view_of({"views": {"a": 1}}, "a") is None
    assert FigureViews().views == {}


def _tree(*steps):
    nodes = {sid: SimpleNamespace(operation=SimpleNamespace(name=name), params=params) for sid, name, params in steps}
    return SimpleNamespace(get_tree=lambda: SimpleNamespace(nodes=nodes))


def test_the_last_view_is_of_the_chart_as_it_is_drawn():
    adapter = _tree(("s1", "draw", {}), ("s2", "zoom", {"view": '{"only": ["A"]}'}), ("s3", "zoom", {"view": "{}"}))
    assert last_view(adapter, "zoom", "s1") == "{}"
    assert last_view(adapter, "zoom", "nope") is None


def test_a_view_of_a_chart_drawn_again_is_not_the_last_view():
    adapter = _tree(("s1", "draw", {}), ("s2", "zoom", {"view": '{"only": ["A"]}'}), ("s3", "draw", {}))
    assert last_view(adapter, "zoom", "s1") is None  # drawn again since
    assert last_view(adapter, "zoom", "s3") is None  # no view of this drawing yet


def test_the_chart_is_marked_with_its_id_and_the_view_it_is_drawn_with():
    framed = watched_view(MO, SimpleNamespace(text="<p>c</p>"), 'a "b"')
    assert framed.text == '<div data-pw-view="a &quot;b&quot;" data-pw-view-applied="{}"><p>c</p></div>'
    applied = watched_view(MO, SimpleNamespace(text="<p>c</p>"), "a", '{"only": ["A"]}').text
    assert 'data-pw-view-applied="{&quot;only&quot;: [&quot;A&quot;]}"' in applied


def test_now_as_escapes_and_carries_a_table_snapshot():
    import pandas as pd

    text = now_as('s"1', "s2", "the <chart>", value=pd.DataFrame({"a": [1]}), view='{"only": ["A"]}').text
    assert 'data-pw-now-for="s&quot;1"' in text and 'data-pw-artifact-id="s2"' in text and "hidden" in text
    assert 'data-pw-artifact-name="the &lt;chart&gt;"' in text
    assert 'data-pw-view-recorded="{&quot;only&quot;: [&quot;A&quot;]}"' in text
    raw = text.split('data-pw-snapshot="', 1)[1].split('"', 1)[0]
    assert json.loads(htmllib.unescape(raw))["columns"] == ["a"]
    plain = now_as("s1", "s2", "n", view="{}").text
    assert 'data-pw-view-recorded="{}"' in plain and "data-pw-snapshot" not in plain
    assert "data-pw-view-recorded" not in now_as("s1", "s2", "n").text
