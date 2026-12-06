"""The chat drawer's kernel side: a provider plugged into ProvenancePanel(chat=...)."""

import threading
import time

from provenance_widget.interfaces import EmptyProvenanceSource
from provenance_widget.mock_source import MockProvenanceSource
from provenance_widget.widget import ProvenancePanel

CHAT_TRAITS = ("chat_items", "chat_live", "chat_status", "chat_config", "chat_request", "unlocked_cells", "cell_edits")


class FakeProvider:
    def __init__(self):
        self.calls: list[tuple] = []
        self.panel = None

    def attach(self, panel):
        self.panel = panel
        self.calls.append(("attach",))

    def send(self, text):
        self.calls.append(("send", text))

    def stop(self):
        self.calls.append(("stop",))

    def set_model(self, name):
        self.calls.append(("set_model", name))

    def set_unlocked(self, cell_ids):
        self.calls.append(("set_unlocked", list(cell_ids)))

    def note_changed(self, annotation_id, text):
        self.calls.append(("note_changed", annotation_id, text))

    def of(self, name):
        return [c for c in self.calls if c[0] == name]


class RecordingSource(EmptyProvenanceSource):
    def __init__(self):
        self.updated: list[tuple[str, dict]] = []
        self.removed: list[str] = []

    def update_annotation(self, annotation_id, annotation_dict):
        self.updated.append((annotation_id, annotation_dict))

    def remove_annotation(self, annotation_id):
        self.removed.append(annotation_id)


def item(item_id, text="hello", role="agent", **extra):
    return {"id": item_id, "role": role, "text": text, "time": "10:00", **extra}


def test_without_a_provider_the_chat_is_off_and_no_chat_trait_moves():
    panel = ProvenancePanel(source=MockProvenanceSource())
    widget = panel.widget
    assert widget.chat_enabled is False
    changed: list[str] = []
    widget.observe(lambda change: changed.append(change["name"]), names=list(CHAT_TRAITS) + ["chat_enabled"])
    panel.refresh()
    panel.commit_annotation({"title": "t", "note": "n", "tags": [], "artifacts": []})
    assert changed == []
    assert widget.chat_items == [] and widget.chat_live == {} and widget.unlocked_cells == []


def test_a_provider_is_attached_and_enables_the_chat():
    provider = FakeProvider()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    assert panel.widget.chat_enabled is True
    assert provider.of("attach") == [("attach",)]
    assert provider.panel is panel
    assert panel.widget.chat_status == {"status": "idle", "note": ""}


def test_each_kind_of_request_calls_the_provider_once_even_when_delivered_twice():
    provider = FakeProvider()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    requests = [
        {"id": "r1", "kind": "send", "text": "look at the loans"},
        {"id": "r2", "kind": "stop"},
        {"id": "r3", "kind": "model", "name": "opus"},
        {"id": "r4", "kind": "locks", "cell_ids": ["a", "b"]},
    ]
    for request in requests:
        panel.widget.chat_request = request
        panel.widget.chat_request = {"id": "other", "kind": "bogus"}  # in between, then the same one again
        panel.widget.chat_request = request
    assert provider.of("send") == [("send", "look at the loans")]
    assert provider.of("stop") == [("stop",)]
    assert provider.of("set_model") == [("set_model", "opus")]
    assert provider.of("set_unlocked") == [("set_unlocked", ["a", "b"])]


def test_malformed_requests_are_ignored():
    provider = FakeProvider()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    for request in [
        {}, {"id": "x"}, {"id": "y", "kind": "send"}, {"id": "z", "kind": "send", "text": "  "},
        {"id": "m", "kind": "model", "name": 3}, {"id": "l", "kind": "locks", "cell_ids": "a"},
        {"id": "n", "kind": "note_edit", "annotation_id": 1, "text": "t"},
    ]:
        panel.widget.chat_request = request
    assert provider.calls == [("attach",)]


def test_a_provider_that_fails_does_not_break_the_panel():
    class Broken(FakeProvider):
        def send(self, text):
            raise RuntimeError("secret detail")

    panel = ProvenancePanel(source=MockProvenanceSource(), chat=Broken())
    panel.widget.chat_request = {"id": "r1", "kind": "send", "text": "hi"}
    assert panel.widget.chat_status["status"] == "error"
    assert "secret detail" not in panel.widget.chat_status["note"]


