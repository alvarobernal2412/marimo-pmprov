"""Tests for PmprovAdapter against a real pmprov RuntimeTracker.

pmprov is an optional dependency (see README's "Connecting a real
pmprov-backed history") — CI doesn't install it, so this whole module is
skipped there rather than failing collection.
"""
import pandas as pd
import pytest

pytest.importorskip("tracker", reason="pmprov not installed")

from tracker.storage import DuckDBSQLiteBackend as StorageBackend
from tracker.runtime import RuntimeTracker
import tracker  # noqa: F401 — patches annotate()/tag() onto RuntimeTracker

from provenance_widget.pmprov_adapter import PmprovAdapter, _ReadBlocks


@pytest.fixture
def rt(tmp_path):
    storage = StorageBackend(db_path=tmp_path / "prov.db", artifact_dir=tmp_path / "art")
    return RuntimeTracker(storage=storage, session_id="t", history_name="test")


@pytest.fixture
def event_log():
    return pd.DataFrame({"case:concept:name": ["A1", "A2"], "concept:name": ["Create", "Create"]})


def _settle(rt):
    rt.storage._executor.submit(lambda: None).result()


def test_get_tree_includes_no_annotations_by_default(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)",
                  args=[event_log], kwargs={})
    _settle(rt)

    tree = PmprovAdapter(rt).get_tree()

    assert len(tree.nodes) == 1
    node = next(iter(tree.nodes.values()))
    assert node.annotations == []


def test_get_tree_surfaces_pmprov_annotations_and_tags(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)",
                  args=[event_log], kwargs={})
    _settle(rt)
    state_id = rt._current_state_id

    from models.annotations import AnnotatableType
    rt.annotate([(AnnotatableType.ANALYSIS_STATE, state_id)], "worth revisiting")
    rt.tag(AnnotatableType.ANALYSIS_STATE, state_id, "reviewed")

    node = PmprovAdapter(rt).get_tree().nodes[state_id]

    assert len(node.annotations) == 1
    annotation = node.annotations[0]
    assert annotation.note == "worth revisiting"
    assert annotation.title == "worth revisiting"
    assert [t.name for t in annotation.tags] == ["reviewed"]
    assert annotation.author.agent_id == rt._agent.agent_id
    assert annotation.artifacts[0].artifact_id == state_id


def test_persist_annotation_round_trips_into_pmprov(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)",
                  args=[event_log], kwargs={})
    _settle(rt)
    state_id = rt._current_state_id
    adapter = PmprovAdapter(rt)

    annotation_id = adapter.persist_annotation(
        state_id, {"note": "committed from widget", "tags": [{"name": "outlier"}]}
    )

    assert annotation_id is not None
    node = adapter.get_tree().nodes[state_id]
    assert node.annotations[0].note == "committed from widget"
    assert [t.name for t in node.annotations[0].tags] == ["outlier"]


def test_persist_annotation_returns_none_for_unresolved_target(rt, event_log):
    adapter = PmprovAdapter(rt)
    assert adapter.persist_annotation("composer", {"note": "no target"}) is None
    assert adapter.persist_annotation("python", {"note": "no target"}) is None
    assert adapter.persist_annotation(None, {"note": "no target"}) is None


def test_persist_annotation_returns_none_for_empty_text(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)",
                  args=[event_log], kwargs={})
    _settle(rt)
    adapter = PmprovAdapter(rt)
    assert adapter.persist_annotation(rt._current_state_id, {"note": "", "title": ""}) is None


def _traced_state(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)",
                  args=[event_log], kwargs={})
    _settle(rt)
    return rt._current_state_id


def test_update_annotation_changes_text_and_tags_in_pmprov(rt, event_log):
    state_id = _traced_state(rt, event_log)
    adapter = PmprovAdapter(rt)
    annotation_id = adapter.persist_annotation(
        state_id, {"note": "first", "tags": [{"name": "old"}]}
    )

    adapter.update_annotation(annotation_id, {"note": "second", "tags": [{"name": "new"}]})

    annotation = adapter.get_tree().nodes[state_id].annotations[0]
    assert annotation.note == "second"
    assert [t.name for t in annotation.tags] == ["new"]


def test_remove_annotation_deletes_it_from_pmprov(rt, event_log):
    state_id = _traced_state(rt, event_log)
    adapter = PmprovAdapter(rt)
    annotation_id = adapter.persist_annotation(state_id, {"note": "gone soon"})

    adapter.remove_annotation(annotation_id)

    assert adapter.get_tree().nodes[state_id].annotations == []


needs_bindings = pytest.mark.skipif(
    not hasattr(StorageBackend, "load_state_bindings"), reason="needs pmprov >= 0.8.0 (state bindings)"
)


@needs_bindings
def test_snapshot_gives_each_variable_as_bound_at_that_state(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="add_x", raw_line="with_x = add_x(event_log)",
                  args=[event_log], kwargs={})
    first_state = rt._current_state_id
    rt.trace_step(func=lambda df: df.head(1), func_name="first_row", raw_line="small = first_row(with_x)",
                  args=[event_log.assign(x=1)], kwargs={})
    second_state = rt._current_state_id
    _settle(rt)
    adapter = PmprovAdapter(rt)

    earlier = adapter.snapshot(first_state)
    later = adapter.snapshot(second_state)

    assert set(earlier) == {"with_x"} and len(earlier["with_x"]) == 2
    assert set(later) == {"with_x", "small"}
    assert len(later["with_x"]) == 2 and len(later["small"]) == 1
    assert adapter.snapshot_bindings(second_state) == {"with_x", "small"}


@needs_bindings
def test_snapshot_produced_names_only_what_the_step_rebound(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="add_x", raw_line="with_x = add_x(event_log)",
                  args=[event_log], kwargs={})
    first_state = rt._current_state_id
    rt.trace_step(func=lambda df: df.head(1), func_name="first_row", raw_line="small = first_row(with_x)",
                  args=[event_log.assign(x=1)], kwargs={})
    second_state = rt._current_state_id
    _settle(rt)
    adapter = PmprovAdapter(rt)

    assert adapter.snapshot_produced(first_state, None) == {"with_x"}
    assert adapter.snapshot_produced(second_state, first_state) == {"small"}  # with_x is carried over, not produced again


