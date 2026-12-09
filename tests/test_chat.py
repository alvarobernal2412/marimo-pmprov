"""The chat drawer's kernel side: a provider plugged into ProvenancePanel(chat=...)."""

import base64
import threading
import time

from provenance_widget.interfaces import EmptyProvenanceSource
from provenance_widget.mock_source import MockProvenanceSource
from provenance_widget.widget import ProvenancePanel

CHAT_TRAITS = ("chat_items", "chat_live", "chat_status", "chat_config", "chat_request", "unlocked_cells", "cell_edits", "table_edits", "chat_framing")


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


def test_table_edits_are_cleaned_and_stored_as_a_copy():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    assert panel.widget.table_edits == []
    edits = [
        {"id": "table:chart-1", "kind": "chart", "label": "Chart added: Cases per loan goal · Case Log table"},
        {"id": "", "kind": "view", "label": "no id"},
        {"id": 7, "label": "bad id"},
        "text",
        {"id": "table:chart-1", "kind": "chart", "label": "duplicate"},
        {"id": "table:view-2", "kind": None, "label": "x" * 500},
        {"id": "table:view-3"},
    ]
    panel.chat_set_table_edits(edits)
    edits[0]["label"] = "changed later"
    stored = panel.widget.table_edits
    assert [e["id"] for e in stored] == ["table:chart-1", "table:view-2", "table:view-3"]
    assert stored[0]["label"].startswith("Chart added")
    assert stored[1] == {"id": "table:view-2", "kind": "", "label": "x" * 200}
    assert stored[2] == {"id": "table:view-3", "kind": "", "label": ""}
    panel.chat_set_table_edits([{"id": f"table:{i}", "kind": "view", "label": "l"} for i in range(80)])
    assert len(panel.widget.table_edits) == 50
    panel.chat_set_table_edits("nonsense")
    assert panel.widget.table_edits == []


def test_keep_and_undo_of_a_table_edit_reach_the_provider_with_the_table_id():
    class Editing(FakeProvider):
        def keep_edit(self, cell_id):
            self.calls.append(("keep_edit", cell_id))

        def undo_edit(self, cell_id, reason=""):
            self.calls.append(("undo_edit", cell_id, reason))

    provider = Editing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.widget.chat_request = {"id": "k1", "kind": "edit_keep", "cell_id": "table:chart-1"}
    panel.widget.chat_request = {"id": "u1", "kind": "edit_undo", "cell_id": "table:view-2", "reason": "  too narrow "}
    panel.widget.chat_request = {"id": "u1", "kind": "edit_undo", "cell_id": "table:view-2", "reason": "again"}  # same id: once
    assert provider.of("keep_edit") == [("keep_edit", "table:chart-1")]
    assert provider.of("undo_edit") == [("undo_edit", "table:view-2", "too narrow")]
    reviewer_provider = Editing()
    reviewer = ProvenancePanel(source=MockProvenanceSource(), chat=reviewer_provider, mode="reviewer")
    reviewer.widget.chat_request = {"id": "k1", "kind": "edit_keep", "cell_id": "table:chart-1"}
    assert reviewer_provider.of("keep_edit") == []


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


class Framing(FakeProvider):
    def set_framing(self, context):
        self.calls.append(("set_framing", context))

    def add_context_file(self, name, data):
        self.calls.append(("add_context_file", name, data))

    def remove_context_file(self, name):
        self.calls.append(("remove_context_file", name))

    def new_conversation(self):
        self.calls.append(("new_conversation",))


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def test_the_framing_is_stored_cleaned_and_pushed():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    assert panel.widget.chat_framing == {}
    files = [{"name": "a.md", "kind": "md", "size": 3, "sha256": "x", "text_chars": 3}]
    panel.chat_set_framing({"context": "Why?", "files": files + ["junk"], "extra": 1})
    assert panel.widget.chat_framing == {"context": "Why?", "files": files}
    panel.chat_set_framing({"context": 7, "files": files})   # a text that is not a text is empty
    assert panel.widget.chat_framing == {"context": "", "files": files}
    files[0]["name"] = "changed"
    assert panel.widget.chat_framing["files"][0]["name"] == "a.md"
    panel.chat_set_framing(None)
    assert panel.widget.chat_framing == {"context": "", "files": []}