def test_chat_add_from_another_thread_lands_in_the_items():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    thread = threading.Thread(target=lambda: panel.chat_add(item("a", "from a thread")))
    thread.start()
    thread.join()
    assert [i["id"] for i in panel.widget.chat_items] == ["a"]


def test_chat_add_with_a_known_id_replaces_in_place():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    panel.chat_set_items([item("a", "1"), item("b", "2")])
    panel.chat_add(item("a", "one"))
    assert [i["text"] for i in panel.widget.chat_items] == ["one", "2"]


def test_chat_live_then_the_finished_item_clears_the_live_text():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    panel.chat_live("m1", "par")
    assert panel.widget.chat_live == {"id": "m1", "text": "par"}
    panel.chat_add(item("m1", "partial done"))
    assert panel.widget.chat_live == {}
    assert panel.widget.chat_items[-1]["text"] == "partial done"


def test_a_late_live_flush_does_not_bring_back_a_finished_message():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    panel.chat_live("m1", "a")
    panel.chat_live("m1", "ab")  # held back: sent less than 0.2 s after the first
    panel.chat_add(item("m1", "abc"))
    time.sleep(0.4)
    assert panel.widget.chat_live == {}


def test_chat_live_is_sent_at_most_five_times_a_second_and_ends_with_the_last_text():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    seen: list[str] = []
    panel.widget.observe(lambda change: seen.append(change["new"].get("text")), names="chat_live")
    start = time.monotonic()
    n = 0
    while time.monotonic() - start < 0.5:
        n += 1
        panel.chat_live("m1", "x" * n)
        time.sleep(0.01)
    time.sleep(0.4)
    assert panel.widget.chat_live["text"] == "x" * n
    assert len(seen) <= 5 + 1  # ~0.9 s of pushes at 5/s


def test_status_config_and_unlocked_cells():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    panel.chat_status("working")
    assert panel.widget.chat_status == {"status": "working", "note": ""}
    panel.chat_status("error", "no login")
    assert panel.widget.chat_status == {"status": "error", "note": "no login"}
    panel.chat_config(["m1", "m2"], "m1", "cells", [{"id": "a", "label": "load"}], "Ask me")
    assert panel.widget.chat_config == {
        "models": ["m1", "m2"], "model": "m1", "lock_ui": "cells", "cells": [{"id": "a", "label": "load"}], "notice": "Ask me",
    }
    panel.chat_set_unlocked(["a"])
    assert panel.widget.unlocked_cells == ["a"]


def test_an_unknown_status_is_refused():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    try:
        panel.chat_status("sleeping")
    except ValueError:
        pass
    else:
        raise AssertionError("expected ValueError")


def _panel_with_a_note(source=None):
    source = source or RecordingSource()
    provider = FakeProvider()
    panel = ProvenancePanel(source=source, chat=provider)
    panel.widget.tree = {
        "rootId": "s1",
        "nodes": {"s1": {"stateId": "s1", "annotations": [
            {"annotationId": "n1", "title": "old", "note": "old text", "tags": [{"name": "x"}], "artifacts": []},
        ]}},
    }
    panel.chat_set_items([item("i1", "old text", "note", annotation_id="n1"), item("i2", "tail")])
    return panel, provider, source


def test_note_edit_updates_the_annotation_tells_the_provider_and_patches_the_item():
    panel, provider, source = _panel_with_a_note()
    panel.widget.chat_request = {"id": "e1", "kind": "note_edit", "annotation_id": "n1", "text": "new text"}
    panel.widget.chat_request = {"id": "e1", "kind": "note_edit", "annotation_id": "n1", "text": "new text"}
    panel.wait_for_persistence(5)
    assert len(source.updated) == 1
    annotation_id, annotation = source.updated[0]
    assert annotation_id == "n1"
    assert annotation["note"] == "new text" and annotation["tags"] == [{"name": "x"}]
    assert annotation["editedByAnalyst"] is True
    assert provider.of("note_changed") == [("note_changed", "n1", "new text")]
    patched = panel.widget.chat_items[0]
    assert patched["text"] == "new text" and patched["detail"] == "edited by the analyst"
    assert panel.widget.chat_items[1]["id"] == "i2"


