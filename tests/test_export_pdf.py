import base64
import io
from datetime import date

import pytest

pytest.importorskip("reportlab")
pypdf = pytest.importorskip("pypdf")
import pandas as pd  # noqa: E402

from provenance_widget.export_pdf import build_pdf, collect_rows  # noqa: E402
from provenance_widget.interfaces import EmptyProvenanceSource  # noqa: E402
from provenance_widget.widget import ProvenancePanel  # noqa: E402


def text_of(pdf: bytes) -> str:
    """The text of every page, whitespace collapsed (the embedded font hides it from a byte search)."""
    reader = pypdf.PdfReader(io.BytesIO(pdf))
    return " ".join(" ".join(page.extract_text().split()) for page in reader.pages)


def _node(state_id, parent, name, params=None, annotations=()):
    return {
        "stateId": state_id,
        "parentStateId": parent,
        "operation": {"name": name},
        "params": params or {},
        "annotations": list(annotations),
    }


def _annotation(annotation_id, title, timestamp, tags=(), artifacts=(), note=None):
    return {
        "annotationId": annotation_id,
        "title": title,
        "note": note or title,
        "tags": [{"name": t, "color": "#64748B"} for t in tags],
        "artifacts": list(artifacts),
        "author": {"display_name": "A"},
        "timestamp": timestamp,
    }


TREE = {
    "nodes": {
        "s1": _node("s1", None, "load"),
        "s2": _node("s2", "s1", "filter", {"year": 2020}),
        "s3": _node("s3", "s2", "group"),
    }
}


def test_rows_are_ordered_by_time_with_step_numbers_and_settings():
    late = _annotation("b", "late", "2026-01-02T10:00:00Z")
    early = _annotation("a", "early", "2026-01-01T10:00:00Z")
    rows = collect_rows(
        TREE, [{"stateId": "s3", "annotation": late}, {"stateId": "s2", "annotation": early}], [], {}, {}
    )
    assert [r.annotation["title"] for r in rows] == ["early", "late"]
    assert [(r.step, r.operation) for r in rows] == [(2, "filter"), (3, "group")]
    assert rows[1].params == {"year": 2020}  # settings chosen earlier stay in force
    assert [r.own_params for r in rows] == [{"year": 2020}, {}]  # the report prints only the step's own


def test_rows_apply_removals_edits_and_hide_the_stored_copy_of_a_commit():
    kept = _annotation("kept", "kept", "2026-01-01T10:00:00Z")
    edited = _annotation("edited", "old title", "2026-01-02T10:00:00Z")
    gone = _annotation("gone", "gone", "2026-01-03T10:00:00Z")
    stored_copy = _annotation("src-1", "kept", "2026-01-01T10:00:00Z")
    tree = {"nodes": {**TREE["nodes"], "s2": _node("s2", "s1", "filter", annotations=[stored_copy])}}
    commits = [{"stateId": s, "annotation": a} for s, a in (("s2", kept), ("s3", edited), ("s3", gone))]
    rows = collect_rows(tree, commits, ["gone"], {"edited": {"title": "new title"}}, {"kept": "src-1"})
    assert [r.annotation["title"] for r in rows] == ["kept", "new title"]


def test_pdf_has_annotation_tags_target_step_and_table_caption():
    frame = pd.DataFrame({"activity": list("abc"), "n": [1, 2, 3]})
    ref = {"artifactId": "s2", "artifactName": "by_activity", "granularity": "dataset", "detail": None}
    rows = collect_rows(
        TREE,
        [{"stateId": "s2", "annotation": _annotation("a", "Peak", "2026-01-01T10:00:00Z", ["urgent"], [ref], "Unusual peak")}],
        [], {}, {},
    )
    pdf = build_pdf(rows, lambda row, ref: frame, compress=False)
    assert pdf.startswith(b"%PDF")
    text = text_of(pdf)
    for expected in ("Unusual peak", "#urgent", "Step 2: filter", "Target by_activity", "Table 1. by_activity at step 2", "first 3 of 3 rows"):
        assert expected in text, expected


def test_unrecoverable_target_is_reported_not_fatal():
    ref = {"artifactId": "s2", "artifactName": "gone_df", "granularity": "dataset", "detail": None}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    assert "could not be recovered" in text_of(build_pdf(rows, lambda row, ref: None, compress=False))


def test_whole_analysis_annotation_and_empty_report():
    rows = collect_rows(TREE, [{"stateId": "s3", "annotation": _annotation("a", "overall", "2026-01-01T10:00:00Z")}], [], {}, {})
    assert "the whole analysis at this step" in text_of(build_pdf(rows, None, compress=False))
    assert "No annotations have been recorded yet" in text_of(build_pdf([], None, compress=False))


