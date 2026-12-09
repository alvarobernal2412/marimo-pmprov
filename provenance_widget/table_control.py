"""Requests to the page's tables (marimo's `mo.ui.table`) and what the page answers, as the panel and a provider exchange them.

A provider (the chat's agent, say) asks `ProvenancePanel.table_request(kind, detail)` to set a table's view, add chart tabs or read the
table's state. The page hands the request to marimo's own frontend (a patched marimo that listens for `marimo:table-view`,
`marimo:chart-tabs` and `marimo:table-state` window events) and sends marimo's reply back. Everything that comes back from the page is
untrusted: `clean_reply` bounds sizes and types and drops what it does not know. `ChartClaims` remembers which chart tabs an actor
just added, so that the chart capture that follows is recorded as the actor's step.
"""
from __future__ import annotations

import json
import threading
import time

KINDS = ("view", "chart_tabs", "state")

MAX_TEXT = 2000
MAX_ID = 200
MAX_SORT = 20
MAX_FILTERS = 50
MAX_FILTER_JSON = 20_000
MAX_TABS = 20
MAX_TAB_JSON = 100_000
MAX_TABLES = 200
MAX_REPLY_JSON = 600_000
CHART_MODES = ("append", "replace", "remove")
# how long after a successful chart_tabs request a chart capture still counts as the actor's
CLAIM_SECONDS = 90.0


