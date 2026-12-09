"""table_request: the kernel -> page -> kernel channel for marimo tables, with a fake page answering through the traits."""
import threading
import time

import pytest

from provenance_widget import widget as widget_module
from provenance_widget.interfaces import EmptyProvenanceSource
from provenance_widget.table_control import ChartClaims, added_tabs, clean_reply, clean_request
from provenance_widget.widget import ProvenancePanel

TAB = {"tabName": "Chart 1", "chartType": "bar", "config": {"general": {"xColumn": {"field": "g"}}}}
VIEW = {"query": "", "sort": [], "filters": [], "chartBuilderOpen": False}
BUILDER = {"cellId": "MJUe", "tabs": [TAB]}


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(widget_module, "_TABLE_ACK_SECONDS", 0.3)
    monkeypatch.setattr(widget_module, "_TABLE_UNAVAILABLE_GRACE_SECONDS", 0.2)


def _panel(source=None, **kw):
    return ProvenancePanel(source=source or EmptyProvenanceSource(), auto_refresh=False, **kw)


def _sent(panel):
    return panel.widget.table_requests


def _reply(panel, request_id, phase, detail=None):
    panel.widget.table_reply = {"id": request_id, "phase": phase, **({"detail": detail} if detail is not None else {})}


def test_the_request_goes_to_the_page_and_the_reply_resolves_the_future():
    panel = _panel()
    future = panel.table_request("view", {"table": "emfo-0", "query": "x"})
    [request] = _sent(panel)
    assert request["kind"] == "view" and request["detail"] == {"table": "emfo-0", "query": "x"}
    assert not future.done()
    _reply(panel, request["id"], "ack")
    _reply(panel, request["id"], "result", {"requestId": "pw-1", "ok": True, "table": "emfo-0", "view": VIEW, "previous": VIEW, "extra": 1})
    assert future.result(1) == {"ok": True, "table": "emfo-0", "view": VIEW, "previous": VIEW}
    assert _sent(panel) == []


def test_no_answer_in_time_is_no_answer_not_unavailable():
    # nobody took the request (no page open, or a kernel too busy to deliver the ack): not "stock marimo", and not "nothing changed"
    panel = _panel()
    assert panel.table_request("state", {}).result(2) == {"ok": False, "error": "no answer"}
    assert _sent(panel) == []


def test_a_page_without_the_patch_says_unavailable_after_a_grace_for_other_pages():
    panel = _panel()
    future = panel.table_request("state", {})
    [request] = _sent(panel)
    _reply(panel, request["id"], "unavailable")
    assert not future.done()
    assert future.result(2) == {"ok": False, "error": "unavailable"}


def test_a_late_reply_of_a_chart_request_that_ended_unanswered_still_marks_the_chart_as_the_actors():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    future = panel.table_request("chart_tabs", {"table": "MJUe-0", "mode": "append", "tabs": [TAB]}, actor="the-agent")
    [request] = _sent(panel)
    assert future.result(2) == {"ok": False, "error": "no answer"}   # a busy kernel: the ack and the reply were not delivered in time
    _reply(panel, request["id"], "ack")
    _reply(panel, request["id"], "result", {"ok": True, "table": "MJUe-0", "tabs": [TAB], "previousTabs": []})
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.wait_for_persistence()
    assert source.charts == [("case_log", "the-agent")]
    assert future.result(1) == {"ok": False, "error": "no answer"}   # the caller's answer stays what it was told


def test_a_late_failure_or_a_late_reply_of_a_view_claims_nothing():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    future = panel.table_request("chart_tabs", {"table": "MJUe-0", "mode": "append", "tabs": [TAB]}, actor="the-agent")
    [request] = _sent(panel)
    future.result(2)
    _reply(panel, request["id"], "result", {"ok": False, "error": "no such table"})
    view = panel.table_request("view", {"table": "MJUe-0", "query": "x"}, actor="the-agent")
    view.result(2)
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == [None] and panel._table_late == {}