def test_matplotlib_figure_is_embedded_as_an_image():
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots()
    ax.bar(["a", "b"], [1, 2])
    ref = {"artifactId": "s2", "artifactName": "chart", "granularity": "chart_selection", "detail": None}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    pdf = build_pdf(rows, lambda row, ref: fig, compress=False)
    assert "Figure 1. chart at step 2" in text_of(pdf) and b"/Subtype /Image" in pdf
    plt.close(fig)


class _SnapshotSource(EmptyProvenanceSource):
    def __init__(self, values):
        self.values = values

    def snapshot_bindings(self, state_id):
        return set(self.values)

    def snapshot(self, state_id, names=None):
        return {n: v for n, v in self.values.items() if names is None or n in names}


def test_panel_exports_and_answers_the_sidebar_request(tmp_path):
    panel = ProvenancePanel(_SnapshotSource({"event_log": pd.DataFrame({"a": [1]})}), mode="analyst")
    panel.widget.tree = {"nodes": {"s1": _node("s1", None, "load")}}
    ref = {"artifactId": "s1", "artifactName": "event_log.csv", "granularity": "dataset", "detail": None}
    panel.widget.commits = [{"stateId": "s1", "annotation": _annotation("a", "First look", "2026-01-01T10:00:00Z", artifacts=[ref])}]

    out = tmp_path / "report.pdf"
    assert panel.export_pdf(out).startswith(b"%PDF") and out.read_bytes().startswith(b"%PDF")

    panel.widget.export_request = {"requestId": "r1"}
    result = panel.widget.export_result
    assert result["requestId"] == "r1" and result["filename"] == "annotated_analysis_report.pdf"
    assert base64.b64decode(result["data"]).startswith(b"%PDF")


def test_reviewer_cannot_export_through_the_sidebar():
    panel = ProvenancePanel(mode="reviewer")
    panel.widget.export_request = {"requestId": "r1"}
    assert panel.widget.export_result == {}


def test_demo_source_is_flagged_once_instead_of_failing_per_annotation(monkeypatch):
    ref = {"artifactId": "s2", "artifactName": "cost_model.pkl", "granularity": "dataset", "detail": None}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    pdf = build_pdf(rows, lambda row, ref: None, compress=False, stores_outputs=False)
    text = text_of(pdf)
    assert "Demo source" in text and "could not be recovered" not in text

    panel = ProvenancePanel(mode="analyst")  # EmptyProvenanceSource: no snapshots
    panel.widget.tree = TREE
    panel.widget.commits = [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}]
    seen = {}
    import provenance_widget.export_pdf as export_module

    real = export_module.build_pdf
    monkeypatch.setattr(export_module, "build_pdf", lambda *a, **kw: seen.update(kw) or real(*a, **kw))
    panel.export_pdf()
    assert seen["stores_outputs"] is False


def test_every_entry_names_its_author_and_the_byline_lists_them_when_asked():
    def rows_by(*names):
        commits = [
            {"stateId": "s2", "annotation": {**_annotation(f"a{i}", f"n{i}", f"2026-01-0{i + 1}T10:00:00Z"), "author": {"display_name": name}}}
            for i, name in enumerate(names)
        ]
        return collect_rows(TREE, commits, [], {}, {})

    one = text_of(build_pdf(rows_by("Alice", "Alice"), None, compress=False, include_authors=True))
    assert one.count("Alice") == 3  # the byline, and each of the two entries
    two = text_of(build_pdf(rows_by("Alice", "Bob"), None, compress=False, include_authors=True))
    assert two.count("Alice") == 2 and two.count("Bob") == 2
    plain = text_of(build_pdf(rows_by("Alice", "Bob"), None, compress=False))
    assert plain.count("Alice") == 1 and plain.count("Bob") == 1  # no byline, still the entries


def test_a_picked_table_is_drawn_from_its_snapshot_not_from_the_state_it_was_recorded_at():
    """A table built inside a display cell is bound to no step; what the analyst picked is what the report shows."""
    stored_for_the_step = pd.DataFrame({"unrelated": ["event log row"]})
    ref = {
        "artifactId": "s2", "artifactName": "schema_usages", "granularity": "dataset", "detail": "row 1",
        "snapshot": {"columns": ["activity", "incidence"], "rows": [["A_Create", "1538"], ["O_Create", "2082"]],
                     "total_rows": 24, "total_columns": 3},
    }
    rows = collect_rows(
        TREE, [{"stateId": "s2", "annotation": _annotation("a", "Schemas", "2026-01-01T10:00:00Z", artifacts=[ref])}],
        [], {}, {},
    )
    text = text_of(build_pdf(rows, lambda row, ref: stored_for_the_step, compress=False))
    assert "A_Create" in text and "2082" in text
    assert "event log row" not in text
    assert "first 2 of 24 rows" in text