def test_note_delete_removes_the_annotation_tells_the_provider_and_replaces_the_item():
    panel, provider, source = _panel_with_a_note()
    panel.widget.chat_request = {"id": "d1", "kind": "note_delete", "annotation_id": "n1"}
    panel.wait_for_persistence(5)
    assert source.removed == ["n1"]
    assert provider.of("note_changed") == [("note_changed", "n1", None)]
    replaced = panel.widget.chat_items[0]
    assert replaced["id"] == "i1" and replaced["role"] == "notice"
    assert replaced["text"] == "annotation deleted by the analyst"


def test_reviewers_cannot_edit_or_delete_notes_through_the_chat():
    source = RecordingSource()
    provider = FakeProvider()
    panel = ProvenancePanel(source=source, chat=provider, mode="reviewer")
    panel.chat_set_items([item("i1", "t", "note", annotation_id="n1")])
    panel.widget.chat_request = {"id": "e1", "kind": "note_edit", "annotation_id": "n1", "text": "x"}
    panel.widget.chat_request = {"id": "d1", "kind": "note_delete", "annotation_id": "n1"}
    assert source.updated == [] and source.removed == []
    assert provider.of("note_changed") == []
    assert panel.widget.chat_items[0]["role"] == "note"


def test_a_locks_request_reaches_the_provider_and_the_echo_sets_the_trait():
    class Echo(FakeProvider):
        def set_unlocked(self, cell_ids):
            super().set_unlocked(cell_ids)
            self.panel.chat_set_unlocked([c for c in cell_ids if c != "gone"])  # the provider owns the set and answers with what it accepted

    provider = Echo()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.widget.chat_request = {"id": "l1", "kind": "locks", "cell_ids": ["a", "gone", "b"]}
    assert provider.of("set_unlocked") == [("set_unlocked", ["a", "gone", "b"])]
    assert panel.widget.unlocked_cells == ["a", "b"]
    panel.widget.chat_request = {"id": "l2", "kind": "locks", "cell_ids": []}  # lock all
    assert provider.of("set_unlocked")[-1] == ("set_unlocked", [])
    assert panel.widget.unlocked_cells == []


def test_a_note_edited_in_the_inspector_reaches_the_provider_and_the_chat_item():
    panel, provider, source = _panel_with_a_note()
    panel.update_annotation("n1", {"annotationId": "n1", "title": "t", "note": "from the inspector", "tags": []})
    panel.wait_for_persistence(5)
    assert provider.of("note_changed") == [("note_changed", "n1", "from the inspector")]
    patched = panel.widget.chat_items[0]
    assert patched["text"] == "from the inspector" and patched["detail"] == "edited by the analyst"
    assert panel.widget.chat_items[1]["id"] == "i2"


def test_a_note_deleted_in_the_inspector_reaches_the_provider_and_the_chat_item():
    panel, provider, source = _panel_with_a_note()
    panel.remove_annotation("n1")
    panel.wait_for_persistence(5)
    assert source.removed == ["n1"]
    assert provider.of("note_changed") == [("note_changed", "n1", None)]
    replaced = panel.widget.chat_items[0]
    assert replaced["role"] == "notice" and replaced["text"] == "annotation deleted by the analyst"


def test_an_inspector_edit_of_a_note_that_is_not_in_the_chat_does_not_call_the_provider():
    panel, provider, source = _panel_with_a_note()
    panel.update_annotation("other", {"annotationId": "other", "note": "mine", "tags": []})
    panel.remove_annotation("other")
    panel.wait_for_persistence(5)
    assert provider.of("note_changed") == []


def test_a_chat_edit_of_a_note_not_yet_in_the_tree_does_not_wipe_its_tags():
    source = RecordingSource()
    provider = FakeProvider()
    panel = ProvenancePanel(source=source, chat=provider)  # the tree knows nothing of n9 yet
    panel.chat_set_items([item("i9", "old", "note", annotation_id="n9")])
    panel.widget.chat_request = {"id": "e9", "kind": "note_edit", "annotation_id": "n9", "text": "new"}
    panel.wait_for_persistence(5)
    [(annotation_id, annotation)] = source.updated
    assert annotation_id == "n9" and annotation["note"] == "new"
    assert "tags" not in annotation  # absent means unchanged, an empty list would clear them