def test_another_page_can_still_answer_after_an_unavailable():
    panel = _panel()
    future = panel.table_request("state", {})
    [request] = _sent(panel)
    _reply(panel, request["id"], "unavailable")
    _reply(panel, request["id"], "ack")
    _reply(panel, request["id"], "result", {"ok": True, "tables": [{"table": "t-0", "cellId": "c", "view": VIEW, "tabs": [TAB]}]})
    assert future.result(1)["tables"][0]["table"] == "t-0"


def test_an_acknowledged_request_without_a_reply_times_out():
    panel = _panel()
    future = panel.table_request("view", {"table": "t"}, timeout=1.0)
    [request] = _sent(panel)
    _reply(panel, request["id"], "ack")
    started = time.monotonic()
    assert future.result(5) == {"ok": False, "error": "timeout"}
    assert time.monotonic() - started < 4


def test_a_late_second_reply_is_ignored():
    panel = _panel()
    future = panel.table_request("view", {"table": "t"})
    [request] = _sent(panel)
    _reply(panel, request["id"], "result", {"ok": True, "table": "t", "view": VIEW})
    first = future.result(1)
    _reply(panel, request["id"], "result", {"ok": False, "error": "second"})
    assert future.result(1) == first


def test_a_refusal_of_marimo_is_returned_with_its_reason():
    panel = _panel()
    future = panel.table_request("view", {"table": "nope"})
    [request] = _sent(panel)
    _reply(panel, request["id"], "result", {"ok": False, "error": "unknown table"})
    assert future.result(1) == {"ok": False, "error": "unknown table"}


@pytest.mark.parametrize("garbage", [None, "x", 5, [], {"ok": "yes"}, {"ok": False}])
def test_garbage_replies_never_raise(garbage):
    panel = _panel()
    future = panel.table_request("view", {"table": "t"})
    [request] = _sent(panel)
    _reply(panel, request["id"], "result", garbage)
    result = future.result(1)
    assert result["ok"] is False and isinstance(result["error"], str)


def test_replies_for_unknown_or_malformed_ids_are_ignored():
    panel = _panel()
    future = panel.table_request("view", {"table": "t"})
    panel.widget.table_reply = {"id": "other", "phase": "result", "detail": {"ok": True}}
    panel.widget.table_reply = {"id": 3, "phase": "result"}
    panel.widget.table_reply = {"phase": "result"}
    panel.widget.table_reply = {"id": _sent(panel)[0]["id"], "phase": "bogus"}
    assert not future.done()


def test_an_invalid_request_resolves_at_once_and_sends_nothing():
    panel = _panel()
    for kind, detail in [("eval", {"table": "t"}), ("view", {}), ("view", "x"), ("chart_tabs", {"table": "t", "tabs": "x"}),
                         ("view", {"table": "t", "sort": [{"by": 3}]}), ("chart_tabs", {"table": "t", "mode": "x", "tabs": []})]:
        result = panel.table_request(kind, detail).result(1)
        assert result["ok"] is False and result["error"].startswith("invalid request")
    assert _sent(panel) == []


def test_the_reply_is_bounded():
    huge = {"ok": True, "table": "t" * 5000, "view": {"query": "q" * 9000, "sort": [{"by": "a"}] * 100, "filters": [{"id": "f", "value": 1}] * 500},
            "tabs": [TAB] * 100}
    cleaned = clean_reply(huge)
    assert len(cleaned["table"]) == 200 and len(cleaned["view"]["query"]) == 2000
    assert len(cleaned["view"]["sort"]) == 20 and len(cleaned["view"]["filters"]) == 50 and len(cleaned["tabs"]) == 20
    assert clean_reply({"ok": True, "view": {"query": "x" * 700_000}}) == {"ok": False, "error": "the page's reply was too large"}