def _picked(snapshot):
    ref = {"artifactId": "s2", "artifactName": "picked", "granularity": "dataset", "detail": None, "snapshot": snapshot}
    return collect_rows(
        TREE, [{"stateId": "s2", "annotation": _annotation("a", "note", "2026-01-01T10:00:00Z", artifacts=[ref])}],
        [], {}, {},
    )


def test_a_picked_text_is_drawn_as_text():
    rows = _picked({"kind": "text", "text": "median requested amount: 12000"})
    text = text_of(build_pdf(rows, lambda row, ref: pd.DataFrame({"unrelated": [1]}), compress=False))
    assert "median requested amount: 12000" in text and "Text 1." in text


def test_a_picked_image_is_drawn_as_a_figure():
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    from provenance_widget.element_snapshot import snapshot_of

    figure, axis = plt.subplots()
    axis.plot([1, 2, 3])
    rows = _picked(snapshot_of(figure))
    plt.close(figure)
    text = text_of(build_pdf(rows, None, compress=False))
    assert "Figure 1." in text


def test_authors_are_left_out_unless_asked_for():
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z")}], [], {}, {})
    assert "A ·" not in text_of(build_pdf(rows, None, compress=False)).split("Annotations", 1)[0]


def test_settings_keep_short_scalars_and_drop_data_arguments():
    from provenance_widget.export_pdf import _operation_label, _readable_settings

    noisy = {
        "unit": "D", "case_count": 1500, "full_width": True, "frames": {"_cell_TXez_filtered_log": "<DataFrame 49x22>"},
        "data": "[{'rel_log_time': '49'...", "columns": ["a", "b"], "__receiver__": "x", "window_start": "2016-01-01 09:51:15+00:00",
        "iterable": "...te files', 'W_Handle leads',", "on_apply": None,
    }
    assert _readable_settings(noisy) == [
        ("unit", "D"), ("case count", "1500"), ("full width", "True"), ("window start", "2016-01-01 09:51:15+00:00"),
    ]
    assert _operation_label("_cell_TXez_filtered_log") == "filtered log"
    assert _operation_label("filter") == "filter"
    assert _operation_label("set_summary[['a', 'b']].sort_values(['a'], ascending=False).reset_index") == "set summary"
    assert _operation_label("x" * 60) == "x" * 39 + "…"


def test_settings_are_printed_only_when_asked_for():
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z")}], [], {}, {})
    assert "year = 2020" not in text_of(build_pdf(rows, None, compress=False))
    assert "year = 2020" in text_of(build_pdf(rows, None, compress=False, include_settings=True))


class _TupleStepSource(_SnapshotSource):
    """A step that returned ``figure, meta = ...``: the annotation's variable cannot be told from the step alone."""

    def __init__(self, values, bound):
        super().__init__(values)
        self.bound = bound

    def snapshot_bindings(self, state_id):
        return set(self.values)

    def variable_for_artifact(self, state_id, artifact_id):
        return None

    def variables_for_artifact(self, state_id, artifact_id):
        return list(self.bound)


def _panel_with(source):
    panel = ProvenancePanel(source, mode="reviewer")
    panel.widget.tree = {"nodes": {"s1": _node("s1", None, "draw_map")}}
    ref = {"artifactId": "s1", "artifactName": "process_map", "granularity": "chart_selection", "detail": None}
    panel.widget.commits = [{"stateId": "s1", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}]
    return panel


def test_a_tuple_step_shows_the_one_variable_that_is_a_table_or_figure():
    frame = pd.DataFrame({"a": [1, 2]})
    panel = _panel_with(_TupleStepSource({"map_table": frame, "map_meta": {"nodes": 3}}, ["map_table", "map_meta"]))
    text = text_of(panel.export_pdf())
    assert "could not be recovered" not in text and "Table 1. process_map at step 1" in text


def test_a_tuple_step_with_two_things_to_show_is_not_guessed():
    panel = _panel_with(_TupleStepSource({"one": pd.DataFrame({"a": [1]}), "two": pd.DataFrame({"b": [2]})}, ["one", "two"]))
    assert "could not be recovered" in text_of(panel.export_pdf())