def test_an_older_framing_is_not_cut_when_its_texts_are_joined():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    panel.chat_set_framing({"question": "q" * 3000, "assumptions": "a" * 3000})
    assert panel.widget.chat_framing["context"] == "q" * 3000 + "\n\n" + "a" * 3000


def test_an_older_framing_reads_its_texts_as_the_context():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    panel.chat_set_framing({"question": "Why?", "assumptions": "  ", "files": []})
    assert panel.widget.chat_framing == {"context": "Why?", "files": []}
    panel.chat_set_framing({"question": "Why?", "assumptions": "Dates are UTC", "files": []})
    assert panel.widget.chat_framing["context"] == "Why?\n\nDates are UTC"
    panel.chat_set_framing({"question": "ignored", "context": "kept", "files": []})
    assert panel.widget.chat_framing["context"] == "kept"


def test_framing_requests_reach_the_provider_once_and_files_arrive_as_bytes():
    provider = Framing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    requests = [
        {"id": "f1", "kind": "framing", "context": "Q"},
        {"id": "f2", "kind": "context_add", "name": "notes.MD", "data": _b64(b"# hello")},
        {"id": "f3", "kind": "context_remove", "name": "notes.MD"},
        {"id": "f4", "kind": "new_conversation"},
    ]
    for request in requests:
        panel.widget.chat_request = request
        panel.widget.chat_request = {"id": "other", "kind": "bogus"}
        panel.widget.chat_request = request
    assert provider.calls[1:] == [
        ("set_framing", "Q"), ("add_context_file", "notes.md", b"# hello"), ("remove_context_file", "notes.md"), ("new_conversation",),
    ]


def test_context_files_with_a_wrong_extension_bad_data_or_too_large_are_refused():
    provider = Framing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    too_big = _b64(b"x" * (10 * 1024 * 1024 + 1))
    exactly = _b64(b"x" * (10 * 1024 * 1024))
    for n, request in enumerate([
        {"kind": "context_add", "name": "sheet.xlsx", "data": _b64(b"x")},
        {"kind": "context_add", "name": "noext", "data": _b64(b"x")},
        {"kind": "context_add", "name": "a.txt", "data": "***not base64***"},
        {"kind": "context_add", "name": "a.txt", "data": 5},
        {"kind": "context_add", "name": 5, "data": _b64(b"x")},
        {"kind": "context_add", "name": "a.pdf", "data": too_big},
        {"kind": "framing", "context": 1},
        {"kind": "context_remove", "name": ""},
    ]):
        panel.widget.chat_request = {"id": f"r{n}", **request}
    assert provider.calls == [("attach",)]
    assert panel.widget.chat_status["status"] == "idle"
    panel.widget.chat_request = {"id": "ok", "kind": "context_add", "name": "big.pdf", "data": exactly}
    assert len(provider.of("add_context_file")[0][2]) == 10 * 1024 * 1024


def test_framing_requests_to_a_provider_without_the_methods_are_harmless():
    provider = FakeProvider()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    for n, request in enumerate([
        {"kind": "framing", "context": "Q"}, {"kind": "context_add", "name": "a.txt", "data": _b64(b"x")},
        {"kind": "context_remove", "name": "a.txt"}, {"kind": "new_conversation"},
    ]):
        panel.widget.chat_request = {"id": f"r{n}", **request}
    assert provider.calls == [("attach",)]
    assert panel.widget.chat_status["status"] == "idle"


def test_a_provider_that_fails_on_a_framing_request_does_not_break_the_panel():
    class Broken(Framing):
        def add_context_file(self, name, data):
            raise RuntimeError("secret detail")

    panel = ProvenancePanel(source=MockProvenanceSource(), chat=Broken())
    panel.widget.chat_request = {"id": "r1", "kind": "context_add", "name": "a.txt", "data": _b64(b"x")}
    assert panel.widget.chat_status["status"] == "error"
    assert "secret detail" not in panel.widget.chat_status["note"]


def test_a_new_conversation_is_refused_while_the_agent_works_and_reviewers_cannot_frame():
    provider = Framing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.chat_status("working")
    panel.widget.chat_request = {"id": "n1", "kind": "new_conversation"}
    assert provider.of("new_conversation") == []
    panel.chat_status("idle")
    panel.widget.chat_request = {"id": "n2", "kind": "new_conversation"}
    assert provider.of("new_conversation") == [("new_conversation",)]

    reviewer_provider = Framing()
    reviewer = ProvenancePanel(source=MockProvenanceSource(), chat=reviewer_provider, mode="reviewer")
    reviewer.widget.chat_request = {"id": "f1", "kind": "framing", "context": "Q"}
    reviewer.widget.chat_request = {"id": "n1", "kind": "new_conversation"}
    assert reviewer_provider.calls == [("attach",)]