def test_clean_request_validates_chart_tabs_and_filters():
    ok = clean_request("chart_tabs", {"table": "t", "tabs": [TAB], "select": True, "junk": 1})
    assert ok == {"table": "t", "mode": "append", "select": True, "tabs": [TAB]}
    assert clean_request("chart_tabs", {"table": "t", "mode": "remove", "tabs": [{"tabName": "Chart 1"}]})["tabs"] == [{"tabName": "Chart 1"}]
    with pytest.raises(ValueError):
        clean_request("chart_tabs", {"table": "t", "mode": "remove", "tabs": [{}]})
    with pytest.raises(ValueError):
        clean_request("view", {"table": "t", "filters": [{"id": "a", "value": object()}]})
    assert clean_request("state", {}) == {}


def test_the_request_does_not_block_and_works_from_another_thread():
    panel = _panel()
    out = {}

    def ask():
        out["future"] = panel.table_request("view", {"table": "t"})

    t = threading.Thread(target=ask)
    t.start()
    t.join(2)
    assert not t.is_alive() and len(_sent(panel)) == 1
    _reply(panel, _sent(panel)[0]["id"], "result", {"ok": True, "table": "t", "view": VIEW})
    assert out["future"].result(1)["ok"] is True


# ---- attribution ----

class _Source(EmptyProvenanceSource):
    def __init__(self, takes_agent=True):
        self.charts = []
        if takes_agent:
            self.record_chart = self._with_agent
        else:
            self.record_chart = self._plain

    def _with_agent(self, artifact_id, artifact_name, settings, png=None, builder=None, agent=None):
        self.charts.append((artifact_name, agent))
        return {"stateId": "s", "artifactId": None, "artifactName": "c"}

    def _plain(self, artifact_id, artifact_name, settings, png=None, builder=None):
        self.charts.append((artifact_name, "plain"))


def _chart_event(event_id, builder, name="case_log", tab="Chart 1"):
    return {"id": event_id, "artifactId": "s1", "artifactName": name, "settings": {"chart_type": "Bar"}, "builder": builder, "tabName": tab}


def _add_chart_as(panel, actor, mode="append", table="MJUe-0"):
    future = panel.table_request("chart_tabs", {"table": table, "mode": mode, "tabs": [TAB]}, actor=actor)
    [request] = _sent(panel)
    _reply(panel, request["id"], "result", {"ok": True, "table": table, "tabs": [TAB], "previousTabs": []})
    assert future.result(1)["ok"]


def test_a_chart_the_actor_added_is_recorded_as_the_actors():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    _add_chart_as(panel, "the-agent")
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.wait_for_persistence()
    assert source.charts == [("case_log", "the-agent")]


def test_the_claim_is_used_once_and_the_next_chart_is_the_analysts():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    _add_chart_as(panel, "the-agent")
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.widget.chart_event = _chart_event("e2", {"cellId": "MJUe", "tabs": [TAB, {**TAB, "tabName": "Chart 2"}]})
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == ["the-agent", None]


def test_a_different_chart_or_an_edited_one_is_the_analysts():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    _add_chart_as(panel, "the-agent")
    edited = {**TAB, "config": {"general": {"xColumn": {"field": "other"}}}}
    panel.widget.chart_event = _chart_event("e1", {"cellId": "MJUe", "tabs": [edited]})
    panel.widget.chart_event = _chart_event("e2", None)
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == [None, None]


def test_a_claim_expires(monkeypatch):
    source = _Source()
    panel = _panel(source, capture_charts=True)
    now = [100.0]
    panel._table_claims = ChartClaims(seconds=60, clock=lambda: now[0])
    _add_chart_as(panel, "the-agent")
    now[0] += 61
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == [None]


def test_without_an_actor_or_after_a_failure_nothing_is_claimed():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    _add_chart_as(panel, None)
    future = panel.table_request("chart_tabs", {"table": "t", "tabs": [TAB]}, actor="the-agent")
    _reply(panel, _sent(panel)[0]["id"], "result", {"ok": False, "error": "boom"})
    future.result(1)
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == [None]