def _real_panel(tmp_path, steps):
    """A panel over real pmprov (the adapter), after *steps* = [(raw_line, targets, rows or a function)] have been traced."""
    from types import SimpleNamespace

    from tracker.runtime import RuntimeTracker
    from tracker.storage import DuckDBSQLiteBackend

    from provenance_widget.pmprov_adapter import PmprovAdapter

    storage = DuckDBSQLiteBackend(db_path=tmp_path / "prov.db", artifact_dir=tmp_path / "art")
    rt = RuntimeTracker(storage=storage, session_id="t", history_name="test")
    states = []
    for raw_line, targets, rows in steps:
        rt.trace_step(func=rows if callable(rows) else (lambda rows=rows: pd.DataFrame({"v": list(range(rows))})), func_name="make", raw_line=raw_line,
                      args=[], kwargs={}, targets=targets)
        states.append(rt._current_state_id)
    adapter = PmprovAdapter(rt)
    adapter.settle()
    panel = ProvenancePanel(adapter, mode="reviewer")
    panel.widget.tree = {"nodes": {state: _node(state, None, "make") for state in states}}
    return panel, states, lambda state: SimpleNamespace(state_id=state)


def test_the_value_of_an_annotation_on_a_several_target_step_comes_back_at_that_state(tmp_path):
    panel, (state,), row = _real_panel(tmp_path, [("m.result, m.variants = make()", ["m.result", "m.variants"], 3)])
    ref = {"artifactId": state, "artifactName": state}

    value = panel._artifact_value(row(state), ref)

    assert value is not None and len(value) == 3


def test_the_value_of_an_annotation_on_a_no_target_step_comes_back_at_that_state(tmp_path):
    panel, (state, later), row = _real_panel(tmp_path, [("agent.run()", [], 2), ("a = make()", ["a"], 4)])
    ref = {"artifactId": state, "artifactName": state}

    value = panel._artifact_value(row(state), ref)

    assert value is not None and len(value) == 2
    assert panel._artifact_value(row(later), {"artifactId": later, "artifactName": "a"}).shape[0] == 4  # the next step is unaffected