class Planning(FakeProvider):
    def set_plan_first(self, on):
        self.calls.append(("set_plan_first", on))

    def approve_plan(self, item_id):
        self.calls.append(("approve_plan", item_id))


def test_plan_first_is_in_the_config_only_when_the_provider_gives_it():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    panel.chat_config(["m"], "m", "off", [], "")
    assert "plan_first" not in panel.widget.chat_config
    panel.chat_config(["m"], "m", "off", [], "", plan_first=False)
    assert panel.widget.chat_config["plan_first"] is False
    panel.chat_config(["m"], "m", "off", [], "", plan_first=True)
    assert panel.widget.chat_config["plan_first"] is True


def test_go_and_the_plan_first_switch_reach_the_provider_once():
    provider = Planning()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    for request in [
        {"id": "g1", "kind": "plan_go", "item_id": "p1"}, {"id": "s1", "kind": "plan_first", "on": False},
        {"id": "s2", "kind": "plan_first", "on": True},
    ]:
        panel.widget.chat_request = request
        panel.widget.chat_request = {"id": "other", "kind": "bogus"}
        panel.widget.chat_request = request
    assert provider.calls[1:] == [("approve_plan", "p1"), ("set_plan_first", False), ("set_plan_first", True)]


def test_a_plan_item_is_kept_with_its_state_and_replaced_in_place():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=Planning())
    panel.chat_add(item("p1", "1. load", "plan", state="open", turn=1))
    panel.chat_add(item("p1", "1. load", "plan", state="approved", turn=1))
    assert [(i["id"], i["state"]) for i in panel.widget.chat_items] == [("p1", "approved")]


def test_malformed_plan_requests_and_providers_without_the_methods_are_harmless():
    planning = Planning()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=planning)
    for n, request in enumerate([
        {"kind": "plan_go"}, {"kind": "plan_go", "item_id": 3}, {"kind": "plan_go", "item_id": ""}, {"kind": "plan_first"},
        {"kind": "plan_first", "on": "yes"},
    ]):
        panel.widget.chat_request = {"id": f"m{n}", **request}
    assert planning.calls == [("attach",)]
    plain = FakeProvider()
    other = ProvenancePanel(source=MockProvenanceSource(), chat=plain)
    other.widget.chat_request = {"id": "g", "kind": "plan_go", "item_id": "p1"}
    other.widget.chat_request = {"id": "s", "kind": "plan_first", "on": True}
    assert plain.calls == [("attach",)] and other.widget.chat_status["status"] == "idle"


def test_a_provider_that_fails_on_go_does_not_break_the_panel_and_reviewers_cannot_use_it():
    class Broken(Planning):
        def approve_plan(self, item_id):
            raise RuntimeError("secret detail")

    panel = ProvenancePanel(source=MockProvenanceSource(), chat=Broken())
    panel.widget.chat_request = {"id": "g1", "kind": "plan_go", "item_id": "p1"}
    assert panel.widget.chat_status["status"] == "error"
    assert "secret detail" not in panel.widget.chat_status["note"]
    provider = Planning()
    reviewer = ProvenancePanel(source=MockProvenanceSource(), chat=provider, mode="reviewer")
    reviewer.widget.chat_request = {"id": "g1", "kind": "plan_go", "item_id": "p1"}
    reviewer.widget.chat_request = {"id": "s1", "kind": "plan_first", "on": False}
    assert provider.calls == [("attach",)]


def test_an_undo_reason_reaches_a_provider_that_takes_it_and_is_cleaned():
    class Reasoning(FakeProvider):
        def undo_edit(self, cell_id, reason=""):
            self.calls.append(("undo_edit", cell_id, reason))

    provider = Reasoning()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    for n, reason in enumerate(["  it broke the filter ", "", None, 7, "x" * 600]):
        request = {"id": f"u{n}", "kind": "edit_undo", "cell_id": "c1"}
        if reason is not None:
            request["reason"] = reason
        panel.widget.chat_request = request
    assert provider.of("undo_edit") == [
        ("undo_edit", "c1", "it broke the filter"), ("undo_edit", "c1", ""), ("undo_edit", "c1", ""), ("undo_edit", "c1", ""),
        ("undo_edit", "c1", "x" * 500),
    ]