@needs_bindings
def test_snapshot_loads_only_the_requested_names(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="add_x", raw_line="with_x = add_x(event_log)",
                  args=[event_log], kwargs={})
    _settle(rt)
    adapter = PmprovAdapter(rt)

    assert set(adapter.snapshot(rt._current_state_id, names=["with_x", "nope"])) == {"with_x"}
    assert adapter.snapshot(rt._current_state_id, names=["nope"]) == {}


@needs_bindings
def test_snapshot_of_a_history_recorded_without_bindings_is_still_exact(rt, event_log, monkeypatch):
    """Histories recorded before pmprov 0.8 have no bindings; they replay from each step's own output."""
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="add_x", raw_line="with_x = add_x(event_log)",
                  args=[event_log], kwargs={})
    first_state = rt._current_state_id
    rt.trace_step(func=lambda df: df.head(1), func_name="first_row", raw_line="small = first_row(with_x)",
                  args=[event_log.assign(x=1)], kwargs={})
    second_state = rt._current_state_id
    _settle(rt)
    monkeypatch.setattr(rt.storage, "load_state_bindings", lambda state_id: {})
    adapter = PmprovAdapter(rt)

    assert adapter.snapshot_bindings(first_state) == {"with_x"}
    assert set(adapter.snapshot(second_state)) == {"with_x", "small"}
    assert len(adapter.snapshot(first_state)["with_x"]) == 2
    assert len(adapter.snapshot(second_state, names=["small"])["small"]) == 1


def test_snapshot_works_on_a_pmprov_that_has_neither_bindings_nor_selective_restore(rt, event_log, monkeypatch):
    """Simulates pmprov < 0.8: no load_state_bindings, restore_state() without `names`."""
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="add_x", raw_line="with_x = add_x(event_log)",
                  args=[event_log], kwargs={})
    first_state = rt._current_state_id
    rt.trace_step(func=lambda df: df.head(1), func_name="first_row", raw_line="small = first_row(with_x)",
                  args=[event_log.assign(x=1)], kwargs={})
    second_state = rt._current_state_id
    _settle(rt)
    real_restore = rt.restore_state

    def old_restore(state_id, **kwargs):
        if "names" in kwargs:
            raise TypeError("restore_state() got an unexpected keyword argument 'names'")
        return real_restore(state_id)

    monkeypatch.setattr(rt, "restore_state", old_restore)
    adapter = PmprovAdapter(rt)
    monkeypatch.setattr(adapter, "_bindings", lambda state_id: {})  # no bindings recorded

    assert adapter.snapshot_bindings(second_state) == {"with_x", "small"}
    assert len(adapter.snapshot(first_state)["with_x"]) == 2
    assert len(adapter.snapshot(second_state, names=["small"])["small"]) == 1


def test_readable_params_drops_artifact_refs_and_function_prefix():
    raw = [
        {"param_id": "f:event_log", "value": {"value_type": "artifact_state_ref", "artifact_state_id": "x"}},
        {"param_id": "f:year", "value": {"value_type": "scalar", "value": 2008}},
        {"param_id": "f:activities", "value": {"value_type": "list", "value": ["a", "b"]}},
        {"param_id": "g:plain", "value": 3},
    ]
    assert PmprovAdapter._readable_params(raw) == {"year": 2008, "activities": ["a", "b"], "plain": 3}


def _state_with_two_annotations(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)", args=[event_log], kwargs={})
    _settle(rt)
    state_id = rt._current_state_id
    adapter = PmprovAdapter(rt)
    first = adapter.persist_annotation(state_id, {"note": "first", "tags": [{"name": "shared"}, {"name": "only-first"}]})
    second = adapter.persist_annotation(state_id, {"note": "second", "tags": [{"name": "shared"}]})
    return adapter, state_id, first, second


def test_removing_an_annotation_removes_the_tags_only_it_carried(rt, event_log):
    adapter, state_id, first, _ = _state_with_two_annotations(rt, event_log)

    adapter.remove_annotation(first)

    assert adapter._state_tag_names(state_id) == {"shared"}  # "only-first" went, "shared" is still needed


def test_removing_the_last_annotation_removes_its_tags(rt, event_log):
    adapter, state_id, first, second = _state_with_two_annotations(rt, event_log)

    adapter.remove_annotation(first)
    adapter.remove_annotation(second)

    assert adapter._state_tag_names(state_id) == set()


def test_deleting_an_annotation_from_an_earlier_session_cleans_up_when_it_was_the_last(rt, event_log):
    adapter, state_id, first, second = _state_with_two_annotations(rt, event_log)
    adapter.remove_annotation(second)  # keep one annotation on the state

    restarted = PmprovAdapter(rt)  # a new session: the adapter no longer knows who carried which tag
    restarted.remove_annotation(first)

    assert restarted._state_tag_names(state_id) == set()


def test_deleting_one_of_two_annotations_after_a_restart_keeps_the_tags(rt, event_log):
    adapter, state_id, first, second = _state_with_two_annotations(rt, event_log)

    restarted = PmprovAdapter(rt)
    restarted.remove_annotation(second)

    assert restarted._state_tag_names(state_id) == {"shared", "only-first"}


def test_editing_tags_of_an_annotation_from_an_earlier_session_takes_effect(rt, event_log):
    adapter, state_id, first, second = _state_with_two_annotations(rt, event_log)
    adapter.remove_annotation(first)

    restarted = PmprovAdapter(rt)
    restarted.update_annotation(second, {"note": "second, edited", "tags": [{"name": "renamed"}]})

    assert restarted._state_tag_names(state_id) == {"renamed"}
    assert restarted.get_tree().nodes[state_id].annotations[0].note == "second, edited"