def _text(value: object, limit: int, what: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{what} must be text")
    if len(value) > limit:
        raise ValueError(f"{what} is longer than {limit} characters")
    return value


def _json_size(value: object, limit: int, what: str) -> None:
    try:
        if len(json.dumps(value)) > limit:
            raise ValueError(f"{what} is too large")
    except ValueError as exc:
        if "too large" in str(exc):
            raise
        raise ValueError(f"{what} is not plain JSON") from None
    except Exception:  # TypeError, RecursionError, ...
        raise ValueError(f"{what} is not plain JSON") from None


def clean_request(kind: str, detail: object) -> dict:
    """The detail of a request, validated and copied (ValueError with a short reason when it is not acceptable).

    view: {table, query?, sort?: [{by, descending}], filters?: [{id, value}], openChartBuilder?}
    chart_tabs: {table, mode?: append|replace|remove, select?, tabs: [{tabName?, chartType, config}]} (remove: [{tabName}])
    state: {table?}
    """
    try:
        return _clean_request(kind, detail)
    except ValueError:
        raise
    except Exception as exc:  # e.g. RecursionError from a deeply nested config
        raise ValueError(f"the request could not be read ({type(exc).__name__})") from None


def _clean_request(kind: str, detail: object) -> dict:
    if kind not in KINDS:
        raise ValueError(f"kind must be one of {KINDS}")
    if not isinstance(detail, dict):
        raise ValueError("detail must be a dict")
    out: dict = {}
    if "table" in detail and detail["table"] is not None:
        out["table"] = _text(detail["table"], MAX_ID, "table")
    if kind != "state" and not out.get("table"):
        raise ValueError("table is required")
    if kind == "view":
        if detail.get("query") is not None:
            out["query"] = _text(detail["query"], MAX_TEXT, "query")
        if detail.get("sort") is not None:
            sort = detail["sort"]
            if not isinstance(sort, list) or len(sort) > MAX_SORT:
                raise ValueError("sort must be a short list")
            out["sort"] = [
                {"by": _text(s.get("by") if isinstance(s, dict) else None, MAX_ID, "sort.by"), "descending": bool(s.get("descending"))}
                for s in sort
            ]
        if detail.get("filters") is not None:
            filters = detail["filters"]
            if not isinstance(filters, list) or len(filters) > MAX_FILTERS:
                raise ValueError("filters must be a short list")
            checked = []
            for f in filters:
                if not isinstance(f, dict):
                    raise ValueError("a filter must be a dict")
                _json_size(f.get("value"), MAX_FILTER_JSON, "filter value")
                checked.append({"id": _text(f.get("id"), MAX_ID, "filter.id"), "value": f.get("value")})
            out["filters"] = checked
        if detail.get("openChartBuilder") is not None:
            out["openChartBuilder"] = bool(detail["openChartBuilder"])
    elif kind == "chart_tabs":
        mode = detail.get("mode", "append")
        if mode not in CHART_MODES:
            raise ValueError(f"mode must be one of {CHART_MODES}")
        out["mode"] = mode
        if detail.get("select") is not None:
            out["select"] = bool(detail["select"])
        tabs = detail.get("tabs")
        if not isinstance(tabs, list) or len(tabs) > MAX_TABS or (not tabs and mode != "replace"):
            raise ValueError("tabs must be a short list")
        checked = []
        for tab in tabs:
            if not isinstance(tab, dict):
                raise ValueError("a tab must be a dict")
            item: dict = {}
            if tab.get("tabName") is not None:
                item["tabName"] = _text(tab["tabName"], MAX_ID, "tabName")
            elif mode == "remove":
                raise ValueError("a tab to remove needs tabName")
            if mode != "remove":
                item["chartType"] = _text(tab.get("chartType"), 50, "chartType")
                if not isinstance(tab.get("config"), dict):
                    raise ValueError("config must be a dict")
                _json_size(tab["config"], MAX_TAB_JSON, "config")
                item["config"] = tab["config"]
            checked.append(item)
        out["tabs"] = checked
    return out


def _view(value: object) -> dict | None:
    if not isinstance(value, dict):
        return None
    sort = [
        {"by": s["by"][:MAX_ID], "descending": bool(s.get("descending"))}
        for s in (value.get("sort") if isinstance(value.get("sort"), list) else [])[:MAX_SORT]
        if isinstance(s, dict) and isinstance(s.get("by"), str)
    ]
    filters = []
    for f in (value.get("filters") if isinstance(value.get("filters"), list) else [])[:MAX_FILTERS]:
        if isinstance(f, dict) and isinstance(f.get("id"), str):
            try:
                _json_size(f.get("value"), MAX_FILTER_JSON, "filter value")
            except ValueError:
                continue
            filters.append({"id": f["id"][:MAX_ID], "value": f.get("value")})
    query = value.get("query")
    return {
        "query": query[:MAX_TEXT] if isinstance(query, str) else "",
        "sort": sort,
        "filters": filters,
        "chartBuilderOpen": bool(value.get("chartBuilderOpen")),
    }


def _tabs(value: object) -> list[dict] | None:
    if not isinstance(value, list):
        return None
    tabs = []
    for tab in value[:MAX_TABS]:
        if not (isinstance(tab, dict) and isinstance(tab.get("tabName"), str) and isinstance(tab.get("chartType"), str)
                and isinstance(tab.get("config"), dict)):
            continue
        try:
            _json_size(tab["config"], MAX_TAB_JSON, "config")
        except ValueError:
            continue
        tabs.append({"tabName": tab["tabName"][:MAX_ID], "chartType": tab["chartType"][:50], "config": tab["config"]})
    return tabs


def clean_reply(value: object) -> dict:
    """What marimo's reply carried, bounded and typed. Anything that is not a reply is an error reply, never an exception.

    {ok, error?, table?, view?, previous?, tabs?, previousTabs?} or, for a state request without a table, {ok, tables: [{table, cellId,
    view, tabs}]}. Unknown keys are dropped."""
    if not isinstance(value, dict):
        return {"ok": False, "error": "the page's reply was not understood"}
    try:
        _json_size(value, MAX_REPLY_JSON, "reply")
    except ValueError:
        return {"ok": False, "error": "the page's reply was too large"}
    ok = value.get("ok") is True
    out: dict = {"ok": ok}
    if not ok:
        error = value.get("error")
        out["error"] = error[:500] if isinstance(error, str) and error else "the page refused the request"
    if isinstance(value.get("table"), str):
        out["table"] = value["table"][:MAX_ID]
    for key in ("view", "previous"):
        view = _view(value.get(key))
        if view is not None:
            out[key] = view
    for key in ("tabs", "previousTabs"):
        tabs = _tabs(value.get(key))
        if tabs is not None:
            out[key] = tabs
    if isinstance(value.get("tables"), list):
        tables = []
        for t in value["tables"][:MAX_TABLES]:
            if isinstance(t, dict) and isinstance(t.get("table"), str):
                entry = {"table": t["table"][:MAX_ID], "cellId": t["cellId"][:MAX_ID] if isinstance(t.get("cellId"), str) else None}
                entry["view"] = _view(t.get("view"))
                entry["tabs"] = _tabs(t.get("tabs")) or []
                tables.append(entry)
        out["tables"] = tables
    return out


def _same(a: dict, b: dict) -> bool:
    return a.get("tabName") == b.get("tabName") and a.get("chartType") == b.get("chartType") and a.get("config") == b.get("config")


class ChartClaims:
    """Chart tabs that an actor has just added, waiting for the chart capture the page sends once it settles.

    `add(actor, tabs, cell)` after a successful chart_tabs request (`cell` is the id of the table's cell, or None when unknown).
    `match(builder, active_tab)` takes what a capture carries (the cell's builder state and the name of the tab it drew) and returns
    `(key, actor)` when that tab is one the actor added, in that cell, unchanged (name, type and config); `consume(key)` then forgets
    the tab, once a step was really recorded for it. A claim older than `seconds` is forgotten. A chart the analyst builds later, or
    another tab of the cell, or an edited one, stays hers."""

    def __init__(self, seconds: float = CLAIM_SECONDS, clock=time.monotonic):
        self._seconds, self._clock = seconds, clock
        self._claims: list[dict] = []
        self._next = 0
        self._lock = threading.Lock()

    def add(self, actor: object, tabs: list[dict], cell: str | None = None) -> None:
        tabs = [t for t in tabs if isinstance(t, dict)]
        if actor is None or not tabs:
            return
        with self._lock:
            self._expire()
            self._next += 1
            self._claims.append({"key": self._next, "until": self._clock() + self._seconds, "actor": actor, "cell": cell, "tabs": tabs})
            del self._claims[:-50]

    def match(self, builder: dict | None, active_tab: object):
        if not builder or not isinstance(active_tab, str):
            return None
        drawn = next((d for d in builder.get("tabs") or [] if d.get("tabName") == active_tab), None)
        if drawn is None:
            return None
        with self._lock:
            self._expire()
            for claim in self._claims:
                if claim["cell"] is not None and claim["cell"] != builder.get("cellId"):
                    continue
                if any(_same(t, drawn) for t in claim["tabs"]):
                    return (claim["key"], active_tab), claim["actor"]
        return None

    def consume(self, key: tuple) -> None:
        claim_key, name = key
        with self._lock:
            for claim in self._claims:
                if claim["key"] == claim_key:
                    claim["tabs"] = [t for t in claim["tabs"] if t.get("tabName") != name]
            self._claims = [c for c in self._claims if c["tabs"]]

    def _expire(self) -> None:
        now = self._clock()
        self._claims = [c for c in self._claims if c["until"] > now]


def cell_of_table(table: str | None) -> str | None:
    """The cell id inside a table id (the UI element object id is `<cell id>-<n>`), None when it has no such shape."""
    if isinstance(table, str) and "-" in table:
        cell = table.rsplit("-", 1)[0]
        return cell or None
    return None


def added_tabs(mode: str, requested: list[dict], reply: dict) -> list[dict]:
    """The tabs of a successful chart_tabs reply that the request made, in marimo's own form: the ones to claim. All of them after a
    replace; the ones not there before after an append (when the reply has no `previousTabs`, those named in the request). None
    for a removal: nothing is captured then."""
    tabs = reply.get("tabs") or []
    if mode == "remove":
        return []
    if mode == "replace":
        return list(tabs)
    if "previousTabs" in reply:
        before = {t["tabName"] for t in reply["previousTabs"]}
        return [t for t in tabs if t["tabName"] not in before]
    wanted = {t.get("tabName") for t in requested if t.get("tabName")}
    return [t for t in tabs if t["tabName"] in wanted]