def test_an_undo_reason_is_dropped_for_a_provider_whose_undo_takes_the_cell_only():
    class Old(FakeProvider):
        def undo_edit(self, cell_id):
            self.calls.append(("undo_edit", cell_id))

    provider = Old()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.widget.chat_request = {"id": "u1", "kind": "edit_undo", "cell_id": "c1", "reason": "because"}
    assert provider.of("undo_edit") == [("undo_edit", "c1")]
    assert panel.widget.chat_status["status"] == "idle"


def test_keep_never_carries_a_reason():
    class Both(FakeProvider):
        def keep_edit(self, cell_id):
            self.calls.append(("keep_edit", cell_id))

    provider = Both()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.widget.chat_request = {"id": "k1", "kind": "edit_keep", "cell_id": "c1", "reason": "ignored"}
    assert provider.of("keep_edit") == [("keep_edit", "c1")]


class Confirming(FakeProvider):
    def note_confirmed(self, annotation_id):
        self.calls.append(("note_confirmed", annotation_id))


class ConfirmingSource(RecordingSource):
    def __init__(self, result=True):
        super().__init__()
        self.confirmed: list[str] = []
        self.result = result

    def confirm_annotation(self, annotation_id):
        self.confirmed.append(annotation_id)
        return self.result


AGENT = {"agent_id": "ai-1", "agent_type": "ai", "display_name": "claude"}


def _panel_with_an_agent_note(source, provider):
    panel = ProvenancePanel(source=source, chat=provider)
    panel.widget.tree = {
        "rootId": "s1",
        "nodes": {"s1": {"stateId": "s1", "annotations": [
            {"annotationId": "n1", "title": "t", "note": "agent text", "tags": [], "artifacts": [], "author": AGENT},
            {"annotationId": "h1", "title": "t", "note": "mine", "tags": [], "artifacts": [], "author": {"agent_type": "human"}},
        ]}},
    }
    panel.chat_set_items([item("i1", "agent text", "note", annotation_id="n1"), item("i2", "tail")])
    return panel


def test_confirming_an_agent_note_keeps_it_tells_the_provider_and_marks_the_item():
    source, provider = ConfirmingSource(), Confirming()
    panel = _panel_with_an_agent_note(source, provider)
    request = {"id": "c1", "kind": "note_confirm", "annotation_id": "n1"}
    panel.widget.chat_request = request
    panel.widget.chat_request = request
    panel.wait_for_persistence(5)
    assert source.confirmed == ["n1"]
    assert provider.of("note_confirmed") == [("note_confirmed", "n1")]
    assert panel.widget.chat_items[0]["confirmed"] is True and panel.widget.chat_items[0]["text"] == "agent text"
    assert panel.widget.chat_items[1]["id"] == "i2"


def test_an_edit_after_the_confirmation_keeps_the_item_confirmed():
    panel = _panel_with_an_agent_note(ConfirmingSource(), Confirming())
    panel.widget.chat_request = {"id": "c1", "kind": "note_confirm", "annotation_id": "n1"}
    panel.widget.chat_request = {"id": "e1", "kind": "note_edit", "annotation_id": "n1", "text": "reworded"}
    panel.wait_for_persistence(5)
    assert panel.widget.chat_items[0]["text"] == "reworded" and panel.widget.chat_items[0]["confirmed"] is True


def test_only_an_agent_note_the_source_knows_is_confirmed():
    source, provider = ConfirmingSource(), Confirming()
    panel = _panel_with_an_agent_note(source, provider)
    panel.widget.chat_request = {"id": "c1", "kind": "note_confirm", "annotation_id": "h1"}  # the analyst's own annotation
    panel.wait_for_persistence(5)
    assert source.confirmed == [] and provider.of("note_confirmed") == []

    refusing, provider = ConfirmingSource(result=False), Confirming()
    other = _panel_with_an_agent_note(refusing, provider)
    other.widget.chat_request = {"id": "c2", "kind": "note_confirm", "annotation_id": "n1"}
    other.wait_for_persistence(5)
    assert refusing.confirmed == ["n1"] and provider.of("note_confirmed") == []
    assert "confirmed" not in other.widget.chat_items[0]