def test_a_report_with_a_note_on_a_several_target_step_shows_its_table(tmp_path):
    panel, (state,), _ = _real_panel(tmp_path, [("m.result, m.variants = make()", ["m.result", "m.variants"], 3)])
    ref = {"artifactId": state, "artifactName": state, "granularity": "chart_selection", "detail": None}
    panel.widget.commits = [{"stateId": state, "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}]

    assert "could not be recovered" not in text_of(panel.export_pdf())


def test_a_tuple_step_on_real_pmprov_still_shows_its_one_table(tmp_path):
    # A tuple split is the several-target case that still reaches _shown_by_tuple_step: variable_for_artifact gives None for it.
    panel, (state,), row = _real_panel(
        tmp_path, [("frame, info = make()", ["frame", "info"], lambda: (pd.DataFrame({"v": [1, 2]}), {"rows": 2}))]
    )

    value = panel._artifact_value(row(state), {"artifactId": state, "artifactName": state})

    assert value is not None and len(value) == 2


# --- what the report says about a pin, and how it marks it ---------------------------------------------------------------


def _sankey():
    import plotly.graph_objects as go

    return go.Figure(go.Sankey(
        node={"label": ["START", "{A_Create Application}", "{A_Create Application, A_Concept}"], "color": ["#aaaaaa", "#ff7f0e", "#9467bd"]},
        link={"source": [0, 1], "target": [1, 2], "value": [10, 8], "label": ["A_Create Application (10)", "A_Concept (8)"],
              "color": ["rgba(255, 127, 14, 0.6)", "rgba(148, 103, 189, 0.6)"]},
    ))


def test_a_pinned_link_is_worded_for_a_reader():
    from provenance_widget.report_targets import describe

    assert describe("link", "START -> {A_Create Application} (A_Create Application (10))") == "link into A_Create Application, 10 cases"
    assert describe("link", "A_Incomplete -> A_Pending (A_Pending (4937))") == "link into A_Pending, 4,937 cases (from A_Incomplete to A_Pending)"
    assert describe("link", "{A, B} -> {A, B, O_Sent (mail and online)} (O_Sent (mail and online) (17228))") == "link into O_Sent (mail and online), 17,228 cases"
    assert describe("node", "{EMPTY TRACE}") == "node {EMPTY TRACE}"
    assert describe("cell", "row 1, column a = 2") is None and describe("link", None) is None


def test_the_pinned_link_is_in_colour_and_the_rest_is_faded():
    from provenance_widget.report_targets import mark_sankey

    figure = _sankey()
    marked, done = mark_sankey(figure, "link", "{A_Create Application} -> {A_Create Application, A_Concept} (A_Concept (8))")
    assert done and marked is not figure
    link = marked.data[0].link
    assert link.color[1].startswith("rgba(245, 158, 11") and link.color[0].endswith("0.2)")
    assert marked.data[0].node.color[0].endswith("0.2)")
    assert "A_Concept, 8 cases" in marked.layout.annotations[0].text
    assert figure.data[0].link.color[1] == "rgba(148, 103, 189, 0.6)"  # the recorded figure is not changed


def test_a_pinned_node_keeps_its_colour():
    from provenance_widget.report_targets import mark_sankey

    marked, done = mark_sankey(_sankey(), "node", "{A_Create Application}")
    assert done and marked.data[0].node.color[1] == "rgba(255, 127, 14, 1)" and marked.data[0].node.color[2].endswith("0.2)")


def test_a_pin_that_is_not_found_leaves_the_figure_alone():
    from provenance_widget.report_targets import mark_sankey

    figure = _sankey()
    for granularity, detail in (("link", "X -> Y (Z (1))"), ("node", "nowhere"), ("cell", "row 1"), ("link", None)):
        assert mark_sankey(figure, granularity, detail) == (figure, False)
    assert mark_sankey("not a figure", "link", "a -> b (c (1))") == ("not a figure", False)


def test_a_dict_of_counts_is_drawn_as_a_table():
    ref = {"artifactId": "s2", "artifactName": "summary", "granularity": "dataset", "detail": None}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    text = text_of(build_pdf(rows, lambda row, ref: {"cases": 31509, "events": 1202267}, compress=False))
    assert "Table 1. summary at step 2" in text and "31,509" in text and "{'cases'" not in text


def test_entries_are_grouped_under_a_heading_per_task():
    def entry(annotation_id, stamp, tags):
        return {"stateId": "s2", "annotation": _annotation(annotation_id, annotation_id, stamp, tags=tags)}

    commits = [entry("first", "2026-01-01T10:00:00Z", ["task9"]), entry("second", "2026-01-01T10:01:00Z", ["task8"]),
               entry("third", "2026-01-01T10:02:00Z", ["task9"])]
    text = text_of(build_pdf(collect_rows(TREE, commits, [], {}, {}), None, compress=False))
    assert text.index("Task 9") < text.index("first") < text.index("third") < text.index("Task 8") < text.index("second")
    plain = text_of(build_pdf(collect_rows(TREE, [entry("only", "2026-01-01T10:00:00Z", [])], [], {}, {}), None, compress=False))
    assert "Task " not in plain and "Annotations" in plain


def test_a_map_drawn_for_the_same_step_and_element_is_drawn_once():
    ref = {"artifactId": "s2", "artifactName": "process_map", "granularity": "chart_selection", "detail": None}
    commits = [{"stateId": "s2", "annotation": _annotation(f"a{i}", "x", f"2026-01-01T10:0{i}:00Z", artifacts=[ref])} for i in range(2)]
    text = text_of(build_pdf(collect_rows(TREE, commits, [], {}, {}), lambda row, ref: pd.DataFrame({"a": [1]}), compress=False))
    assert text.count("Table 1. process_map") == 1 and "Same as Table 1." in text and "Table 2." not in text


def test_the_header_names_one_time_when_all_were_written_in_the_same_minute():
    def entry(annotation_id, stamp):
        return {"stateId": "s2", "annotation": _annotation(annotation_id, annotation_id, stamp)}

    same = text_of(build_pdf(collect_rows(TREE, [entry("a", "2026-01-01T10:00:05Z"), entry("b", "2026-01-01T10:00:50Z")], [], {}, {}), None, compress=False))
    assert "written between" not in same and "written 01 Jan 2026" in same
    apart = text_of(build_pdf(collect_rows(TREE, [entry("a", "2026-01-01T10:00:00Z"), entry("b", "2026-01-01T11:00:00Z")], [], {}, {}), None, compress=False))
    assert "written between" in apart


# --- a Plotly figure on a machine without Chrome ---------------------------------------------------------------------------------

_ONE_PIXEL_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


class _NeedsChrome:
    """Looks like a Plotly figure: it can only be drawn once a Chrome browser has been fetched."""

    __module__ = "plotly.graph_objs._figure"
    has_chrome = False

    def to_image(self, format="png", scale=2):
        if not _NeedsChrome.has_chrome:
            raise RuntimeError("Kaleido requires Google Chrome to be installed.  Install it by running:  $ plotly_get_chrome")
        return _ONE_PIXEL_PNG


def _one_figure_report(figure):
    ref = {"artifactId": "s2", "artifactName": "process_map", "granularity": "chart_selection", "detail": None}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    return text_of(build_pdf(rows, lambda row, ref: figure, compress=False))


@pytest.fixture
def no_chrome(monkeypatch):
    import plotly.io as pio

    import provenance_widget.element_snapshot as snapshots

    _NeedsChrome.has_chrome = False
    monkeypatch.setattr(snapshots, "_browser_tried", False)
    fetched = []
    monkeypatch.setattr(pio, "get_chrome", lambda *a, **k: fetched.append(1) or setattr(_NeedsChrome, "has_chrome", True))
    return fetched


def test_a_report_fetches_the_browser_a_plotly_figure_needs(no_chrome):
    text = _one_figure_report(_NeedsChrome())
    assert no_chrome == [1]  # fetched once, on the way
    assert "Figure 1. process_map at step 2" in text and "could not be drawn" not in text


def test_a_report_says_why_a_figure_could_not_be_drawn(no_chrome, monkeypatch):
    import plotly.io as pio

    monkeypatch.setattr(pio, "get_chrome", lambda *a, **k: (_ for _ in ()).throw(OSError("no network")))
    text = _one_figure_report(_NeedsChrome())
    assert "could not be drawn as an image" in text and "Chrome" in text and "Reason:" in text


def test_picking_never_downloads_the_browser(no_chrome):
    from provenance_widget.element_snapshot import figure_png

    assert figure_png(_NeedsChrome(), dpi=110, scale=1.5) is None and no_chrome == []


# --- marks on the parts of a Plotly chart -----------------------------------------------------------------------------------------


def _four_kinds():
    """(figure, the pins one annotation each) for the four kinds of part, with made-up data."""
    import plotly.graph_objects as go

    days = ["2016-03-07", "2016-03-08", "2016-03-09"]
    figure = go.Figure(
        [
            go.Bar(name="A_Pending", x=days, y=[412, 5, 7], marker={"color": "#1f77b4"}),
            go.Bar(name="A_Accepted", x=days, y=[3, 9, 1], marker={"color": "#ff7f0e"}),
        ],
        layout={"barmode": "stack", "title": "arrivals"},
    )
    figure.add_trace(
        go.Heatmap(
            z=[[1, 2], [3, 4]], x=["Mon", "Tue"], y=["W1", "W2"], xaxis="x2", yaxis="y2", showscale=False,
            customdata=[[["2016-03-07", 412], ["2016-03-08", 5]], [["2016-03-14", 7], ["2016-03-15", 9]]],
        )
    )
    figure.add_trace(
        go.Scattergl(
            x=[1, 2, 3, None, 1, 2, 3], y=[1, 2, 1, None, 5, 4, 5], mode="lines", xaxis="x3", yaxis="y3", showlegend=False,
            customdata=["Application_12"] * 3 + [None] + ["Application_13"] * 3,
        )
    )
    figure.update_layout(
        xaxis={"domain": [0, 0.3]}, xaxis2={"domain": [0.38, 0.62], "anchor": "y2"}, yaxis2={"anchor": "x2"},
        xaxis3={"domain": [0.7, 1], "anchor": "y3"}, yaxis3={"anchor": "x3"},
    )
    pins = [
        ("series", "A_Pending"),
        ("bar", "2016-03-07 (A_Pending) = 412"),
        ("tile", "2016-03-08 = 5"),
        ("line", "Application_13"),
    ]
    return figure, pins


def test_a_pdf_marks_the_pinned_part_of_each_kind_of_chart(tmp_path):
    pytest.importorskip("kaleido")  # the pictures are drawn by kaleido, which needs Chrome
    figure, pins = _four_kinds()
    before = figure.to_json()
    annotations = [
        {"stateId": "s2", "annotation": _annotation(f"a{i}", f"pin {kind}", f"2026-01-01T10:0{i}:00Z",
                                                    artifacts=[{"artifactId": "s2", "artifactName": "chart", "granularity": kind, "detail": detail}])}
        for i, (kind, detail) in enumerate(pins)
    ]
    rows = collect_rows(TREE, annotations, [], {}, {})
    pdf = build_pdf(rows, lambda row, ref: figure, compress=False)
    text = text_of(pdf)
    assert figure.to_json() == before
    for number in range(1, 5):
        assert f"Figure {number}. chart at step 2" in text
    assert text.count("the pinned element is marked") == 4
    assert "series A_Pending" in text and "bar 2016-03-07 of A_Pending, 412" in text
    assert "day 2016-03-08, 5" in text and "case Application_13" in text
    assert pdf.count(b"/Subtype /Image") >= 4
    (tmp_path / "four.pdf").write_bytes(pdf)


def test_a_part_that_is_not_in_the_figure_falls_back_to_the_whole_chart():
    figure, _ = _four_kinds()
    ref = {"artifactId": "s2", "artifactName": "chart", "granularity": "bar", "detail": "2016-03-07 (A_Pending) = 999"}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    text = text_of(build_pdf(rows, lambda row, ref: figure, compress=False))
    assert "Figure 1. chart at step 2" in text and "the pinned element is marked" not in text


def test_a_webgl_trace_is_drawn_as_a_plain_scatter_and_the_callers_figure_is_left_alone(monkeypatch):
    import plotly.graph_objects as go

    from provenance_widget import element_snapshot

    drawn = []
    monkeypatch.setattr(element_snapshot, "_plotly_png", lambda obj, scale: drawn.append(obj) or b"png")
    figure = go.Figure([go.Scattergl(x=[1, 2], y=[1, 2]), go.Bar(x=[1], y=[1])])
    assert element_snapshot.figure_png(figure) == b"png"
    assert [trace.type for trace in drawn[0].data] == ["scatter", "bar"]
    assert [trace.type for trace in figure.data] == ["scattergl", "bar"]
    plain = go.Figure(go.Bar(x=[1], y=[1]))
    element_snapshot.figure_png(plain)
    assert drawn[1] is plain


def test_a_tall_picture_is_drawn_no_higher_than_a_page_holds():
    from PIL import Image

    from provenance_widget.export_pdf import _MAX_IMAGE_HEIGHT, _image

    buffer = io.BytesIO()
    Image.new("RGB", (1400, 2000), "white").save(buffer, format="PNG")
    flowable = _image(buffer.getvalue(), 480)
    assert flowable.drawHeight <= _MAX_IMAGE_HEIGHT + 0.01
    assert abs(flowable.drawWidth / flowable.drawHeight - 0.7) < 0.01
    buffer = io.BytesIO()
    Image.new("RGB", (1400, 1000), "white").save(buffer, format="PNG")
    assert _image(buffer.getvalue(), 480).drawWidth == pytest.approx(432)  # an ordinary picture is as before


_CELL_TABLE = pd.DataFrame({
    "case": [f"c{i}" for i in range(40)], "a = b": ["x"] * 40, "amount": [i * 1000.5 for i in range(40)],
    **{f"k{i}": [i] * 40 for i in range(12)},
})


@pytest.mark.parametrize("granularity, detail, place", [
    ("cell", "table row 2, column case = c2", (2, 0)),
    ("cell", "table row 33, column amount = 33.016,5", (33, 2)),  # as marimo writes it in Spanish
    ("cell", "table row 3, column a = b = x", (3, 1)),
    ("cell", "table row 2, column case = c17", None),  # the table was shown in another order
    ("cell", "table row 2, column amount = 5.002,5", None),
    ("cell", "table row 40, column case = c2", None),
    ("cell", "table row 2, column nowhere = c2", None),
    ("cell", "row 2, column case = c2", None),  # up to 0.17.0: row 2 of the page shown, whichever that was
    ("column", "k11", (None, 14)),
    ("column", "nowhere", None),
    ("dataset", "case", None),
])
def test_a_pinned_cell_or_column_is_found_only_when_it_is_certain(granularity, detail, place):
    from provenance_widget.export_pdf import pinned_in_table

    assert pinned_in_table(_CELL_TABLE, granularity, detail) == place
    assert pinned_in_table("not a table", granularity, detail) is None


@pytest.mark.parametrize("value, shown, same", [
    (True, "true", True), (True, "false", False), (False, "", False),
    (float("nan"), "", True), (float("nan"), "NaN", True), (None, "x", False), (pd.NaT, "0", False),
    (100, "1", False), (100, "100", True), (-5, "5", False), (-5, "-5", True), (-5, "\u22125", True), (0.5, "5", False), (0.5, "0,5", True),
    (20000, "20.000", True), (20000, "20,000", True), (20000, "20", False), (1234999, "1235", False), (1234.5678, "1.234,57", True),
    (2.5, "3", False), ("33016.5", "33,016.5", True), ("c1", "1", False), ("", "0", False),
    (pd.Timestamp("2016-01-01 10:51:15.304", tz="UTC"), "2016-01-01 10:51:15", True), (pd.Timestamp("2016-01-01"), "2016-01-01", True),
    (pd.Timestamp("2016-01-01 10:51"), "2016-01-01", False), (pd.Timestamp("2016-01-01"), "", False),
    ("0012", "12", False), (date(2020, 1, 2), "2020-01-02", True), (date(2020, 1, 2), "2020-01-03", False),
    (pd.Timedelta(days=31, hours=2), "31 days 02:00:00", True), (pd.Timedelta(days=31), "31", False),
])
def test_a_pinned_value_is_recognised_as_the_table_shows_it(value, shown, same):
    from provenance_widget.export_pdf import _same_text

    assert _same_text(value, shown) is same


def test_a_table_stored_in_part_keeps_its_types_and_tells_its_whole_size():
    stored = _CELL_TABLE.head(20).copy()
    stored.attrs.update(pw_total_rows=1234, pw_total_columns=15)
    ref = {"artifactId": "s2", "artifactName": "case_log", "granularity": "dataset", "detail": None}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    text = text_of(build_pdf(rows, lambda row, ref: stored, compress=False))
    assert "of 1,234 rows" in text and "float64" in text


def _pinned_report(granularity, detail):
    from provenance_widget.element_snapshot import table_snapshot

    ref = {"artifactId": "s2", "artifactName": "case_log", "granularity": granularity, "detail": detail, "snapshot": table_snapshot(_CELL_TABLE)}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    return text_of(build_pdf(rows, lambda row, ref: _CELL_TABLE, compress=False))


def test_the_report_draws_the_rows_and_columns_that_hold_the_pinned_cell():
    near = _pinned_report("cell", "table row 2, column case = c2")
    assert "first 10 of 40 rows" in near and "the pinned cell is marked" in near
    far = _pinned_report("cell", "table row 33, column k11 = 11")  # beyond the 20 rows and 12 columns of the snapshot
    assert "rows 29 to 38 of 40" in far and "c33" in far and "k11" in far and "the pinned cell is marked" in far
    column = _pinned_report("column", "k11")
    assert "k11" in column and "the pinned column is marked" in column
    assert "is marked" not in _pinned_report("cell", "table row 2, column case = c17")


def test_a_chart_recorded_as_its_picture_is_drawn_as_a_figure():
    """After the notebook is opened again an annotation has no snapshot: the picture the step stored is all there is."""
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    buffer = io.BytesIO()
    plt.figure().savefig(buffer, format="png")
    ref = {"artifactId": "s2", "artifactName": "Bar chart", "granularity": "chart_selection", "detail": None}
    rows = collect_rows(TREE, [{"stateId": "s2", "annotation": _annotation("a", "x", "2026-01-01T10:00:00Z", artifacts=[ref])}], [], {}, {})
    text = text_of(build_pdf(rows, lambda row, ref: buffer.getvalue(), compress=False))
    assert "Figure 1." in text and "PNG" not in text


def test_notes_of_an_ai_agent_are_left_out_of_the_report():
    ai_note = {**_annotation("ai-1", "agent remark", "2026-01-01T10:00:00Z"), "author": {"display_name": "claude", "agent_type": "ai"}}
    human_note = {**_annotation("h-1", "my remark", "2026-01-01T11:00:00Z"), "author": {"display_name": "A", "agent_type": "human"}}
    tree = {"nodes": {"s1": _node("s1", None, "load", annotations=[ai_note, human_note])}}

    rows = collect_rows(tree, [{"stateId": "s1", "annotation": {**ai_note, "annotationId": "ai-2"}}], [], {}, {})

    assert [r.annotation["annotationId"] for r in rows] == ["h-1"]
    text = text_of(build_pdf(rows, None, compress=False))
    assert "my remark" in text and "agent remark" not in text


def test_a_confirmed_agent_note_is_in_the_report_marked_as_such_and_an_unconfirmed_one_is_not():
    agent = {"display_name": "claude", "agent_type": "ai"}
    suggestion = {**_annotation("ai-1", "unconfirmed remark", "2026-01-01T10:00:00Z"), "author": agent}
    confirmed = {
        **_annotation("ai-2", "confirmed remark", "2026-01-01T11:00:00Z"), "author": agent,
        "confirmed": {"by": "Ana Analyst", "time": "2026-01-01T12:00:00+00:00"},
    }
    human = {**_annotation("h-1", "my remark", "2026-01-01T09:00:00Z"), "author": {"display_name": "Ana Analyst", "agent_type": "human"}}
    tree = {"nodes": {"s1": _node("s1", None, "load", annotations=[suggestion, confirmed, human])}}

    rows = collect_rows(tree, [], [], {}, {})

    assert [r.annotation["annotationId"] for r in rows] == ["h-1", "ai-2"]
    text = text_of(build_pdf(rows, None, compress=False))
    assert "confirmed remark" in text and "unconfirmed remark" not in text
    assert "Agent, confirmed by Ana Analyst" in text


def test_an_edited_suggestion_that_is_confirmed_afterwards_is_in_the_report():
    agent = {"display_name": "claude", "agent_type": "ai"}
    stale_copy = {**_annotation("ai-1", "reworded", "2026-01-01T10:00:00Z"), "author": agent, "confirmed": None, "editedByAnalyst": True}
    fresh = {**stale_copy, "note": "agent text", "confirmed": {"by": "Ana", "time": "2026-01-01T12:00:00+00:00"}}
    tree = {"nodes": {"s1": _node("s1", None, "load", annotations=[fresh])}}
    rows = collect_rows(tree, [], [], {"ai-1": stale_copy}, {})
    assert [r.annotation["annotationId"] for r in rows] == ["ai-1"]
    assert rows[0].annotation["note"] == "reworded" and rows[0].annotation["confirmed"]["by"] == "Ana"