def test_sidebar_note_made_before_the_first_step_ends_up_in_pmprov(rt, event_log):
    """The exploratory tool builds its panel before any step is recorded; a note typed in the sidebar then
    carries the "composer" placeholder and must still be saved once a step exists."""
    from provenance_widget.widget import ProvenancePanel

    adapter = PmprovAdapter(rt)
    panel = ProvenancePanel(source=adapter, auto_refresh=False)
    panel.widget.commits = [{"stateId": "composer", "annotation": {"annotationId": "n1", "note": "typed early"}}]

    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)",
                  args=[event_log], kwargs={})
    _settle(rt)
    panel.refresh()
    panel.wait_for_persistence()

    annotations = adapter.get_tree().nodes[rt._current_state_id].annotations
    assert [a.note for a in annotations] == ["typed early"]


def test_a_state_is_read_from_storage_once_not_on_every_refresh(rt, event_log):
    """Reading every state on every poll kept the notebook's CPU busy once a history grew to hundreds of states."""
    for i in range(3):
        rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)",
                      args=[event_log], kwargs={})
    _settle(rt)
    adapter = PmprovAdapter(rt)
    calls = []
    real = rt.storage.load_state_detail
    rt.storage.load_state_detail = lambda state_id: (calls.append(state_id), real(state_id))[1]

    first = adapter.get_tree()
    reads_after_first = len(calls)
    second = adapter.get_tree()

    assert reads_after_first == len(first.nodes) == 3
    assert len(calls) == reads_after_first  # the second tree came from the cache
    assert list(second.nodes) == list(first.nodes)


def test_a_cached_tree_still_shows_annotations_added_edited_and_removed_later(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)",
                  args=[event_log], kwargs={})
    _settle(rt)
    state_id = rt._current_state_id
    adapter = PmprovAdapter(rt)
    assert adapter.get_tree().nodes[state_id].annotations == []

    annotation_id = adapter.persist_annotation(state_id, {"note": "first"})
    assert [a.note for a in adapter.get_tree().nodes[state_id].annotations] == ["first"]

    adapter.update_annotation(annotation_id, {"note": "second"})
    assert [a.note for a in adapter.get_tree().nodes[state_id].annotations] == ["second"]

    adapter.remove_annotation(annotation_id)
    assert adapter.get_tree().nodes[state_id].annotations == []


PICKED = {
    "artifactId": "ignored-here",
    "artifactName": "map_credit_score_carriers",
    "granularity": "chart_selection",
    "detail": "O_Create Offer",
    "snapshot": {"kind": "text", "text": "not stored"},
}


def test_picked_element_survives_a_reload(rt, event_log, tmp_path):
    state_id = _traced_state(rt, event_log)
    adapter = PmprovAdapter(rt)
    adapter.persist_annotation(state_id, {"note": "about the map", "artifacts": [{**PICKED, "artifactId": state_id}]})

    reopened = PmprovAdapter(rt)  # a new session builds its references from what was stored
    ref = reopened.get_tree().nodes[state_id].annotations[0].artifacts[0]

    assert (ref.artifact_id, ref.artifact_name, ref.granularity, ref.detail) == (
        state_id, "map_credit_score_carriers", "chart_selection", "O_Create Offer",
    )


TABLE_SNAPSHOT = {
    "kind": "table", "columns": ["case", "activity"], "rows": [["c1", "A"]], "total_rows": 1, "total_columns": 2,
}


def test_the_picked_table_is_kept_with_the_note(rt, event_log):
    # two tables built from the same step share its state id; only the snapshot says which of them was picked
    state_id = _traced_state(rt, event_log)
    picked = {**PICKED, "artifactId": state_id, "artifactName": "global_attributes", "snapshot": TABLE_SNAPSHOT}
    PmprovAdapter(rt).persist_annotation(state_id, {"note": "a cell", "artifacts": [picked]})

    reopened = PmprovAdapter(rt)  # a new session
    stored = reopened.get_tree().nodes[state_id].annotations[0].artifacts[0]

    assert stored.snapshot == TABLE_SNAPSHOT


def test_the_report_draws_the_picked_table_after_a_reload(rt, event_log, monkeypatch):
    pytest.importorskip("reportlab")
    from provenance_widget import export_pdf
    from provenance_widget.widget import ProvenancePanel

    state_id = _traced_state(rt, event_log)
    picked = {**PICKED, "artifactId": state_id, "artifactName": "global_attributes", "snapshot": TABLE_SNAPSHOT}
    PmprovAdapter(rt).persist_annotation(state_id, {"note": "a cell", "artifacts": [picked]})

    drawn = []
    real = export_pdf.render_artifact
    monkeypatch.setattr(export_pdf, "render_artifact", lambda value, *rest: (drawn.append(value), real(value, *rest))[1])
    panel = ProvenancePanel(source=PmprovAdapter(rt), mode="analyst")  # a new session: the notes come from storage
    panel.refresh()
    panel.export_pdf()

    assert [list(frame.columns) for frame in drawn] == [TABLE_SNAPSHOT["columns"]]  # not the step's own, bigger table


def test_a_picture_is_not_kept_with_the_note(rt, event_log, tmp_path):
    state_id = _traced_state(rt, event_log)
    picture = {"kind": "image", "png": "A" * 50_000}
    PmprovAdapter(rt).persist_annotation(
        state_id, {"note": "x", "artifacts": [{**PICKED, "artifactId": state_id, "snapshot": picture}]}
    )

    stored = (tmp_path / "picked_elements.json").read_text(encoding="utf-8")

    assert "AAAA" not in stored  # a picture is large, and a recorded figure is drawn from its step


def test_a_note_without_a_picked_element_still_targets_the_whole_step(rt, event_log):
    state_id = _traced_state(rt, event_log)
    PmprovAdapter(rt).persist_annotation(state_id, {"note": "about the step"})

    ref = PmprovAdapter(rt).get_tree().nodes[state_id].annotations[0].artifacts[0]

    assert (ref.artifact_name, ref.granularity) == (state_id, "dataset")


def test_removing_a_note_forgets_its_picked_element(rt, event_log, tmp_path):
    import json

    state_id = _traced_state(rt, event_log)
    adapter = PmprovAdapter(rt)
    annotation_id = adapter.persist_annotation(
        state_id, {"note": "x", "artifacts": [{**PICKED, "artifactId": state_id}]}
    )

    adapter.remove_annotation(annotation_id)

    assert json.loads((tmp_path / "picked_elements.json").read_text(encoding="utf-8")) == {}