def test_confirming_claims_nothing_when_the_source_cannot_keep_it_and_is_not_for_reviewers():
    provider = Confirming()
    panel = _panel_with_an_agent_note(RecordingSource(), provider)  # the source has no confirm_annotation
    panel.widget.chat_request = {"id": "c1", "kind": "note_confirm", "annotation_id": "n1"}
    panel.wait_for_persistence(5)
    assert panel.widget.chat_status["status"] == "idle"
    assert "confirmed" not in panel.widget.chat_items[0] and provider.of("note_confirmed") == []

    plain = _panel_with_an_agent_note(ConfirmingSource(), FakeProvider())  # the provider has no note_confirmed
    plain.widget.chat_request = {"id": "c2", "kind": "note_confirm", "annotation_id": "n1"}
    plain.wait_for_persistence(5)
    assert plain.widget.chat_status["status"] == "idle" and plain.widget.chat_items[0]["confirmed"] is True

    source, provider = ConfirmingSource(), Confirming()
    reviewer = ProvenancePanel(source=source, chat=provider, mode="reviewer")
    reviewer.chat_set_items([item("i1", "t", "note", annotation_id="n1")])
    reviewer.widget.chat_request = {"id": "c3", "kind": "note_confirm", "annotation_id": "n1"}
    assert source.confirmed == [] and "confirmed" not in reviewer.widget.chat_items[0]


def test_a_provider_that_fails_to_follow_a_confirmation_does_not_undo_it():
    class Broken(Confirming):
        def note_confirmed(self, annotation_id):
            raise OSError("conversation file is locked")

    source = ConfirmingSource()
    panel = _panel_with_an_agent_note(source, Broken())
    panel.widget.chat_request = {"id": "c1", "kind": "note_confirm", "annotation_id": "n1"}
    panel.wait_for_persistence(5)
    assert source.confirmed == ["n1"] and panel.widget.chat_status["status"] == "idle"


def test_a_summary_item_is_kept_as_the_provider_made_it():
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=FakeProvider())
    summary = item("s1", "Since 6 Dec, 10:15: 4 steps", "summary", lines=["a", "b"], since="2026-12-06T10:15:00+00:00", ask=True)
    panel.chat_add(summary)
    stored = panel.widget.chat_items[0]
    assert stored == summary and stored["lines"] == ["a", "b"] and stored["ask"] is True


SAFE_NAMES = [
    ("../x.md", "x.md"),
    ("C:\x5ca\x5cb\x5cInforme final.PDF", "Informe final.pdf"),
    ("r\u00e9sum\u00e9 \u00f1.md", "r\u00e9sum\u00e9 \u00f1.md"),
    ("re\u0301sume\u0301.md", "r\u00e9sum\u00e9.md"),  # NFD in, NFC out
    (".md", "file.md"),
    ("Data dictionary (v2).md", "Data dictionary (v2).md"),
    ("a/b:c*?.txt", "b_c_.txt"),
    ("x   y___z.txt", "x y_z.txt"),
    ("..  .hidden.markdown", "hidden.markdown"),
    ("a" * 300 + ".md", "a" * 97 + ".md"),
    ("notes.exe", None),
    ("noext", None),
    ("archive.txt.exe", None),
    ("", None),
]


def test_safe_file_name_follows_the_table_and_is_idempotent():
    from provenance_widget.chat_context import safe_file_name

    for given, wanted in SAFE_NAMES:
        assert safe_file_name(given) == wanted, given
        if wanted is not None:
            assert safe_file_name(wanted) == wanted
    assert safe_file_name(5) is None


def test_the_provider_gets_the_reduced_name():
    provider = Framing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.widget.chat_request = {"id": "a", "kind": "context_add", "name": "..\x5c..\x5cInforme final.PDF", "data": _b64(b"x")}
    assert provider.of("add_context_file") == [("add_context_file", "Informe final.pdf", b"x")]
    panel.widget.chat_request = {"id": "r", "kind": "context_remove", "name": "../Informe final.pdf"}
    assert provider.of("remove_context_file") == [("remove_context_file", "Informe final.pdf")]