def test_a_source_that_does_not_take_an_agent_records_as_before():
    source = _Source(takes_agent=False)
    panel = _panel(source, capture_charts=True)
    _add_chart_as(panel, "the-agent")
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.wait_for_persistence()
    assert source.charts == [("case_log", "plain")]


def test_added_tabs_by_mode():
    other = {**TAB, "tabName": "Chart 2"}
    assert added_tabs("append", [TAB], {"tabs": [TAB, other], "previousTabs": [TAB]}) == [other]
    assert added_tabs("replace", [other], {"tabs": [other], "previousTabs": [TAB]}) == [other]
    assert added_tabs("remove", [{"tabName": "Chart 1"}], {"tabs": [], "previousTabs": [TAB]}) == []
    assert added_tabs("append", [TAB], {"tabs": [TAB, other]}) == [TAB]


def test_an_unrelated_edit_of_the_analysts_own_tab_is_not_the_agents_even_when_the_agents_tab_is_in_the_builder():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    _add_chart_as(panel, "the-agent")  # appended, never captured
    mine = {"tabName": "Mine", "chartType": "line", "config": {"general": {"xColumn": {"field": "z"}}}}
    panel.widget.chart_event = _chart_event("e1", {"cellId": "MJUe", "tabs": [TAB, mine]}, tab="Mine")
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == [None]
    # the agent's own tab, when it is drawn later, is still the agent's
    panel.widget.chart_event = _chart_event("e2", {"cellId": "MJUe", "tabs": [TAB, mine]}, tab="Chart 1")
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == [None, "the-agent"]


def test_an_identical_tab_in_another_cell_is_the_analysts():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    _add_chart_as(panel, "the-agent")
    panel.widget.chart_event = _chart_event("e1", {"cellId": "OTHER", "tabs": [TAB]})
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == [None]


def test_a_claim_stays_when_the_source_recorded_nothing():
    class Dedup(_Source):
        def _with_agent(self, *a, **k):
            super()._with_agent(*a, **k)
            return None if len(self.charts) == 1 else {"stateId": "s", "artifactId": None, "artifactName": "c"}

    source = Dedup()
    panel = _panel(source, capture_charts=True)
    _add_chart_as(panel, "the-agent")
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.widget.chart_event = _chart_event("e2", BUILDER)
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == ["the-agent", "the-agent"]


def test_an_unnamed_append_claims_the_names_marimo_reports():
    source = _Source()
    panel = _panel(source, capture_charts=True)
    future = panel.table_request("chart_tabs", {"table": "MJUe-0", "tabs": [{"chartType": TAB["chartType"], "config": TAB["config"]}]}, actor="the-agent")
    _reply(panel, _sent(panel)[0]["id"], "result", {"ok": True, "table": "MJUe-0", "tabs": [TAB], "previousTabs": []})
    future.result(1)
    panel.widget.chart_event = _chart_event("e1", BUILDER)
    panel.wait_for_persistence()
    assert [a for _, a in source.charts] == ["the-agent"]


def test_a_removal_registers_no_claim():
    panel = _panel(_Source(), capture_charts=True)
    future = panel.table_request("chart_tabs", {"table": "MJUe-0", "mode": "remove", "tabs": [{"tabName": "Chart 1"}]}, actor="the-agent")
    _reply(panel, _sent(panel)[0]["id"], "result", {"ok": True, "table": "MJUe-0", "tabs": [TAB], "previousTabs": [TAB]})
    future.result(1)
    assert panel._table_claims.match(BUILDER, "Chart 1") is None


