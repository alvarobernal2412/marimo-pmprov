import pytest

from provenance_widget.interfaces import EmptyProvenanceSource
from provenance_widget.mock_source import MockProvenanceSource
from provenance_widget.widget import ProvenancePanel


class _RecordingSource(EmptyProvenanceSource):
    """A ProvenanceSource that implements persist_annotation(), to see that the guide mode never calls it."""

    def __init__(self):
        self.persisted: list[tuple[str, dict]] = []

    def persist_annotation(self, state_id, annotation_dict):
        self.persisted.append((state_id, annotation_dict))
        return "ann-1"


def test_guide_mode_is_accepted():
    panel = ProvenancePanel(source=MockProvenanceSource(), mode="guide")
    assert panel.widget.mode == "guide"


def test_guide_calls_set_the_trait():
    panel = ProvenancePanel(source=MockProvenanceSource(), mode="guide")
    stops = [{"id": "s1", "title": "A", "goal": "g", "annotations": ["n1"]}]
    nxt = {"label": "Press Refresh visualization.", "targets": [{"control": "refresh"}]}

    panel.guide_stops("T", stops)
    panel.guide_at(1, nxt, "m")
    panel.guide_counts(3, 1)

    assert panel.widget.guide == {
        "title": "T",
        "stops": stops,
        "current": 1,
        "next": nxt,
        "message": "m",
        "reached": {},
        "counts": {"steps": 3, "detours": 1},
    }


def test_each_reach_is_seen():
    panel = ProvenancePanel(source=MockProvenanceSource(), mode="guide")
    panel.guide_reached(0)
    first = panel.widget.guide["reached"]["token"]
    panel.guide_reached(0)
    assert panel.widget.guide["reached"]["token"] != first
    assert panel.widget.guide["reached"]["stop"] == 0
    # a new tutorial clears `reached`, but a token is still never repeated
    second = panel.widget.guide["reached"]["token"]
    panel.guide_stops("T", [])
    panel.guide_reached(0)
    assert panel.widget.guide["reached"]["token"] > second


def test_guide_calls_need_guide_mode():
    panel = ProvenancePanel(source=MockProvenanceSource(), mode="analyst")
    with pytest.raises(RuntimeError, match="needs mode='guide'"):
        panel.guide_at(0, None)


def test_guide_mode_persists_no_annotation():
    source = _RecordingSource()
    panel = ProvenancePanel(source=source, mode="guide")

    panel.widget.commits = [{"stateId": "s1", "annotation": {"note": "x"}}]
    panel.widget.export_request = {"requestId": "r1"}
    panel.wait_for_persistence()

    assert source.persisted == []
    assert panel.widget.export_result == {}


def test_guide_mode_has_no_replay_cursor():
    panel = ProvenancePanel(source=MockProvenanceSource(), mode="guide")
    assert panel.cursor_state_id is None
    seen = []
    panel.on_replay(seen.append)
    panel.widget.replay = {"stateId": "s1", "params": {}, "isLatest": False}
    assert seen == [None]