def test_at_most_ten_files_are_accepted_but_a_listed_name_may_be_replaced():
    provider = Framing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.chat_set_framing({"files": [{"name": f"f{n}.md", "kind": "md", "size": 1} for n in range(10)]})
    panel.widget.chat_request = {"id": "a", "kind": "context_add", "name": "eleven.md", "data": _b64(b"x")}
    assert provider.of("add_context_file") == []
    panel.widget.chat_request = {"id": "b", "kind": "context_add", "name": "f3.md", "data": _b64(b"y")}
    assert provider.of("add_context_file") == [("add_context_file", "f3.md", b"y")]


def test_the_framing_cannot_change_while_the_agent_works():
    provider = Framing()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.chat_status("working")
    for n, request in enumerate([
        {"kind": "framing", "context": "Q"}, {"kind": "context_add", "name": "a.txt", "data": _b64(b"x")},
        {"kind": "context_remove", "name": "a.txt"},
    ]):
        panel.widget.chat_request = {"id": f"w{n}", **request}
    assert provider.calls == [("attach",)]


def test_go_and_the_plan_first_switch_wait_while_the_agent_works():
    provider = Planning()
    panel = ProvenancePanel(source=MockProvenanceSource(), chat=provider)
    panel.chat_status("working")
    panel.widget.chat_request = {"id": "g1", "kind": "plan_go", "item_id": "p1"}
    panel.widget.chat_request = {"id": "s1", "kind": "plan_first", "on": False}
    assert provider.calls == [("attach",)]
    panel.chat_status("idle")
    panel.widget.chat_request = {"id": "g2", "kind": "plan_go", "item_id": "p1"}
    assert provider.of("approve_plan") == [("approve_plan", "p1")]


def test_the_provider_is_told_even_when_the_chat_has_no_item_for_the_annotation():
    source, provider = ConfirmingSource(), Confirming()
    panel = _panel_with_an_agent_note(source, provider)
    panel.chat_set_items([item("i2", "tail")])  # e.g. after "New conversation": the annotation's item is gone
    panel.widget.chat_request = {"id": "c1", "kind": "note_confirm", "annotation_id": "n1"}
    assert source.confirmed == ["n1"] and provider.of("note_confirmed") == [("note_confirmed", "n1")]


def test_an_annotation_the_tree_already_shows_as_confirmed_is_not_reported_again():
    source, provider = ConfirmingSource(), Confirming()
    panel = _panel_with_an_agent_note(source, provider)
    panel.widget.tree["nodes"]["s1"]["annotations"][0]["confirmed"] = {"by": "Ana", "time": "t"}
    panel.widget.chat_request = {"id": "c1", "kind": "note_confirm", "annotation_id": "n1"}
    assert provider.of("note_confirmed") == []


def test_the_provider_is_told_on_the_thread_of_the_request_even_with_a_live_source():
    class Live(ConfirmingSource):
        def settle(self):  # a live source: its writes go to a worker thread
            pass

    seen: list[threading.Thread] = []

    class Where(Confirming):
        def note_confirmed(self, annotation_id):
            seen.append(threading.current_thread())

    panel = _panel_with_an_agent_note(Live(), Where())
    panel.widget.chat_request = {"id": "c1", "kind": "note_confirm", "annotation_id": "n1"}
    panel.wait_for_persistence(5)
    assert seen == [threading.current_thread()]


def test_a_confirmation_works_on_a_panel_without_a_chat_provider():
    source = ConfirmingSource()
    panel = ProvenancePanel(source=source)
    panel.widget.tree = {"rootId": "s1", "nodes": {"s1": {"stateId": "s1", "annotations": [
        {"annotationId": "n1", "title": "t", "note": "x", "tags": [], "artifacts": [], "author": AGENT}]}}}
    panel.widget.chat_request = {"id": "c1", "kind": "note_confirm", "annotation_id": "n1"}
    panel.wait_for_persistence(5)
    assert source.confirmed == ["n1"]
    panel.widget.chat_request = {"id": "s1", "kind": "send", "text": "hi"}  # nothing else is listened to without a provider
    assert panel.widget.chat_status["status"] == "idle"


def test_a_chat_edit_does_not_carry_a_stale_confirmation_into_the_stored_copy():
    source = ConfirmingSource()
    panel = _panel_with_an_agent_note(source, Confirming())
    panel.widget.tree["nodes"]["s1"]["annotations"][0]["confirmed"] = None
    panel.widget.chat_request = {"id": "e1", "kind": "note_edit", "annotation_id": "n1", "text": "reworded"}
    panel.wait_for_persistence(5)
    [(_, annotation)] = source.updated
    assert "confirmed" not in annotation