@needs_bindings
def test_a_value_whose_file_was_left_out_of_a_zip_reads_as_missing_not_as_a_crash(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="add_x", raw_line="with_x = add_x(event_log)",
                  args=[event_log], kwargs={})
    _settle(rt)
    state_id = rt._current_state_id
    for artifact in rt.storage.artifact_dir.glob("*.parquet"):
        artifact.unlink()

    adapter = PmprovAdapter(rt)

    assert adapter.snapshot(state_id, ["with_x"]).get("with_x") is None


def test_a_notebook_part_run_twice_is_flagged_as_repeated_steps(rt, event_log):
    for _ in range(2):
        for name in ("load", "clean", "enrich", "summarise"):
            rt.trace_step(func=lambda df: df.assign(x=1), func_name=name, raw_line=f"x = {name}(log)",
                          args=[event_log], kwargs={})
    _settle(rt)

    runs = PmprovAdapter(rt).repeated_runs()

    assert [(r.length, r.first, r.repeats) for r in runs] == [(4, 0, [4])]


def test_the_same_step_run_again_later_is_not_flagged(rt, event_log):
    for name in ("load", "clean", "enrich", "summarise", "clean"):
        rt.trace_step(func=lambda df: df.assign(x=1), func_name=name, raw_line=f"x = {name}(log)",
                      args=[event_log], kwargs={})
    _settle(rt)

    assert PmprovAdapter(rt).repeated_runs() == []


# --- tags belong to a note, not to the step ---------------------------------------------------------------------------------------


def _tags_by_note(adapter, state_id):
    return {a.note: sorted(t.name for t in a.tags) for a in adapter.get_tree().nodes[state_id].annotations}


def test_each_note_on_a_step_shows_only_its_own_tags(rt, event_log):
    adapter, state_id, _, _ = _state_with_two_annotations(rt, event_log)

    assert _tags_by_note(adapter, state_id) == {"first": ["only-first", "shared"], "second": ["shared"]}


def test_a_note_without_tags_shows_none_even_when_another_note_on_the_step_has_some(rt, event_log):
    state_id = _traced_state(rt, event_log)
    adapter = PmprovAdapter(rt)
    adapter.persist_annotation(state_id, {"note": "tagged", "tags": [{"name": "finding"}]})
    adapter.persist_annotation(state_id, {"note": "plain"})

    assert _tags_by_note(adapter, state_id) == {"tagged": ["finding"], "plain": []}


def test_a_note_keeps_its_own_tags_after_a_restart(rt, event_log):
    adapter, state_id, _, _ = _state_with_two_annotations(rt, event_log)

    assert _tags_by_note(PmprovAdapter(rt), state_id) == {"first": ["only-first", "shared"], "second": ["shared"]}


def test_editing_the_tags_of_one_note_leaves_the_other_alone(rt, event_log):
    adapter, state_id, first, _ = _state_with_two_annotations(rt, event_log)

    adapter.update_annotation(first, {"note": "first", "tags": [{"name": "intent"}]})

    assert _tags_by_note(adapter, state_id) == {"first": ["intent"], "second": ["shared"]}
    assert adapter._state_tag_names(state_id) == {"intent", "shared"}  # pmprov's own tags stay the union


def test_removing_a_note_forgets_its_tags(rt, event_log, tmp_path):
    import json

    adapter, state_id, first, second = _state_with_two_annotations(rt, event_log)

    adapter.remove_annotation(first)

    assert list(json.loads((tmp_path / "note_tags.json").read_text(encoding="utf-8"))) == [second]


def test_a_note_saved_before_tags_belonged_to_notes_still_shows_the_tags_of_its_step(rt, event_log, tmp_path):
    state_id = _traced_state(rt, event_log)
    adapter = PmprovAdapter(rt)
    annotation_id = adapter.persist_annotation(state_id, {"note": "old", "tags": [{"name": "legacy"}]})
    (tmp_path / "note_tags.json").unlink()  # how a history made by an earlier version looks

    assert _tags_by_note(PmprovAdapter(rt), state_id) == {"old": ["legacy"]}


@needs_bindings
def test_a_step_that_returns_a_tuple_names_every_variable_it_bound(rt, event_log):
    rt.trace_step(func=lambda df: (df.head(1), {"rows": len(df)}), func_name="split", raw_line="frame, info = split(event_log)",
                  args=[event_log], kwargs={})
    state = rt._current_state_id
    _settle(rt)
    adapter = PmprovAdapter(rt)

    assert adapter.variable_for_artifact(state, state) is None  # two variables: which one is meant is not known
    assert sorted(adapter.variables_for_artifact(state, state)) == ["frame", "info"]
    assert adapter.variables_for_artifact(state, "no-such-state") == []


def _labelled_step(rt, raw_line, targets, func_name="component", n=1):
    rt.trace_step(func=lambda: pd.DataFrame({"v": list(range(n))}), func_name=func_name, raw_line=raw_line,
                  args=[], kwargs={}, targets=targets)
    return rt._current_state_id


@needs_bindings
def test_an_annotation_on_a_several_target_step_gives_its_output(rt):
    state = _labelled_step(rt, "m.result, m.variants = component()", ["m.result", "m.variants"], n=3)
    _settle(rt)
    adapter = PmprovAdapter(rt)

    assert adapter.variable_for_artifact(state, state) == "m.result, m.variants"
    assert adapter.variables_for_artifact(state, state) == ["m.result, m.variants"]
    assert len(adapter.snapshot(state, ["m.result, m.variants"])["m.result, m.variants"]) == 3


@needs_bindings
def test_an_annotation_on_a_no_target_step_gives_its_output_at_that_state(rt):
    state = _labelled_step(rt, "agent.run()", [], func_name="agent_step", n=2)
    _settle(rt)
    adapter = PmprovAdapter(rt)

    label = adapter.variable_for_artifact(state, state)
    assert label is not None and label.startswith("dataframe_")
    assert adapter.snapshot_bindings(state) == {label}
    assert len(adapter.snapshot(state)[label]) == 2