def test_a_provider_that_fails_to_follow_an_inspector_change_does_not_block_the_source_write():
    class Broken(FakeProvider):
        def note_changed(self, annotation_id, text):
            raise OSError("conversation file is locked")

    source = RecordingSource()
    panel = ProvenancePanel(source=source, chat=Broken())
    panel.widget.tree = {"rootId": "s1", "nodes": {"s1": {"stateId": "s1", "annotations": [
        {"annotationId": "n1", "title": "old", "note": "old text", "tags": [], "artifacts": []},
        {"annotationId": "n2", "title": "two", "note": "two", "tags": [], "artifacts": []},
    ]}}}
    panel.chat_set_items([item("i1", "old text", "note", annotation_id="n1"), item("i2", "two", "note", annotation_id="n2")])
    panel.update_annotation("n1", {"annotationId": "n1", "title": "t", "note": "changed", "tags": []})
    panel.remove_annotation("n2")
    panel.wait_for_persistence(5)
    assert [a for a, _ in source.updated] == ["n1"]
    assert source.removed == ["n2"]


def test_an_inspector_edit_of_the_tags_only_does_not_mark_the_chat_item_edited():
    panel, provider, source = _panel_with_a_note()
    panel.update_annotation("n1", {"annotationId": "n1", "title": "old", "note": "old text", "tags": [{"name": "y"}]})
    panel.wait_for_persistence(5)
    assert provider.of("note_changed") == []
    assert "detail" not in panel.widget.chat_items[0]
    assert len(source.updated) == 1


def test_cell_edits_are_stored_as_a_copy():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    assert panel.widget.cell_edits == []
    edits = [{"cell_id": "c1", "kind": "edited", "before": "a = 1", "after": "a = 2"}]
    panel.chat_set_cell_edits(edits)
    edits[0]["after"] = "changed later"
    assert panel.widget.cell_edits == [{"cell_id": "c1", "kind": "edited", "before": "a = 1", "after": "a = 2"}]
    panel.chat_set_cell_edits([])
    assert panel.widget.cell_edits == []


def test_keep_and_undo_requests_reach_the_provider_once():
    class Editing(FakeProvider):
        def keep_edit(self, cell_id):
            self.calls.append(("keep_edit", cell_id))

        def undo_edit(self, cell_id):
            self.calls.append(("undo_edit", cell_id))

    provider = Editing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    for request in [{"id": "k1", "kind": "edit_keep", "cell_id": "c1"}, {"id": "u1", "kind": "edit_undo", "cell_id": "c2"}]:
        panel.widget.chat_request = request
        panel.widget.chat_request = {"id": "other", "kind": "bogus"}
        panel.widget.chat_request = request
    assert provider.of("keep_edit") == [("keep_edit", "c1")]
    assert provider.of("undo_edit") == [("undo_edit", "c2")]


def test_edit_requests_without_a_cell_or_without_provider_methods_are_harmless():
    editing = FakeProvider()  # has neither keep_edit nor undo_edit
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=editing)
    for request in [
        {"id": "a", "kind": "edit_keep", "cell_id": "c1"}, {"id": "b", "kind": "edit_undo", "cell_id": "c1"},
        {"id": "c", "kind": "edit_keep"}, {"id": "d", "kind": "edit_undo", "cell_id": 3},
    ]:
        panel.widget.chat_request = request
    assert panel.widget.chat_status["status"] == "idle"
    assert editing.calls == [("attach",)]


def test_a_provider_that_fails_on_undo_does_not_break_the_panel():
    class Broken(FakeProvider):
        def undo_edit(self, cell_id):
            raise RuntimeError("secret detail")

    panel = ProvenancePanel(source=MockProvenanceSource(), chat=Broken())
    panel.widget.chat_request = {"id": "u1", "kind": "edit_undo", "cell_id": "c1"}
    assert panel.widget.chat_status["status"] == "error"
    assert "secret detail" not in panel.widget.chat_status["note"]


def test_reviewers_cannot_keep_or_undo_edits():
    class Editing(FakeProvider):
        def undo_edit(self, cell_id):
            self.calls.append(("undo_edit", cell_id))

    provider = Editing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider, mode="reviewer")
    panel.widget.chat_request = {"id": "u1", "kind": "edit_undo", "cell_id": "c1"}
    assert provider.of("undo_edit") == []