def test_a_deeply_nested_config_and_a_nan_timeout_do_not_raise():
    panel = _panel()
    deep: dict = {}
    node = deep
    for _ in range(5000):
        node["x"] = {}
        node = node["x"]
    result = panel.table_request("chart_tabs", {"table": "t", "tabs": [{"chartType": "bar", "config": deep}]}).result(1)
    assert result["ok"] is False and result["error"].startswith("invalid request")
    result = panel.table_request("view", {"table": "t", "filters": [{"id": "a", "value": deep}]}).result(1)
    assert result["ok"] is False
    for bad in (float("nan"), float("inf"), "soon", None):
        future = panel.table_request("view", {"table": "t"}, timeout=bad)
        assert _sent(panel)[-1]["timeoutMs"] == 30000
        _reply(panel, _sent(panel)[-1]["id"], "result", {"ok": True, "table": "t", "view": VIEW})
        assert future.result(1)["ok"]


def test_a_failure_publishing_the_request_resolves_unavailable_and_leaves_nothing_pending():
    panel = _panel()

    def broken(*args, **kwargs):
        raise RuntimeError("comm closed")

    panel._table_schedule = broken
    result = panel.table_request("view", {"table": "t"}).result(1)
    assert result == {"ok": False, "error": "unavailable"}
    assert panel._table_pending == {} and _sent(panel) == []


def test_the_cap_of_pending_requests():
    panel = _panel()
    futures = [panel.table_request("state", {}, timeout=60) for _ in range(20)]
    extra = panel.table_request("state", {}, timeout=60).result(1)
    assert extra["ok"] is False and "too many" in extra["error"]
    assert len(_sent(panel)) == 20 and not any(f.done() for f in futures)


def test_two_pages_the_first_reply_wins_and_the_second_is_ignored():
    panel = _panel()
    future = panel.table_request("view", {"table": "t"})
    [request] = _sent(panel)
    _reply(panel, request["id"], "ack")
    _reply(panel, request["id"], "result", {"ok": True, "table": "t", "view": {**VIEW, "query": "first"}})
    _reply(panel, request["id"], "result", {"ok": True, "table": "t", "view": {**VIEW, "query": "second"}})
    assert future.result(1)["view"]["query"] == "first"


class _ForgetfulSource(EmptyProvenanceSource):
    """A source that keeps chart tabs by cell and takes removals back, as PmprovAdapter does."""

    def __init__(self, tabs):
        self.tabs, self.forgotten = list(tabs), []

    def charts_to_restore(self):
        return {"MJUe": list(self.tabs)} if self.tabs else {}

    def forget_chart_tabs(self, tab_names, tables=None, cell=None):
        self.forgotten.append((tab_names, tables, cell))
        self.tabs = [t for t in self.tabs if t["tabName"] not in tab_names]


def test_a_removed_tab_is_forgotten_by_the_source_and_leaves_chart_restore():
    second = {**TAB, "tabName": "Chart 2"}
    source = _ForgetfulSource([TAB, second])
    panel = _panel(source, capture_charts=True)
    assert panel.widget.chart_restore == {"MJUe": [TAB, second]}
    future = panel.table_request("chart_tabs", {"table": "MJUe-0", "mode": "remove", "tabs": [{"tabName": "Chart 2"}]})
    [request] = _sent(panel)
    _reply(panel, request["id"], "ack")
    _reply(panel, request["id"], "result", {"ok": True, "table": "MJUe-0", "view": VIEW, "previous": VIEW, "tabs": [TAB]})
    assert future.result(2)["ok"] is True
    panel.wait_for_persistence()
    assert source.forgotten == [(["Chart 2"], None, "MJUe")]
    assert panel.widget.chart_restore == {"MJUe": [TAB]}


def test_a_failed_removal_is_not_forgotten():
    source = _ForgetfulSource([TAB])
    panel = _panel(source, capture_charts=True)
    future = panel.table_request("chart_tabs", {"table": "MJUe-0", "mode": "remove", "tabs": [{"tabName": "Chart 1"}]})
    [request] = _sent(panel)
    _reply(panel, request["id"], "result", {"ok": False, "error": "no such tab"})
    assert future.result(2)["ok"] is False
    assert source.forgotten == [] and panel.widget.chart_restore == {"MJUe": [TAB]}