@needs_bindings
def test_a_later_state_does_not_list_a_no_target_output(rt):
    first = _labelled_step(rt, "agent.run()", [], func_name="agent_step")
    later = _labelled_step(rt, "a = make()", ["a"], func_name="make", n=4)
    _settle(rt)
    adapter = PmprovAdapter(rt)

    assert len(adapter.snapshot_bindings(first)) == 1
    assert adapter.snapshot_bindings(later) == {"a"}
    assert set(adapter.snapshot(later)) == {"a"}


@needs_bindings
def test_snapshot_produced_names_only_what_the_step_bound(rt):
    first = _labelled_step(rt, "agent.run()", [], func_name="agent_step")
    later = _labelled_step(rt, "a = make()", ["a"], func_name="make", n=4)
    _settle(rt)
    adapter = PmprovAdapter(rt)

    assert len(adapter.snapshot_produced(first, None)) == 1
    assert adapter.snapshot_produced(later, first) == {"a"}  # the earlier label is dropped, not reported



# --- charts built in marimo's Visualize tab -------------------------------------------------------------------------------------


CHART = {"chart_type": "Bar", "x": "case_LoanGoal", "y": "Count of records", "x_type": "Categorical", "sort": "Ascending"}


def _png(width=40, height=20, color=(200, 30, 30)) -> bytes:
    import io

    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, format="PNG")
    return buffer.getvalue()


def _chart_nodes(adapter):
    return [n for n in adapter.get_tree().nodes.values() if n.operation.name == "visualize_chart"]


def test_record_chart_adds_a_step_with_the_settings_as_readable_params(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)", args=[event_log], kwargs={}, targets=["df"])
    adapter = PmprovAdapter(rt)

    recorded = adapter.record_chart("state-of-the-table", "case_log", CHART)

    nodes = _chart_nodes(adapter)
    assert len(nodes) == 1 and nodes[0].state_id == recorded["stateId"]
    shown = str(nodes[0].params)
    for expected in ("case_log", "case_LoanGoal", "Count of records", "Bar"):
        assert expected in shown
    assert recorded["artifactId"] is None  # no picture was given, so there is nothing to anchor to


def test_record_chart_with_a_picture_makes_it_an_artifact_that_can_be_anchored_and_restored(rt):
    adapter = PmprovAdapter(rt)

    sent = _png(60, 30)
    recorded = adapter.record_chart("a", "case_log", CHART, png=sent)

    assert recorded["artifactName"].startswith("Bar chart of case_log")
    artifact = recorded["artifactId"]
    assert artifact == recorded["stateId"] and adapter.state_for_artifact(artifact) == recorded["stateId"]
    assert adapter.variable_for_artifact(recorded["stateId"], artifact) == "chart_image"
    picture = adapter.snapshot(recorded["stateId"], ["chart_image"])["chart_image"]
    assert picture == sent  # the PNG itself, which the PDF export draws as it is


def test_record_chart_twice_with_the_same_settings_records_once(rt):
    adapter = PmprovAdapter(rt)
    first = adapter.record_chart("a", "case_log", CHART)
    again = adapter.record_chart("a", "case_log", dict(CHART))
    assert again is None and first is not None
    assert len(_chart_nodes(adapter)) == 1


def test_record_chart_with_changed_settings_or_another_table_records_again(rt):
    adapter = PmprovAdapter(rt)
    adapter.record_chart("a", "case_log", CHART)
    adapter.record_chart("a", "case_log", {**CHART, "chart_type": "Line"})
    adapter.record_chart("b", "raw_events", CHART)
    assert len(_chart_nodes(adapter)) == 3


def test_record_chart_ignores_a_picture_that_is_not_a_png(rt):
    adapter = PmprovAdapter(rt)
    recorded = adapter.record_chart("a", "case_log", CHART, png=b"not an image")
    assert recorded["stateId"] and recorded["artifactId"] is None


def test_a_chart_sized_picture_stays_small_enough_to_travel_in_the_sync_zip(rt, tmp_path):
    import io

    from PIL import Image, ImageDraw

    from provenance_widget.portable import DEFAULT_MAX_ARTIFACT_BYTES

    drawing = Image.new("RGB", (900, 620), "white")
    ImageDraw.Draw(drawing).rectangle([60, 80, 260, 580], fill=(76, 120, 168))
    buffer = io.BytesIO()
    drawing.save(buffer, format="PNG")
    adapter = PmprovAdapter(rt)

    adapter.record_chart("a", "case_log", CHART, png=buffer.getvalue())
    adapter.settle()

    sizes = [p.stat().st_size for p in (rt.storage.artifact_dir).glob("*")] if hasattr(rt.storage, "artifact_dir") else []
    assert sizes and max(sizes) < DEFAULT_MAX_ARTIFACT_BYTES  # a decoded image here was 1.6 MB and was left out of the zip


def test_a_chart_already_in_the_history_is_not_recorded_again_after_a_restart(rt):
    first_session = PmprovAdapter(rt)
    first_session.record_chart("a", "case_log", CHART, png=_png())

    resumed = PmprovAdapter(rt)  # a new process over the same stored history: it has no memory of its own
    assert resumed.record_chart("a", "case_log", dict(CHART), png=_png()) is None
    assert resumed.record_chart("a", "case_log", {**CHART, "chart_type": "Line"}) is not None
    assert len(_chart_nodes(resumed)) == 2


def test_the_same_chart_on_two_tables_is_two_steps(rt):
    adapter = PmprovAdapter(rt)
    adapter.record_chart("a", "case_log", CHART)
    adapter.record_chart("b", "raw_events", CHART)
    assert len(_chart_nodes(adapter)) == 2


# --- restoring the chart builder after a restart ----------------------------------------------------------------------------------


def _builder(cell, chart_type="bar", x="activity"):
    """What marimo keeps in the browser for one cell: its chart tabs (tab name, chart type, the builder's own config)."""
    tab = {"tabName": f"{chart_type.title()} Chart", "chartType": chart_type, "config": {"general": {"xColumn": {"field": x}}}}
    return {"cellId": cell, "tabs": [tab]}


def test_charts_to_restore_returns_the_latest_builder_state_of_each_cell(rt):
    adapter = PmprovAdapter(rt)
    adapter.record_chart("a", "case_log", CHART, builder=_builder("MJUe"))
    adapter.record_chart("a", "case_log", {**CHART, "chart_type": "Line"}, builder=_builder("MJUe", "line"))
    adapter.record_chart("b", "raw_events", CHART, builder=_builder("Hbol", "bar", "cost"))
    assert adapter.charts_to_restore() == {"MJUe": _builder("MJUe", "line")["tabs"], "Hbol": _builder("Hbol", "bar", "cost")["tabs"]}


def test_charts_to_restore_survives_a_restart(rt):
    PmprovAdapter(rt).record_chart("a", "case_log", CHART, png=_png(), builder=_builder("MJUe"))
    resumed = PmprovAdapter(rt)  # a new process over the same stored history
    assert resumed.charts_to_restore() == {"MJUe": _builder("MJUe")["tabs"]}


def test_a_realistic_sized_builder_state_comes_back_whole(rt):
    # marimo's real config nests several levels and lists tooltip fields: nothing may be flattened or cut on the way through the history
    config = {"general": {"facet": {"row": {"linkYAxis": True, "binned": True, "maxbins": 6}}, "xColumn": {"field": "case_LoanGoal", "type": "string"}},
              "color": {"field": "none", "scheme": "default"}, "tooltips": {"auto": False, "fields": [{"field": f"column_{i}", "type": "string"} for i in range(60)]}}
    builder = {"cellId": "MJUe", "tabs": [{"tabName": "Bar Chart", "chartType": "bar", "config": config}]}
    PmprovAdapter(rt).record_chart("a", "case_log", CHART, builder=builder)
    assert PmprovAdapter(rt).charts_to_restore() == {"MJUe": builder["tabs"]}


def _two_tabs(cell):
    first, second = _builder(cell)["tabs"][0], _builder(cell, "line", "cost")["tabs"][0]
    return first, second


def _record_two_tabs(adapter):
    first, second = _two_tabs("MJUe")
    adapter.record_chart("a", "case_log", CHART, builder={"cellId": "MJUe", "tabs": [first]})
    adapter.record_chart("a", "case_log", {**CHART, "chart_type": "Line"}, builder={"cellId": "MJUe", "tabs": [first, second]})
    return first, second


def test_a_removed_chart_tab_is_no_longer_restored(rt):
    adapter = PmprovAdapter(rt)
    first, second = _record_two_tabs(adapter)
    adapter.forget_chart_tabs([second["tabName"]], tables=["case_log"], cell="MJUe")
    assert adapter.charts_to_restore() == {"MJUe": [first]}
    assert adapter.charts_to_restore({"case_log": "MJUe"}) == {"MJUe": [first]}


def test_a_removed_chart_tab_stays_removed_after_a_restart(rt):
    adapter = PmprovAdapter(rt)
    first, second = _record_two_tabs(adapter)
    adapter.forget_chart_tabs([second["tabName"]], tables=["case_log"], cell="MJUe")
    resumed = PmprovAdapter(rt)  # a new process over the same stored history
    assert resumed.charts_to_restore() == {"MJUe": [first]}
    assert resumed.charts_to_restore({"case_log": "MJUe"}) == {"MJUe": [first]}


def test_removing_the_only_tab_restores_nothing_and_a_chart_recorded_later_can_bring_a_tab_back(rt):
    adapter = PmprovAdapter(rt)
    first, second = _record_two_tabs(adapter)
    adapter.forget_chart_tabs([first["tabName"], second["tabName"]])  # no table or cell known: by name, everywhere
    assert PmprovAdapter(rt).charts_to_restore({"case_log": "MJUe"}) == {}
    adapter.record_chart("a", "case_log", {**CHART, "chart_type": "Area"}, builder={"cellId": "MJUe", "tabs": [second]})
    assert PmprovAdapter(rt).charts_to_restore({"case_log": "MJUe"}) == {"MJUe": [second]}


def test_charts_recorded_without_a_builder_state_restore_nothing(rt):
    # histories made before the builder state was kept, and sources that did not read it
    adapter = PmprovAdapter(rt)
    adapter.record_chart("a", "case_log", CHART)
    assert adapter.charts_to_restore() == {}


def test_a_malformed_builder_state_is_not_stored_but_the_chart_is_still_recorded(rt):
    adapter = PmprovAdapter(rt)
    adapter.record_chart("a", "case_log", CHART, builder={"cellId": 5, "tabs": "no"})
    adapter.record_chart("b", "raw_events", CHART, builder={"cellId": "X", "tabs": [{"tabName": "t"}]})  # a tab without type or config
    assert adapter.charts_to_restore() == {}
    assert len(_chart_nodes(adapter)) == 2


# --- agents on steps and annotations (pmprov 0.11) ---------------------------------------------------

needs_agents = pytest.mark.skipif(
    not hasattr(RuntimeTracker, "register_agent"), reason="pmprov before 0.11 has no agents on steps"
)


def _step(rt, event_log, name="f"):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name=name, raw_line=f"df={name}(df)", args=[event_log], kwargs={})
    _settle(rt)
    return rt._current_state_id


def _annotate(rt, state_id, text):
    from models.annotations import AnnotatableType

    return rt.annotate([(AnnotatableType.ANALYSIS_STATE, state_id)], text)


@needs_agents
def test_a_step_and_a_note_made_by_an_ai_agent_read_back_with_the_agent(rt, event_log):
    from provenance_widget.interfaces import is_agent_note

    ai = rt.register_agent("claude", model="claude-test-1")
    with rt.acting_as(ai):
        ai_state = _step(rt, event_log, "ai_step")
        _annotate(rt, ai_state, "the agent saw this")
    human_state = _step(rt, event_log, "human_step")
    human_note_id = _annotate(rt, human_state, "my own note")

    tree = PmprovAdapter(rt).get_tree()

    ai_node, human_node = tree.nodes[ai_state], tree.nodes[human_state]
    assert (ai_node.agent.agent_type, ai_node.agent.model, ai_node.agent.display_name) == ("ai", "claude-test-1", "claude")
    assert human_node.agent.agent_type == "human" and human_node.agent.model is None
    [ai_note] = ai_node.annotations
    assert (ai_note.author.agent_type, ai_note.author.model, ai_note.author.display_name) == ("ai", "claude-test-1", "claude")
    assert is_agent_note(ai_note)
    [human_note] = human_node.annotations
    assert human_note.annotation_id == human_note_id and not is_agent_note(human_note)
    assert human_note.author.agent_id == rt._agent.agent_id


@needs_agents
def test_the_ai_note_is_left_out_of_the_report_and_the_human_one_is_kept(rt, event_log):
    from provenance_widget.export_pdf import collect_rows
    from provenance_widget.serialize import tree_to_json

    ai = rt.register_agent("claude", model="claude-test-1")
    state_id = _step(rt, event_log)
    with rt.acting_as(ai):
        _annotate(rt, state_id, "agent remark")
    _annotate(rt, state_id, "analyst remark")

    tree = tree_to_json(PmprovAdapter(rt).get_tree())

    assert {a["note"] for a in tree["nodes"][state_id]["annotations"]} == {"agent remark", "analyst remark"}
    assert tree["nodes"][state_id]["agent"]["agent_type"] == "human"
    assert [r.annotation["note"] for r in collect_rows(tree, [], [], {}, {})] == ["analyst remark"]


@needs_agents
def test_an_ai_note_can_be_edited_and_deleted_and_keeps_its_agent(rt, event_log):
    ai = rt.register_agent("claude", model="claude-test-1")
    state_id = _step(rt, event_log)
    with rt.acting_as(ai):
        note_id = _annotate(rt, state_id, "first thought")
    adapter = PmprovAdapter(rt)
    assert adapter.get_tree().nodes[state_id].annotations[0].edited_by_analyst is False

    adapter.update_annotation(note_id, {"note": "corrected", "tags": []})

    [note] = adapter.get_tree().nodes[state_id].annotations
    assert (note.note, note.author.agent_type, note.author.model) == ("corrected", "ai", "claude-test-1")
    assert note.edited_by_analyst is True
    assert PmprovAdapter(rt).get_tree().nodes[state_id].annotations[0].edited_by_analyst is True  # kept for a new session

    adapter.remove_annotation(note_id)
    assert adapter.get_tree().nodes[state_id].annotations == []


def test_a_history_without_agent_names_or_models_reads_as_all_human(rt, event_log, monkeypatch):
    from provenance_widget.interfaces import is_agent_note

    state_id = _step(rt, event_log)
    _annotate(rt, state_id, "plain note")
    storage = rt.storage
    detail = storage.load_state_detail
    monkeypatch.setattr(
        storage, "load_state_detail",
        lambda sid: {k: v for k, v in detail(sid).items() if k != "agent"},  # a pmprov before 0.11
    )
    monkeypatch.setattr(type(storage), "load_agents", None, raising=False)

    node = PmprovAdapter(rt).get_tree().nodes[state_id]

    assert node.agent is None
    assert [is_agent_note(a) for a in node.annotations] == [False]
    assert node.annotations[0].author.agent_id == rt._agent.agent_id


def test_an_agent_row_without_name_or_model_reads_with_the_username():
    from provenance_widget.pmprov_adapter import _agent_of

    agent = _agent_of({"agent_id": "a1", "agent_type": "human", "username": "ana"})

    assert (agent.display_name, agent.model, agent.agent_type) == ("ana", None, "human")
    assert _agent_of(None) is None


def test_invalidate_annotations_shows_a_note_written_straight_through_the_tracker(rt, event_log):
    state_id = _step(rt, event_log)
    adapter = PmprovAdapter(rt)
    assert adapter.get_tree().nodes[state_id].annotations == []

    _annotate(rt, state_id, "written behind the adapter's back")
    assert adapter.get_tree().nodes[state_id].annotations == []  # the node is cached, nothing marked it dirty

    adapter.invalidate_annotations()
    assert [a.note for a in adapter.get_tree().nodes[state_id].annotations] == ["written behind the adapter's back"]


def test_an_edit_without_tags_leaves_the_tags_of_the_note_alone(rt, event_log):
    state_id = _traced_state(rt, event_log)
    adapter = PmprovAdapter(rt)
    annotation_id = adapter.persist_annotation(state_id, {"note": "first", "tags": [{"name": "keep"}]})

    adapter.update_annotation(annotation_id, {"note": "second"})

    annotation = adapter.get_tree().nodes[state_id].annotations[0]
    assert annotation.note == "second" and [t.name for t in annotation.tags] == ["keep"]


@needs_agents
def test_only_a_real_change_to_an_ai_note_is_remembered_as_edited(rt, event_log):
    ai = rt.register_agent("claude", model="claude-test-1")
    state_id = _step(rt, event_log)
    with rt.acting_as(ai):
        ai_note = _annotate(rt, state_id, "agent thought")
    human_note = _annotate(rt, state_id, "my thought")
    adapter = PmprovAdapter(rt)

    adapter.update_annotation(ai_note, {"note": "agent thought", "tags": []})  # saved unchanged
    adapter.update_annotation(human_note, {"note": "my thought, revised", "tags": []})  # the analyst's own note
    assert adapter._read_edited() == set()

    adapter.update_annotation(ai_note, {"note": "agent thought, corrected", "tags": []})
    assert adapter._read_edited() == {ai_note}


@needs_agents
def test_an_agent_note_is_a_suggestion_until_the_analyst_confirms_it(rt, event_log):
    ai = rt.register_agent("claude", model="claude-test-1")
    state_id = _step(rt, event_log)
    with rt.acting_as(ai):
        ai_note = _annotate(rt, state_id, "agent thought")
    human_note = _annotate(rt, state_id, "my thought")
    adapter = PmprovAdapter(rt)
    assert [a.confirmed for a in adapter.get_tree().nodes[state_id].annotations] == [None, None]

    assert adapter.confirm_annotation(ai_note) is True
    notes = {a.annotation_id: a for a in adapter.get_tree().nodes[state_id].annotations}
    assert notes[ai_note].confirmed["by"] == adapter._author.display_name and notes[ai_note].confirmed["time"]
    assert notes[human_note].confirmed is None
    again = {a.annotation_id: a for a in PmprovAdapter(rt).get_tree().nodes[state_id].annotations}
    assert again[ai_note].confirmed is not None and again[human_note].confirmed is None  # kept for a new session
    assert adapter._confirmed_path().name == "note_confirmed.json" and adapter._confirmed_path().exists()


@needs_agents
def test_only_an_ai_note_that_exists_can_be_confirmed_and_the_first_confirmation_stays(rt, event_log):
    ai = rt.register_agent("claude", model="claude-test-1")
    state_id = _step(rt, event_log)
    with rt.acting_as(ai):
        ai_note = _annotate(rt, state_id, "agent thought")
    human_note = _annotate(rt, state_id, "my thought")
    adapter = PmprovAdapter(rt)

    assert adapter.confirm_annotation(human_note) is False
    assert adapter.confirm_annotation("nope") is False
    assert adapter._read_confirmed() == {}
    adapter.confirm_annotation(ai_note)
    first = adapter._read_confirmed()[ai_note]
    adapter.confirm_annotation(ai_note)
    assert adapter._read_confirmed()[ai_note] == first


@needs_agents
def test_deleting_a_confirmed_note_forgets_its_confirmation_and_an_edit_keeps_it(rt, event_log):
    ai = rt.register_agent("claude", model="claude-test-1")
    state_id = _step(rt, event_log)
    with rt.acting_as(ai):
        ai_note = _annotate(rt, state_id, "agent thought")
    adapter = PmprovAdapter(rt)
    adapter.confirm_annotation(ai_note)
    adapter.update_annotation(ai_note, {"note": "agent thought, corrected", "tags": []})
    [note] = adapter.get_tree().nodes[state_id].annotations
    assert note.confirmed is not None and note.edited_by_analyst is True

    adapter.remove_annotation(ai_note)
    assert adapter._read_confirmed() == {}



@needs_agents
def test_record_chart_as_an_agent_is_that_agents_step_and_the_default_is_the_analysts(rt, event_log):
    rt.trace_step(func=lambda df: df.assign(x=1), func_name="f", raw_line="df=f(df)", args=[event_log], kwargs={}, targets=["df"])
    adapter = PmprovAdapter(rt)
    ai = rt.register_agent("claude", model="claude-test-1")

    by_agent = adapter.record_chart("a", "case_log", CHART, agent=ai)
    by_id = adapter.record_chart("b", "case_log", {**CHART, "x": "other"}, agent=ai.agent_id)
    by_analyst = adapter.record_chart("c", "case_log", {**CHART, "x": "third"})
    by_unknown = adapter.record_chart("d", "case_log", {**CHART, "x": "fourth"}, agent="nobody")

    tree = adapter.get_tree()
    kinds = {sid: tree.nodes[sid].agent.agent_type for sid in (by_agent["stateId"], by_id["stateId"], by_analyst["stateId"], by_unknown["stateId"])}
    assert list(kinds.values()) == ["ai", "ai", "human", "human"]
    assert tree.nodes[by_agent["stateId"]].agent.model == "claude-test-1"



def test_the_tree_of_a_long_history_is_read_on_a_few_connections(tmp_path, monkeypatch):
    """One read per step used to open one connection each (about 0.1 s on DuckDB): the reads now share connections, in runs
    short enough that the store is never held for long."""
    import tracker.storage as storage_module

    storage = StorageBackend(db_path=tmp_path / "prov.db", artifact_dir=tmp_path / "art")
    if not callable(getattr(storage, "reading", None)):
        pytest.skip("needs pmprov 0.12 (storage.reading)")
    rt = RuntimeTracker(storage=storage, session_id="t", history_name="long")
    for i in range(60):
        rt.trace_step(func=lambda n: None, func_name="note", raw_line=f"note({i})", args=[i], kwargs={}, targets=[])
    _annotate(rt, rt._current_state_id, "the last one")
    plain = PmprovAdapter(rt)
    monkeypatch.setattr(plain, "_read_blocks", lambda: _ReadBlocks(None))
    expected = plain.get_tree()

    module = storage_module._duckdb if storage_module._BACKEND == "duckdb" else storage_module._sqlite3
    opened, connect = [], module.connect
    adapter = PmprovAdapter(rt)
    adapter.settle()
    def counted(*a, **k):  # only this store's connections: another test's backend may still be writing in this process
        if a and str(a[0]) == str(storage.db_path):
            opened.append(1)
        return connect(*a, **k)

    monkeypatch.setattr(module, "connect", counted)
    tree = adapter.get_tree()

    assert tree == expected and len(tree.nodes) == 60
    assert tree.nodes[rt._current_state_id].annotations[0].note == "the last one"
    assert len(opened) <= 8, f"{len(opened)} connections for 60 steps"


def test_a_refresh_after_a_few_new_steps_opens_one_connection(tmp_path, monkeypatch):
    """The sidebar reads its tree after every action: the graph and the new steps' details come on one connection."""
    import tracker.storage as storage_module

    storage = StorageBackend(db_path=tmp_path / "prov.db", artifact_dir=tmp_path / "art")
    if not callable(getattr(storage, "settle", None)):
        pytest.skip("needs pmprov 0.12.1 (storage.settle)")
    rt = RuntimeTracker(storage=storage, session_id="t", history_name="short")
    adapter = PmprovAdapter(rt)
    for i in range(5):
        rt.trace_step(func=lambda n: None, func_name="note", raw_line=f"note({i})", args=[i], kwargs={}, targets=[])
    adapter.get_tree()
    for i in range(5, 9):
        rt.trace_step(func=lambda n: None, func_name="note", raw_line=f"note({i})", args=[i], kwargs={}, targets=[])
    adapter.settle()

    module = storage_module._duckdb if storage_module._BACKEND == "duckdb" else storage_module._sqlite3
    opened, connect = [], module.connect
    def counted(*a, **k):  # only this store's connections: another test's backend may still be writing in this process
        if a and str(a[0]) == str(storage.db_path):
            opened.append(1)
        return connect(*a, **k)

    monkeypatch.setattr(module, "connect", counted)
    tree = adapter.get_tree()

    assert len(tree.nodes) == 9
    assert len(opened) == 1, f"{len(opened)} connections for a refresh with 4 new steps"
