from __future__ import annotations

import base64
import concurrent.futures
import inspect
import logging
import math
import pathlib
import re
import threading
import time
import uuid
import warnings

import anywidget
import traitlets

from provenance_widget.builder_state import valid_builder_state
from provenance_widget.chat_context import CONTEXT_MAX_FILES, clean_framing, decode_context_file, safe_file_name
from provenance_widget.chart_tables import chart_layout, table_cells
from provenance_widget.element_snapshot import SNAPSHOT_IMAGE_MAX_BYTES
from provenance_widget.interfaces import EmptyProvenanceSource, ProvenanceSource, confirmation_of, is_agent_note
from provenance_widget.serialize import tree_to_json
from provenance_widget.snapshot import INITIAL_STATE, Snapshot
from provenance_widget.table_control import ChartClaims, added_tabs, cell_of_table, clean_reply, clean_request
from provenance_widget.visualize import enable_chart_builder

_log = logging.getLogger(__name__)

# what a commit carries as its state when the sidebar had no recorded state to point at
_UNRESOLVED_STATES = ("composer", "python")

_STATIC_DIR = pathlib.Path(__file__).parent / "static"


class ProvenanceWidget(anywidget.AnyWidget):
    _esm = _STATIC_DIR / "widget.js"
    _css = _STATIC_DIR / "widget.css"

    tree = traitlets.Dict({}).tag(sync=True)
    mode = traitlets.Unicode("analyst").tag(sync=True)
    active_tab = traitlets.Unicode("curated").tag(sync=True)
    visible_tabs = traitlets.List(["curated", "tree"]).tag(sync=True)
    # The Tree tab is opt-in and fixed at construction (ProvenancePanel(show_tree=...)).
    show_tree = traitlets.Bool(False).tag(sync=True)
    # The player sends a ping right behind a move of the replay cursor; the kernel answers it once the notebook has redrawn for that
    # move (messages are handled one at a time), which is how the player knows to stop saying that it is rebuilding the page.
    replay_ping = traitlets.Dict({}).tag(sync=True)
    replay_pong = traitlets.Dict({}).tag(sync=True)
    # What the analyst's list says while it has no annotation yet; empty means the built-in line (set at construction).
    empty_hint = traitlets.Unicode("").tag(sync=True)
    selection = traitlets.Dict({}).tag(sync=True)
    commits = traitlets.List([]).tag(sync=True)
    # True once a notebook binds its cells to the replay cursor (`reactive_cursor`). The stepper tells the reviewer
    # that outputs still show the latest run only when it is False.
    outputs_follow_cursor = traitlets.Bool(False).tag(sync=True)
    # Annotation ids hidden by the user, and id -> replacement annotation for
    # edited ones. Overlays on top of tree/commits so they work uniformly for
    # annotations that live on tree nodes and ones committed from the widget.
    # commit annotation id -> id the source stored it under. The source's copy
    # comes back in the tree too; the frontend shows the commit's version only.
    annotation_aliases = traitlets.Dict({}).tag(sync=True)
    removed_annotations = traitlets.List([]).tag(sync=True)
    edited_annotations = traitlets.Dict({}).tag(sync=True)
    # Reviewer replay cursor: {"stateId", "params", "isLatest"} — the analysis
    # state the reviewer has stepped to. Empty until the first step.
    replay = traitlets.Dict({}).tag(sync=True)
    # "Export PDF": the sidebar sets export_request ({"requestId": ...}); the
    # panel answers in export_result ({"requestId", "filename", "data" (base64)}
    # or {"requestId", "error"}).
    export_request = traitlets.Dict({}).tag(sync=True)
    export_result = traitlets.Dict({}).tag(sync=True)
    # Charts built in marimo's Visualize tab: with capture_charts on (fixed at construction) the page watches the chart builder and
    # sets chart_event ({"id", "artifactId", "artifactName", "settings"}) once a chart has settled; the panel records it.
    capture_charts = traitlets.Bool(False).tag(sync=True)
    chart_event = traitlets.Dict({}).tag(sync=True)
    # the panel's answer to a chart_event once it is recorded: {"eventId", "stateId", "artifactId", "artifactName"}, so the page can
    # mark the chart as the artifact it became (and the analyst can anchor an annotation to it)
    chart_ack = traitlets.Dict({}).tag(sync=True)
    # The charts the history recorded, as marimo keeps them in the browser: {cell id: [{"tabName", "chartType", "config"}]}. The page
    # puts them back into a browser that lacks them (marimo saves chart tabs only there), reloading once. Analysts with capture_charts.
    chart_restore = traitlets.Dict({}).tag(sync=True)
    # Where the tables of the notebook are drawn, as a short name (chart_tables.chart_layout); "" when it is not known. A browser
    # that saved its chart tabs under another one has them under the ids of other cells: the page replaces them by chart_restore,
    # which is then by the cells of now. chart_restore_ready says that chart_restore has been read from the history (it is read in
    # a thread, and an empty one must not be taken for "no charts were recorded").
    chart_layout = traitlets.Unicode("").tag(sync=True)
    chart_restore_ready = traitlets.Bool(False).tag(sync=True)
    # The chat drawer (ProvenancePanel(chat=provider); see interfaces.ChatProvider). chat_items holds the finished items and chat_live
    # the message being written ({"id", "text"}); chat_status is {"status", "note"}; chat_config is {"models", "model", "lock_ui",
    # "cells", "notice"}; unlocked_cells is the set of cell ids the analyst opened to the agent. chat_request goes the other way:
    # {"id", "kind", ...} from the page, each id handled once.
    chat_enabled = traitlets.Bool(False).tag(sync=True)
    chat_items = traitlets.List([]).tag(sync=True)
    chat_live = traitlets.Dict({}).tag(sync=True)
    chat_status = traitlets.Dict({"status": "idle", "note": ""}).tag(sync=True)
    chat_config = traitlets.Dict({}).tag(sync=True)
    chat_request = traitlets.Dict({}).tag(sync=True)
    unlocked_cells = traitlets.List([]).tag(sync=True)
    # The agent's edits to cells that the analyst has not kept or undone yet: [{"cell_id", "kind": "edited"|"added", "before", "after"}]
    cell_edits = traitlets.List(traitlets.Dict()).tag(sync=True)
    # The agent's changes to tables that the analyst has not kept or undone yet, listed above the composer: [{"id": "table:<change>", "kind", "label"}]
    table_edits = traitlets.List(traitlets.Dict()).tag(sync=True)
    # The analyst's framing of the conversation: {"context", "files": [{"name", "kind", "size", "sha256", "text_chars",
    # "pages"?}]}. Owned by the provider, which echoes what it stored (chat_set_framing).
    chat_framing = traitlets.Dict({}).tag(sync=True)
    # Table control (ProvenancePanel.table_request): table_requests holds the requests waiting for an answer ([{"id", "kind", "detail",
    # "timeoutMs"}], kernel -> page, each id handled once per page); the page answers through table_reply ({"id", "phase": "ack" |
    # "unavailable" | "result", "detail"?}), one at a time.
    table_requests = traitlets.List([]).tag(sync=True)
    table_reply = traitlets.Dict({}).tag(sync=True)
    # A host that names every table and chart of the notebook (ProvenancePanel(host_names=True)) hands the names over instead of the
    # page working them out from the browser: artifact_map is [{"name" (the key), "label", "kind": "table" | "chart", "cell",
    # "objectId", "chartIndex", "artifactId"}]; charts_by_name is key -> the recorded chart tabs of that table, for live charts.
    # snapshot_request ({"id", "name"}, page -> kernel) asks for the picture or text of a named artifact, which the host's provider
    # answers in snapshot_reply ({"id", "snapshot": dict | None}).
    host_names = traitlets.Bool(False).tag(sync=True)
    artifact_map = traitlets.List([]).tag(sync=True)
    charts_by_name = traitlets.Dict({}).tag(sync=True)
    snapshot_request = traitlets.Dict({}).tag(sync=True)
    snapshot_reply = traitlets.Dict({}).tag(sync=True)


def _clean_artifact_entry(entry) -> dict | None:
    """One artifact_map entry in its fixed shape, or None when it is malformed."""
    if not isinstance(entry, dict):
        return None
    name, label, kind, cell = (entry.get(k) for k in ("name", "label", "kind", "cell"))
    object_id, index, artifact_id = entry.get("objectId"), entry.get("chartIndex"), entry.get("artifactId")
    if not (isinstance(name, str) and name and isinstance(label, str) and kind in ("table", "chart")):
        return None
    if not (isinstance(cell, str) and isinstance(artifact_id, str)):
        return None
    if object_id is not None and not isinstance(object_id, str):
        return None
    if index is not None and (not isinstance(index, int) or isinstance(index, bool)):
        return None
    return {"name": name, "label": label, "kind": kind, "cell": cell, "objectId": object_id, "chartIndex": index, "artifactId": artifact_id}


def _takes(function, name: str) -> bool:
    """Whether a source's method accepts the argument `name` (a source written for an earlier version may not)."""
    try:
        parameters = inspect.signature(function).parameters.values()
    except (TypeError, ValueError):
        return False
    return any(p.name == name or p.kind is inspect.Parameter.VAR_KEYWORD for p in parameters)


def _takes_reason(undo) -> bool:
    """Whether a provider's undo_edit takes a second argument, the analyst's reason (one written before reasons takes the cell only)."""
    try:
        parameters = list(inspect.signature(undo).parameters.values())
    except (TypeError, ValueError):
        return False
    positional = [p for p in parameters if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)]
    return len(positional) >= 2 or any(p.kind is inspect.Parameter.VAR_POSITIONAL for p in parameters)


def _clean_reason(reason) -> str:
    """The reason that came with an undo: text, trimmed, at most 500 characters; anything else is no reason."""
    return reason.strip()[:500] if isinstance(reason, str) else ""


def clean_table_edits(edits) -> list[dict]:
    """The pending table edits a provider listed, safe for the page: dicts with a non-empty string id (no repeats), a string kind and a
    label of at most 200 characters; at most 50 entries; anything else is dropped."""
    if not isinstance(edits, (list, tuple)):
        return []
    cleaned: list[dict] = []
    seen: set[str] = set()
    for edit in edits:
        if len(cleaned) >= 50:
            break
        if not isinstance(edit, dict):
            continue
        edit_id, kind, label = edit.get("id"), edit.get("kind"), edit.get("label")
        if not isinstance(edit_id, str) or not edit_id or edit_id in seen:
            continue
        seen.add(edit_id)
        cleaned.append({"id": edit_id, "kind": kind if isinstance(kind, str) else "", "label": (label if isinstance(label, str) else "").strip()[:200]})
    return cleaned


def _takes_builder(record) -> bool:
    """Whether a source's record_chart accepts marimo's builder state (sources written for 0.12 have no such parameter)."""
    return _takes(record, "builder")


def _decode_png(encoded) -> bytes | None:
    """The PNG a chart event carries (base64 text), or None when it is missing, not base64, or over the snapshot size limit."""
    if not isinstance(encoded, str) or not encoded:
        return None
    try:
        png = base64.b64decode(encoded, validate=True)
    except Exception:
        return None
    return png if len(png) <= SNAPSHOT_IMAGE_MAX_BYTES else None


_AUTO_REFRESH_INTERVAL_SECONDS = 0.75
_VALID_MODES = ("analyst", "reviewer")
_CHAT_STATUSES = ("idle", "starting", "working", "stopping", "error")
# the statuses in which the agent is at work
_CHAT_BUSY = ("starting", "working", "stopping")
# the message being written is sent to the page at most this often (five times a second)
_CHAT_LIVE_INTERVAL_SECONDS = 0.2
_CHAT_REQUESTS_REMEMBERED = 500
# table_request: seconds a page has to say it got the request before "unavailable"; how long an "unavailable" from one page waits for
# another page (another browser tab with a patched marimo) to answer; the default and the longest wait for marimo's own reply
_TABLE_ACK_SECONDS = 5.0
_TABLE_UNAVAILABLE_GRACE_SECONDS = 1.0
_TABLE_TIMEOUT_SECONDS = 30.0
_TABLE_TIMEOUT_MAX_SECONDS = 120.0
_TABLE_PENDING_MAX = 20
# how long a chart request that ended unanswered ("no answer", "timeout") is still remembered: the page may have applied it, and its reply
# reaches the kernel late when the kernel was busy; a late success still marks the chart as the actor's
_TABLE_LATE_SECONDS = 150.0
_TABLE_LATE_MAX = 20


class _TablePending:
    """One table request waiting for the page: its future, what to claim on success, and its timers."""

    def __init__(self, request_id: str, kind: str, detail: dict, future, actor, timeout: float):
        self.request_id, self.kind, self.detail, self.future, self.actor = request_id, kind, detail, future, actor
        self.deadline = time.monotonic() + timeout
        self.acked = False
        self.unavailable = False   # a page said it has no table control (stock marimo)
        self.timer: threading.Timer | None = None


class ProvenancePanel:
    """Python-side façade wrapping one ProvenanceWidget instance.

    `mode` ("analyst" or "reviewer") is fixed at construction: it decides
    which UI exists (annotation composer/edit/delete vs. read-only replay
    stepper), so a reader of the notebook cannot switch themselves into it.
    The Tree tab is hidden unless `show_tree=True` (or `tabs` includes
    "tree"); like the persona, it can't be changed from the UI.
    `empty_hint` replaces the line the analyst's list shows while there is no annotation yet, for a course that wants to
    say how to write one.
    `capture_charts=True` shows marimo's Visualize button on tables (also in `marimo run`) and records each chart the analyst builds
    there as a step, through the source's optional `record_chart(artifact_id, artifact_name, settings)`. With a source that also has
    `charts_to_restore()`, a resumed history gives those charts back in a browser that lacks them (marimo keeps the chart builder only
    in the browser): the page restores them and reloads once.
    `chat=provider` adds a chat drawer on the right edge of the page, fed by the provider (see interfaces.ChatProvider); the
    provider reports through the `chat_*` methods below, which may be called from any thread. Without it nothing changes.
    """

    def __init__(
        self,
        source: ProvenanceSource | None = None,
        mode: str = "analyst",
        auto_refresh: bool = True,
        tabs: list[str] | None = None,
        show_tree: bool | None = None,
        report_title: str = "Annotated analysis report",
        empty_hint: str = "",
        capture_charts: bool = False,
        chat=None,
        host_names: bool = False,
    ):
        self._source = source if source is not None else EmptyProvenanceSource()
        if mode == "student":  # the analyst persona's former name
            warnings.warn(
                'mode="student" is deprecated; use mode="analyst"', DeprecationWarning, stacklevel=2
            )
            mode = "analyst"
        if mode not in _VALID_MODES:
            raise ValueError(f"mode must be one of {_VALID_MODES}, got {mode!r}")
        self._mode = mode
        self._report_title = report_title
        # Hidden by default. An explicit `tabs` that names "tree" counts as
        # opting in.
        if show_tree is None:
            show_tree = tabs is not None and "tree" in tabs
        self._show_tree = show_tree
        # "config" was a tab in earlier versions; it no longer exists.
        visible_tabs = [t for t in tabs if t != "config"] if tabs is not None else ["curated", "tree"]
        active_tab = visible_tabs[0] if visible_tabs else "curated"
        # A live source's first tree can take a while to read (every recorded state is read once), so with
        # auto-refresh on it is built by the poll thread instead of here, where it would hold up the notebook.
        build_in_background = auto_refresh and hasattr(self._source, "settle")
        self.widget = ProvenanceWidget(
            tree=tree_to_json(EmptyProvenanceSource().get_tree() if build_in_background else self._source.get_tree()),
            mode=mode,
            visible_tabs=visible_tabs,
            active_tab=active_tab,
            show_tree=show_tree,
            empty_hint=empty_hint,
            capture_charts=capture_charts,
            host_names=bool(host_names),
        )
        if capture_charts:
            enable_chart_builder()
        self._handled_charts: set[str] = set()
        # name of a table -> the cell that draws it in this notebook: asked here, while the cell that makes the panel runs
        reload_path = capture_charts and mode == "analyst" and not host_names  # a host that names things has no reload to do
        self._chart_cells: dict = table_cells() if reload_path else {}
        if reload_path:
            self.widget.chart_layout = chart_layout(self._chart_cells)
            self._hand_charts_to_restore_to_the_page(background=build_in_background)
        self._auto_refresh_stop: threading.Event | None = None
        self._persisted_commit_count = 0
        # commits made while no analysis state was recorded yet (see _persist_commit)
        self._pending_commits: list[dict] = []
        self._pending_lock = threading.Lock()
        # Saving an annotation through a live source waits for its storage queue, which can hold minutes of
        # artifact writes. Doing that on marimo's kernel thread freezes every UI element in the notebook until it
        # drains, so such sources get one background worker (in order, so an edit never overtakes its own add).
        self._writes: concurrent.futures.ThreadPoolExecutor | None = (
            concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="pw-annotations")
            if hasattr(self._source, "settle")
            else None
        )
        self._write_futures: list[concurrent.futures.Future] = []
        self._export_threads: list[threading.Thread] = []
        # frontend annotation id -> id the source assigned when persisting it
        self._source_ids: dict[str, str] = {}
        self._handled_removals: set[str] = set()
        self._handled_edits: dict[str, dict] = {}
        self.widget.observe(self._on_commits_changed, names="commits")
        self.widget.observe(self._on_removed_changed, names="removed_annotations")
        self.widget.observe(self._on_edited_changed, names="edited_annotations")
        self.widget.observe(self._on_mode_changed, names="mode")
        self.widget.observe(self._on_replay_ping, names="replay_ping")
        self.widget.observe(self._on_show_tree_changed, names="show_tree")
        self.widget.observe(self._on_export_requested, names="export_request")
        self.widget.observe(self._on_chart_event, names="chart_event")
        self._snapshot_provider = None
        self._snapshot_answered: dict[str, None] = {}
        self._artifact_keys: set[str] = set()
        self.widget.observe(self._on_snapshot_request, names="snapshot_request")
        # chat: items and the message being written are changed from the provider's threads, under one lock
        self._chat = chat
        self._chat_lock = threading.RLock()
        self._chat_handled: dict[str, None] = {}
        self._live_pending: dict | None = None
        self._live_timer: threading.Timer | None = None
        self._live_sent_at = 0.0
        if chat is not None:
            self.widget.chat_enabled = True
        # table control (see table_request): requests waiting for the page, and the charts an actor just added (see _on_chart_event)
        self._table_pending: dict[str, _TablePending] = {}
        self._table_late: dict[str, tuple[_TablePending, float]] = {}   # unanswered chart requests: id -> (request, remembered until)
        self._table_lock = threading.RLock()
        self._table_claims = ChartClaims()
        self.widget.observe(self._on_table_reply, names="table_reply")
        # the Inspector's Confirm button also works with no chat provider; every other request needs one (see _on_chat_request)
        self.widget.observe(self._on_chat_request, names="chat_request")
        # Sources like PmprovAdapter grow on their own as the notebook runs
        # (a live pmprov RuntimeTracker being traced in the background) — for
        # those, poll and push updates automatically so tracked cells don't
        # need to call refresh() themselves. Sources with a fixed snapshot
        # (MockProvenanceSource, EmptyProvenanceSource) have no settle()
        # method and are skipped — there's nothing new to poll for.
        if auto_refresh and hasattr(self._source, "settle"):
            self._start_auto_refresh()
        if chat is not None:
            chat.attach(self)

    def _start_auto_refresh(self) -> None:
        stop = threading.Event()
        self._auto_refresh_stop = stop

        def poll() -> None:
            while not stop.is_set():
                try:
                    self.refresh()
                except Exception:
                    pass  # widget/comm may already be closed (kernel shutdown, cell re-run)
                stop.wait(_AUTO_REFRESH_INTERVAL_SECONDS)

        threading.Thread(target=poll, daemon=True).start()

    def stop_auto_refresh(self) -> None:
        """Stop the background poll thread, if one is running.

        Each ProvenancePanel(...) call with an auto-refreshing source starts
        its own thread; re-running that cell during interactive development
        leaks the previous one unless this is called first. Not needed for
        a notebook that constructs the panel once per session.
        """
        if self._auto_refresh_stop is not None:
            self._auto_refresh_stop.set()
            self._auto_refresh_stop = None

    @property
    def source(self) -> ProvenanceSource:
        return self._source

    def sidebar(self) -> ProvenanceWidget:
        return self.widget

    def tree_surface(self) -> ProvenanceWidget:
        return self.widget

    def _run_write(self, function, *args) -> None:
        """Run a write to the source, off the kernel thread when the source is a live one."""
        if self._writes is None:
            function(*args)
            return
        self._write_futures = [f for f in self._write_futures if not f.done()]
        self._write_futures.append(self._writes.submit(function, *args))

    def wait_for_persistence(self, timeout: float | None = None) -> None:
        """Block until every annotation write queued so far has reached the source (for scripts and tests)."""
        concurrent.futures.wait(list(self._write_futures), timeout=timeout)
        for thread in list(self._export_threads):
            thread.join(timeout)

    def refresh(self) -> None:
        """Re-pull the tree from the source.

        For sources whose history grows over time (e.g. a live pmprov
        RuntimeTracker being driven by an in-progress notebook run, as
        opposed to MockProvenanceSource's fixed snapshot), this picks up
        newly recorded steps. Called automatically by the auto-refresh
        thread for sources that support it (see __init__); safe to call
        manually too, e.g. to force an immediate update instead of waiting
        for the next poll.
        """
        tree = tree_to_json(self._source.get_tree())
        # Only push when something changed: the poll runs every few hundred milliseconds, and re-sending an
        # unchanged tree of hundreds of states each time costs the notebook more than it costs the browser.
        if tree != self.widget.tree:
            self.widget.tree = tree
            # Belt-and-braces: under marimo (unlike Jupyter), a Dict trait set
            # from a cell that isn't itself re-running doesn't reliably push a
            # fresh sync message to an already-displayed widget — force one.
            self.widget.send_state(["tree"])
        self._persist_pending()

    def _on_commits_changed(self, change: dict) -> None:
        """Persist newly added commits through the source, if it supports it.

        Fires for every growth of the `commits` trait — whether it came from
        `commit_annotation()` below or the sidebar's JS composer setting the
        trait directly — so both write paths persist through one place.
        Sources without a `persist_annotation()` method (MockProvenanceSource,
        EmptyProvenanceSource) are left exactly as ephemeral as before.
        """
        commits = change["new"] or []
        new_commits = commits[self._persisted_commit_count:]
        self._persisted_commit_count = len(commits)
        if not hasattr(self._source, "persist_annotation"):
            return
        for commit in new_commits:
            self._run_write(self._persist_commit, commit)

    def _resolve_state(self, state_id: str | None) -> str | None:
        """The recorded state a commit should attach to, or None if nothing is recorded yet.

        The sidebar targets the latest state it knows of, or the placeholder "composer" when its copy of the
        tree is empty; its tree can also be one refresh behind a notebook that is still recording steps.
        Those placeholders are re-resolved against the source's own latest state; an explicit state id is kept.
        """
        if state_id and state_id not in _UNRESOLVED_STATES:
            return state_id
        self.refresh()
        return self.latest_state_id

    def _persist_commit(self, commit: dict) -> bool:
        """Save one commit through the source; keep it for later if there is no recorded state to attach it to."""
        annotation = commit.get("annotation") or {}
        _log.info("Annotation %r committed with state %r", annotation.get("annotationId"), commit.get("stateId"))
        state_id = self._resolve_state(commit.get("stateId"))
        if state_id is None:
            _log.warning(
                "Annotation %r is only in the sidebar for now: no analysis state is recorded yet to attach it to. "
                "It is saved as soon as the first step is recorded.", annotation.get("annotationId"))
            with self._pending_lock:
                self._pending_commits.append(commit)
            return False
        try:
            source_id = self._source.persist_annotation(state_id, annotation)
        except Exception:
            # a persistence failure shouldn't break the widget's own UI state, but it must not be silent
            _log.warning("Could not save annotation %r on state %r", annotation.get("annotationId"),
                         state_id, exc_info=True)
            return False
        _log.info("Annotation %r on state %r saved by the source as %r", annotation.get("annotationId"), state_id, source_id)
        if source_id and annotation.get("annotationId"):
            self._source_ids[annotation["annotationId"]] = source_id
            self.widget.annotation_aliases = {
                **self.widget.annotation_aliases,
                annotation["annotationId"]: source_id,
            }
        return True

    def _persist_pending(self) -> None:
        """Save the commits that were made before any step was recorded, now that there is a state."""
        if not self._pending_commits or self.latest_state_id is None:
            return
        with self._pending_lock:
            pending, self._pending_commits = self._pending_commits, []
        for commit in pending:
            self._run_write(self._persist_commit, {**commit, "stateId": self.latest_state_id})

    # ---- table control: a provider drives the page's tables (any thread) ----

    def table_request(self, kind: str, detail: dict, timeout: float = _TABLE_TIMEOUT_SECONDS, actor=None) -> concurrent.futures.Future:
        """Ask the page to apply something to a `mo.ui.table`, or to read it, through marimo's own frontend. Returns a Future at once
        (never blocks; callable from any thread; wait on the future in a thread that is not the kernel's). Its result is a dict:

        - the page's reply, bounded: {"ok": True, "table", "view": {query, sort, filters, chartBuilderOpen}, "previous": {...},
          "tabs": [{tabName, chartType, config}], "previousTabs"?} (a "state" request without a table: {"ok": True, "tables": [{table,
          cellId, view, tabs}]}); or {"ok": False, "error": "<marimo's reason>"} when marimo refused it;
        - {"ok": False, "error": "unavailable"} when a page said it has no patched marimo (nothing was done);
        - {"ok": False, "error": "no answer"} when no page took the request within 5 s: none is open, or the kernel was too busy to
          deliver the answer (a page may still have applied it: the outcome is unknown, not "nothing changed");
        - {"ok": False, "error": "timeout"} when a page took the request but marimo's reply did not come within `timeout` seconds;
        - {"ok": False, "error": "invalid request: ..."} for a request that is not acceptable (nothing is sent).

        `kind` is "view", "chart_tabs" or "state" (see interfaces.TableControl for the details). With several pages open on the kernel
        every page applies it and the first reply decides. `actor` (opaque) marks the chart that a successful chart_tabs request adds
        as that actor's step (see interfaces.TableControl)."""
        future: concurrent.futures.Future = concurrent.futures.Future()
        try:
            checked = clean_request(kind, detail)
        except Exception as exc:
            future.set_result({"ok": False, "error": f"invalid request: {exc}"})
            return future
        try:
            timeout = float(timeout)
        except Exception:
            timeout = _TABLE_TIMEOUT_SECONDS
        if not math.isfinite(timeout):
            timeout = _TABLE_TIMEOUT_SECONDS
        timeout = min(max(timeout, 1.0), _TABLE_TIMEOUT_MAX_SECONDS)
        request_id = uuid.uuid4().hex
        pending = _TablePending(request_id, kind, checked, future, actor, timeout)
        with self._table_lock:
            if len(self._table_pending) >= _TABLE_PENDING_MAX:
                future.set_result({"ok": False, "error": "too many table requests are waiting"})
                return future
            self._table_pending[request_id] = pending
            try:
                self._table_schedule(pending, _TABLE_ACK_SECONDS)
                self.widget.table_requests = [
                    *self.widget.table_requests,
                    {"id": request_id, "kind": kind, "detail": checked, "timeoutMs": int(timeout * 1000), "created": int(time.time() * 1000)},
                ]
            except Exception:
                _log.warning("could not hand a table request to the page", exc_info=True)
                self._table_pending.pop(request_id, None)
                if pending.timer is not None:
                    pending.timer.cancel()
                future.set_result({"ok": False, "error": "unavailable"})
                return future
            self._chat_push("table_requests")
        return future

    def _table_schedule(self, pending: _TablePending, seconds: float) -> None:
        if pending.timer is not None:
            pending.timer.cancel()
        pending.timer = threading.Timer(seconds, self._table_due, args=(pending.request_id,))
        pending.timer.daemon = True
        pending.timer.start()

    def _table_due(self, request_id: str) -> None:
        with self._table_lock:
            pending = self._table_pending.get(request_id)
            if pending is None:
                return
            if not pending.acked:
                # "unavailable": a page said it has no table control. Else nobody took the request in time: no page is open, or the kernel was
                # too busy to deliver the answer (the page may have the request and apply it: the caller must not read this as a refusal)
                self._table_finish(pending, {"ok": False, "error": "unavailable" if pending.unavailable else "no answer"})
            elif time.monotonic() >= pending.deadline:
                self._table_finish(pending, {"ok": False, "error": "timeout"})
            else:
                self._table_schedule(pending, pending.deadline - time.monotonic())

    def _table_finish(self, pending: _TablePending, result: dict) -> None:
        with self._table_lock:
            if self._table_pending.pop(pending.request_id, None) is None:
                return  # a later answer for a request that is done
            if pending.timer is not None:
                pending.timer.cancel()
            if pending.actor is not None and pending.kind == "chart_tabs" and result.get("ok"):
                self._table_claims.add(pending.actor, added_tabs(pending.detail.get("mode", "append"), pending.detail["tabs"], result),
                                          cell_of_table(pending.detail.get("table")))
            elif pending.actor is not None and pending.kind == "chart_tabs" and result.get("error") in ("no answer", "timeout"):
                now = time.monotonic()
                self._table_late = {k: v for k, v in self._table_late.items() if v[1] > now}
                if len(self._table_late) < _TABLE_LATE_MAX:
                    self._table_late[pending.request_id] = (pending, now + _TABLE_LATE_SECONDS)
            self.widget.table_requests = [r for r in self.widget.table_requests if r.get("id") != pending.request_id]
            self._chat_push("table_requests")
        if pending.kind == "chart_tabs" and result.get("ok") and pending.detail.get("mode") == "remove":
            self._forget_removed_tabs(pending.detail)
        if not pending.future.done():
            pending.future.set_result(result)

    def _forget_removed_tabs(self, detail: dict) -> None:
        """Chart tabs were removed from a table's page: the source stops restoring them (its optional `forget_chart_tabs(tab_names, tables,
        cell)`), and the page is given the charts again so that it does not put them back."""
        forget = getattr(self._source, "forget_chart_tabs", None)
        if not callable(forget) or not self.widget.capture_charts or self._mode != "analyst":
            return
        names = [t["tabName"] for t in detail.get("tabs") or [] if isinstance(t, dict) and t.get("tabName")]
        cell = cell_of_table(detail.get("table"))
        tables = [name for name, drawn in self._chart_cells.items() if cell and drawn == cell] or None
        if names:
            self._run_write(self._forget_chart_tabs, forget, names, tables, cell)

    def _forget_chart_tabs(self, forget, names: list, tables: list | None, cell: str | None) -> None:
        try:
            forget(names, tables=tables, cell=cell)
        except Exception:
            _log.exception("could not record the removal of chart tabs")
            return
        restore = self._charts_to_restore()
        if restore is not None and restore != self.widget.chart_restore:
            self.widget.chart_restore = restore
        self._refresh_charts_by_name()

    # ---- a host that names the notebook's tables and charts (host_names=True) ----

    def set_artifact_map(self, entries: list[dict]) -> None:
        """The host's names for the tables and charts the notebook shows: each entry {"name" (the key), "label", "kind": "table" |
        "chart", "cell", "objectId" (or None), "chartIndex" (or None), "artifactId"}. Malformed entries are dropped. Never raises."""
        try:
            clean = [e for e in (_clean_artifact_entry(e) for e in entries or []) if e is not None]
            self._artifact_keys = {e["name"] for e in clean}
            if clean != self.widget.artifact_map:
                self.widget.artifact_map = clean
            self._refresh_charts_by_name()
        except Exception:
            _log.exception("could not take the host's artifact map")

    def _refresh_charts_by_name(self) -> None:
        """charts_by_name: the recorded chart tabs of each named table (host_names only). Never raises."""
        if not self.widget.host_names:
            return
        try:
            fetch = getattr(self._source, "chart_tabs_by_table", None)
            tabs = fetch() if callable(fetch) else {}
            by_name = {k: list(v) for k, v in (tabs or {}).items() if k in self._artifact_keys}
            if by_name != self.widget.charts_by_name:
                self.widget.charts_by_name = by_name
        except Exception:
            _log.exception("could not read the recorded charts by name")

    def set_snapshot_provider(self, provider) -> None:
        """`provider(name) -> dict | None` gives the picture or text of the artifact with that key; None removes it."""
        self._snapshot_provider = provider

    def _on_snapshot_request(self, change: dict) -> None:
        """The page asks for the snapshot of a named artifact: answered once per id; a failing provider answers None."""
        request = change.get("new") or {}
        request_id, name = request.get("id"), request.get("name")
        if not isinstance(request_id, str) or not request_id or not isinstance(name, str):
            return
        if request_id in self._snapshot_answered:
            return
        self._snapshot_answered[request_id] = None
        while len(self._snapshot_answered) > _CHAT_REQUESTS_REMEMBERED:
            del self._snapshot_answered[next(iter(self._snapshot_answered))]
        provider, snapshot = self._snapshot_provider, None
        if provider is not None:
            try:
                result = provider(name)
                snapshot = result if isinstance(result, dict) else None
            except Exception:
                _log.exception("the snapshot provider failed")
        self.widget.snapshot_reply = {"id": request_id, "snapshot": snapshot}

    def _on_table_reply(self, change: dict) -> None:
        """The page's answer to a table request: an acknowledgement, "unavailable" (no patched marimo), or marimo's reply. The first
        result resolves the future; later ones (another page) are ignored. Nothing the page sends can raise."""
        reply = change.get("new") or {}
        request_id, phase = reply.get("id"), reply.get("phase")
        if not isinstance(request_id, str):
            return
        with self._table_lock:
            pending = self._table_pending.get(request_id)
            if pending is None:
                late = self._table_late.pop(request_id, None)
                if late is not None and late[1] > time.monotonic() and phase == "result":
                    result = clean_reply(reply.get("detail"))
                    if result.get("ok"):   # the caller was told "unknown"; the chart is the actor's all the same
                        self._table_claims.add(late[0].actor, added_tabs(late[0].detail.get("mode", "append"), late[0].detail["tabs"], result),
                                               cell_of_table(late[0].detail.get("table")))
                elif late is not None and phase != "result":
                    self._table_late[request_id] = late   # an ack or an unavailable of another page does not end the wait
                return
            if phase == "ack":
                pending.acked = True
                self._table_schedule(pending, max(pending.deadline - time.monotonic(), 0.0) + 2.0)  # the page's own timeout comes first
            elif phase == "unavailable":
                if not pending.acked:  # another page may still answer: wait a moment before telling the caller
                    pending.unavailable = True
                    self._table_schedule(pending, _TABLE_UNAVAILABLE_GRACE_SECONDS)
            elif phase == "result":
                self._table_finish(pending, clean_reply(reply.get("detail")))

    # ---- chat: what the provider reports (any thread) ----

    def _chat_push(self, *names: str) -> None:
        """Send the named chat traits now. Under marimo a trait set from a thread does not reliably reach the page by itself,
        so it is pushed as refresh() does; a widget whose comm is already closed is not an error."""
        try:
            self.widget.send_state(list(names))
        except Exception:
            pass

    def chat_set_items(self, items: list[dict]) -> None:
        """Replace the whole conversation (e.g. a stored one, when the notebook is opened again)."""
        with self._chat_lock:
            self._live_cancel()
            self.widget.chat_items = [dict(i) for i in items]
            self.widget.chat_live = {}
            self._chat_push("chat_items", "chat_live")

    def chat_add(self, item: dict) -> None:
        """Add a finished item, or replace the one with the same id (in place). The message being written under that id is done."""
        with self._chat_lock:
            items = list(self.widget.chat_items)
            at = next((n for n, i in enumerate(items) if i.get("id") == item.get("id")), None)
            if at is None:
                items.append(dict(item))
            else:
                items[at] = dict(item)
            self.widget.chat_items = items
            names = ["chat_items"]
            if (self._live_pending or self.widget.chat_live).get("id") == item.get("id"):
                self._live_cancel()
                self.widget.chat_live = {}
                names.append("chat_live")
            self._chat_push(*names)

    def chat_live(self, item_id: str, text: str) -> None:
        """The text of the message being written so far. Sent to the page at most five times a second; the last text always is."""
        with self._chat_lock:
            self._live_pending = {"id": item_id, "text": text}
            if self._live_timer is not None:
                return  # a send is already due; it carries the latest text
            wait = self._live_sent_at + _CHAT_LIVE_INTERVAL_SECONDS - time.monotonic()
            if wait > 0:
                self._live_timer = threading.Timer(wait, self._live_flush)
                self._live_timer.daemon = True
                self._live_timer.start()
                return
            self._live_flush()

    def _live_flush(self) -> None:
        with self._chat_lock:
            self._live_timer = None
            pending, self._live_pending = self._live_pending, None
            if pending is None or any(i.get("id") == pending["id"] for i in self.widget.chat_items):
                return  # nothing to say, or the message has finished meanwhile
            self._live_sent_at = time.monotonic()
            self.widget.chat_live = pending
            self._chat_push("chat_live")

    def _live_cancel(self) -> None:
        self._live_pending = None
        if self._live_timer is not None:
            self._live_timer.cancel()
            self._live_timer = None

    def chat_status(self, status: str, note: str = "") -> None:
        """idle | starting | working | stopping | error, with a short note the drawer shows next to it."""
        if status not in _CHAT_STATUSES:
            raise ValueError(f"status must be one of {_CHAT_STATUSES}, got {status!r}")
        with self._chat_lock:
            self.widget.chat_status = {"status": status, "note": note}
            self._chat_push("chat_status")

    def chat_config(
        self, models: list[str], model: str, lock_ui: str, cells: list[dict], notice: str, plan_first: bool | None = None
    ) -> None:
        """What the drawer's header offers: the models, the one in use, how locks are shown ("cells", "all_locked" or "off"),
        the cells ([{"id", "label"}]) and the line the empty conversation shows. `plan_first` says whether the agent shows a plan and
        waits for the analyst's Go; the "Plan first" switch is offered only when it is given (a provider with no plan phase leaves it out)."""
        with self._chat_lock:
            config = {"models": list(models), "model": model, "lock_ui": lock_ui, "cells": [dict(c) for c in cells], "notice": notice}
            if plan_first is not None:
                config["plan_first"] = bool(plan_first)
            self.widget.chat_config = config
            self._chat_push("chat_config")

    def chat_set_unlocked(self, cell_ids: list[str]) -> None:
        """The cells the agent may change now (the provider owns this set and echoes what it accepted)."""
        with self._chat_lock:
            self.widget.unlocked_cells = [str(c) for c in cell_ids]
            self._chat_push("unlocked_cells")

    def chat_set_cell_edits(self, edits: list[dict]) -> None:
        """The agent's pending edits to cells, marked at the cells until the analyst keeps or undoes them (any thread)."""
        with self._chat_lock:
            self.widget.cell_edits = [dict(e) for e in edits]
            self._chat_push("cell_edits")

    def chat_set_table_edits(self, edits: list[dict]) -> None:
        """The agent's pending changes to tables ([{"id": "table:<change>", "kind", "label"}]), listed in the drawer with Keep and Undo
        (also in app mode). Cleaned: at most 50 entries, strings only, labels at most 200 characters (any thread)."""
        with self._chat_lock:
            self.widget.table_edits = clean_table_edits(edits)
            self._chat_push("table_edits")

    def chat_set_framing(self, framing: dict) -> None:
        """The framing of the conversation as the provider stored it (the context text and the context files; any thread)."""
        with self._chat_lock:
            self.widget.chat_framing = clean_framing(framing)
            self._chat_push("chat_framing")

    # ---- chat: what the page asks for ----

    def _on_chat_request(self, change: dict) -> None:
        """A request from the drawer, handled once per id (the same value can arrive again, e.g. from both mounts of the widget)."""
        request = change["new"] or {}
        request_id, kind = request.get("id"), request.get("kind")
        if not isinstance(request_id, str) or not request_id or not isinstance(kind, str):
            return
        if self._chat is None and kind != "note_confirm":
            return
        with self._chat_lock:
            if request_id in self._chat_handled:
                return
            self._chat_handled[request_id] = None
            while len(self._chat_handled) > _CHAT_REQUESTS_REMEMBERED:
                del self._chat_handled[next(iter(self._chat_handled))]
        try:
            self._handle_chat_request(kind, request)
        except Exception as exc:
            # the type only: a message can carry text that does not belong in the page
            _log.warning("The chat provider failed on a %r request", kind, exc_info=True)
            self.chat_status("error", f"The chat failed ({type(exc).__name__})")

    def _handle_chat_request(self, kind: str, request: dict) -> None:
        chat = self._chat
        text, name, cell_ids = request.get("text"), request.get("name"), request.get("cell_ids")
        annotation_id = request.get("annotation_id")
        if kind == "send":
            if isinstance(text, str) and text.strip():
                chat.send(text)
        elif kind == "stop":
            chat.stop()
        elif kind == "model":
            if isinstance(name, str) and name:
                chat.set_model(name)
        elif kind == "locks":
            if isinstance(cell_ids, list) and all(isinstance(c, str) for c in cell_ids):
                chat.set_unlocked(cell_ids)
        elif kind in ("edit_keep", "edit_undo"):
            cell_id = request.get("cell_id")
            method = getattr(chat, "keep_edit" if kind == "edit_keep" else "undo_edit", None)
            if self._mode != "reviewer" and isinstance(cell_id, str) and cell_id and callable(method):
                if kind == "edit_undo" and _takes_reason(method):
                    method(cell_id, _clean_reason(request.get("reason")))
                else:  # Keep, and an Undo for a provider written before reasons
                    method(cell_id)
        elif kind in ("plan_go", "plan_first"):
            self._handle_plan_request(kind, request)
        elif kind in ("framing", "context_add", "context_remove", "new_conversation"):
            self._handle_framing_request(kind, request)
        elif kind in ("note_edit", "note_delete", "note_confirm") and isinstance(annotation_id, str) and annotation_id:
            if self._mode == "reviewer":  # read-only persona, as for annotations
                return
            if kind == "note_edit" and isinstance(text, str) and text.strip():
                self._chat_note_edit(annotation_id, text)
            elif kind == "note_confirm":
                self._chat_note_confirm(annotation_id)
            elif kind == "note_delete":
                self._chat_note_delete(annotation_id)

    def _handle_plan_request(self, kind: str, request: dict) -> None:
        """The analyst's answer to the agent's plan (Go), or the "Plan first" switch. Optional on the provider; not for the reviewer.
        The plan is named by `item_id` (a request's own `id` is its request id)."""
        if self._mode == "reviewer" or self.widget.chat_status.get("status") in _CHAT_BUSY:
            return
        method = getattr(self._chat, "approve_plan" if kind == "plan_go" else "set_plan_first", None)
        if not callable(method):
            return
        if kind == "plan_go":
            item_id = request.get("item_id")
            if isinstance(item_id, str) and item_id:
                method(item_id)
        elif isinstance(request.get("on"), bool):
            method(request["on"])

    def _handle_framing_request(self, kind: str, request: dict) -> None:
        """The analyst's framing of the conversation. Each call is optional on the provider (an older one is simply not asked), and
        the reviewer, who only reads, cannot change it."""
        if self._mode == "reviewer":
            return
        chat = self._chat
        method = getattr(chat, {
            "framing": "set_framing", "context_add": "add_context_file", "context_remove": "remove_context_file",
            "new_conversation": "new_conversation",
        }[kind], None)
        if not callable(method):
            return
        if self.widget.chat_status.get("status") in _CHAT_BUSY and kind != "new_conversation":
            return  # the framing waits while the agent works (the page disables it too)
        if kind == "framing":
            context = request.get("context")
            if isinstance(context, str):
                method(context)
        elif kind == "context_add":
            name = safe_file_name(request.get("name"))
            data = decode_context_file(name, request.get("data"))
            if data is None:
                _log.warning("A context file was refused: wrong extension, not base64, or over the size limit")
                return
            listed = {f.get("name") for f in (self.widget.chat_framing.get("files") or [])}
            if name not in listed and len(listed) >= CONTEXT_MAX_FILES:
                _log.warning("A context file was refused: %d files are attached already", len(listed))
                return
            method(name, data)
        elif kind == "context_remove":
            name = safe_file_name(request.get("name"))
            if name is not None:
                method(name)
        elif self.widget.chat_status.get("status") in _CHAT_BUSY:
            return  # a new conversation is refused while the agent works
        else:
            method()

    def _find_annotation(self, annotation_id: str) -> dict | None:
        for node in (self.widget.tree.get("nodes") or {}).values():
            for annotation in node.get("annotations") or []:
                if annotation.get("annotationId") == annotation_id:
                    return annotation
        for commit in self.widget.commits:
            annotation = commit.get("annotation") or {}
            if annotation.get("annotationId") == annotation_id:
                return annotation
        return None

    def _chat_note_edit(self, annotation_id: str, text: str) -> None:
        """The analyst edited an agent's annotation in the chat: the annotation is updated through the usual edit path (the source
        stores it, the Inspector shows it); `_on_edited_changed` then tells the provider and patches the item, as it does for an
        edit made in the Inspector."""
        base = self._find_annotation(annotation_id)
        # an annotation the tree does not know yet: send no tags at all, so the ones it has are left as they are
        base = base if base is not None else {"annotationId": annotation_id}
        base = {k: v for k, v in base.items() if k != "confirmed"}  # a confirmation is not part of the text the analyst edited
        self.update_annotation(
            annotation_id,
            {**base, "title": text[:40] or "Untitled annotation", "note": text, "editedByAnalyst": True},
        )

    def _chat_note_confirm(self, annotation_id: str) -> None:
        """The analyst confirmed an agent's annotation (in the chat or in the Inspector): the source keeps it, the provider is told (once, on
        this thread) and the chat item, if there is one, follows. The tree is then read again, off this thread, so that the annotation
        shows up in the Annotations tab. A source that cannot keep a confirmation confirms nothing: nothing may say it is confirmed."""
        known = self._find_annotation(annotation_id)
        if known is not None and not is_agent_note(known):
            return  # only an agent's suggestion is confirmed
        confirm = getattr(self._source, "confirm_annotation", None)
        if not callable(confirm):
            _log.warning("This source cannot keep a confirmation, so annotation %r was not confirmed", annotation_id)
            return
        try:
            if confirm(annotation_id) is False:
                return  # the source holds no such agent annotation
        except Exception:
            _log.warning("Could not confirm annotation %r", annotation_id, exc_info=True)
            return
        if known is None or confirmation_of(known) is None:  # the tree decides whether this is news
            self._chat_follow_up(self._chat_follows_confirm, annotation_id)
        self._run_write(self._refresh_after, annotation_id)

    def _refresh_after(self, annotation_id: str) -> None:
        try:
            self.refresh()
        except Exception:
            _log.warning("Could not read the history after confirming annotation %r", annotation_id, exc_info=True)

    def _chat_follows_confirm(self, annotation_id: str) -> None:
        method = getattr(self._chat, "note_confirmed", None) if self._chat is not None else None
        if callable(method):
            method(annotation_id)
        if self._chat is not None and self._chat_note_item(annotation_id) is not None:
            self._chat_patch_note(annotation_id, lambda item: {**item, "confirmed": True})

    def _chat_note_delete(self, annotation_id: str) -> None:
        self.remove_annotation(annotation_id)  # `_on_removed_changed` follows up in the chat

    def _chat_follow_up(self, follow, *args) -> None:
        """The chat's part of an annotation edit or delete runs after the source write is scheduled, and a provider that fails there
        must not undo or block it."""
        try:
            follow(*args)
        except Exception:
            _log.warning("The chat could not follow a change to an annotation", exc_info=True)

    def _chat_follows_edit(self, annotation_id: str, annotation: dict) -> None:
        """An annotation shown in the chat was edited (there or in the Inspector): the provider's stored item and the chat item follow."""
        text = annotation.get("note") or annotation.get("title") or ""
        item = self._chat_note_item(annotation_id) if self._chat is not None else None
        if item is None or not text or item.get("text") == text:  # a change of tags only is not an edit of the text
            return
        self._chat.note_changed(annotation_id, text)
        self._chat_patch_note(annotation_id, lambda item: {**item, "text": text, "detail": "edited by the analyst"})

    def _chat_follows_removal(self, annotation_id: str) -> None:
        if self._chat is None or self._chat_note_item(annotation_id) is None:
            return
        self._chat.note_changed(annotation_id, None)
        self._chat_patch_note(
            annotation_id,
            lambda item: {
                "id": item["id"], "role": "notice", "text": "annotation deleted by the analyst", "time": item.get("time", ""),
            },
        )

    def _chat_note_item(self, annotation_id: str) -> dict | None:
        with self._chat_lock:
            return next(
                (i for i in self.widget.chat_items if i.get("role") == "note" and i.get("annotation_id") == annotation_id), None
            )

    def _chat_patch_note(self, annotation_id: str, patch) -> None:
        with self._chat_lock:
            items = [
                patch(i) if i.get("role") == "note" and i.get("annotation_id") == annotation_id else i
                for i in self.widget.chat_items
            ]
            self.widget.chat_items = items
            self._chat_push("chat_items")

    def _on_chart_event(self, change: dict) -> None:
        """A chart settled in the Visualize tab: record it through the source (analysts only, once per event id)."""
        event = change.get("new") or {}
        record = getattr(self._source, "record_chart", None)
        if not self.widget.capture_charts or self._mode != "analyst" or record is None:
            return
        event_id, artifact_id, name, settings = (event.get(k) for k in ("id", "artifactId", "artifactName", "settings"))
        if not (isinstance(event_id, str) and isinstance(artifact_id, str) and isinstance(name, str) and isinstance(settings, dict)):
            return
        if event_id in self._handled_charts:
            return
        self._handled_charts.add(event_id)
        builder = valid_builder_state(event.get("builder"))
        # a chart an actor just added through table_request is that actor's step (only for a source that takes `agent`)
        claimed = self._table_claims.match(builder, event.get("tabName")) if _takes(record, "agent") else None
        self._run_write(self._record_chart, record, event_id, artifact_id, name, settings, _decode_png(event.get("image")), builder, claimed)

    def _record_chart(
        self, record, event_id: str, artifact_id: str, name: str, settings: dict, png: bytes | None, builder: dict | None = None, claimed=None
    ) -> None:
        # marimo's builder state goes only to a source that takes it: an older record_chart(artifact_id, name, settings, png) still works
        extra = {"builder": builder} if builder is not None and _takes_builder(record) else {}
        if claimed is not None:
            extra["agent"] = claimed[1]
        recorded = record(artifact_id, name, settings, png, **extra)
        if claimed is not None and recorded is not None:  # a claim is used up only by a step that was recorded for it
            self._table_claims.consume(claimed[0])
        if isinstance(recorded, dict):
            self.widget.chart_ack = {"eventId": event_id, **recorded}
        # the page keeps the browser's saved tabs in step with what is recorded (see chart-restore.ts)
        restore = self._charts_to_restore()
        if restore is not None and restore != self.widget.chart_restore:
            self.widget.chart_restore = restore
        self._refresh_charts_by_name()

    def _charts_to_restore(self) -> dict | None:
        """What the source says the page should have (None when it cannot say), by the cells of this notebook when the source
        takes them (a source written before 0.16 has no such parameter)."""
        fetch = getattr(self._source, "charts_to_restore", None)
        if not callable(fetch):
            return None
        try:
            restore = fetch(self._chart_cells) if self._chart_cells and _takes(fetch, "cells") else fetch()
        except Exception:
            _log.exception("could not read the recorded charts to restore")
            return None
        return restore if isinstance(restore, dict) else None

    def _hand_charts_to_restore_to_the_page(self, background: bool) -> None:
        """Give the page the charts the history recorded, so it can put them back into a browser that lacks them. Read off the
        history in a thread when that history is a live one, whose first read can take a while and must not hold up the notebook."""
        if not callable(getattr(self._source, "charts_to_restore", None)):
            return

        def hand_over() -> None:
            restore = self._charts_to_restore()
            if restore is None:
                return
            if restore:
                self.widget.chart_restore = restore
            self.widget.chart_restore_ready = True

        if background:
            threading.Thread(target=hand_over, name="pw-charts-restore", daemon=True).start()
        else:
            hand_over()

    def _on_mode_changed(self, change: dict) -> None:
        # The persona is fixed at construction; undo any frontend attempt to change it.
        if change["new"] != self._mode:
            self.widget.mode = self._mode

    def _on_show_tree_changed(self, change: dict) -> None:
        # Like the persona, fixed at construction; undo any frontend change.
        if change["new"] != self._show_tree:
            self.widget.show_tree = self._show_tree

    def _on_removed_changed(self, change: dict) -> None:
        removed = change["new"] or []
        if self._mode == "reviewer":  # read-only persona: always empty
            if removed:
                self.widget.removed_annotations = []
            return
        for annotation_id in removed:
            if annotation_id in self._handled_removals:
                continue
            self._handled_removals.add(annotation_id)
            self._run_write(self._remove_annotation_in_source, annotation_id, removed)
            self._chat_follow_up(self._chat_follows_removal, annotation_id)

    def _remove_annotation_in_source(self, annotation_id: str, removed: list) -> None:
        source_id = self._source_ids.get(annotation_id, annotation_id)
        if hasattr(self._source, "remove_annotation"):
            try:
                self._source.remove_annotation(source_id)
            except Exception:
                _log.warning("Could not remove annotation %r", source_id, exc_info=True)
        if source_id != annotation_id and source_id not in removed:
            # the source's own copy of it shows up in the tree under its id
            self._handled_removals.add(source_id)
            self.widget.removed_annotations = [*removed, source_id]

    def _on_edited_changed(self, change: dict) -> None:
        edited = change["new"] or {}
        if self._mode == "reviewer":
            if edited:
                self.widget.edited_annotations = {}
            return
        for annotation_id, annotation in edited.items():
            if self._handled_edits.get(annotation_id) == annotation:
                continue
            self._handled_edits[annotation_id] = annotation
            if hasattr(self._source, "update_annotation"):
                self._run_write(self._update_annotation_in_source, annotation_id, annotation)
            self._chat_follow_up(self._chat_follows_edit, annotation_id, annotation)

    def _update_annotation_in_source(self, annotation_id: str, annotation: dict) -> None:
        try:
            self._source.update_annotation(self._source_ids.get(annotation_id, annotation_id), annotation)
        except Exception:
            _log.warning("Could not update annotation %r", annotation_id, exc_info=True)

    def _on_export_requested(self, change: dict) -> None:
        request = change["new"] or {}
        if not request.get("requestId") or self._mode != "analyst":
            return
        # The report is built from what the sidebar already holds (the notes, the tree and the snapshot each picked
        # target carries), so it does not wait for the source's storage queue: with a live pmprov history that
        # queue can hold tens of minutes of writes, and the annotation writes ahead of it wait for it too. It runs
        # off marimo's kernel thread so the export does not freeze the other UI elements either.
        if self._writes is None:
            self._export_and_publish(request["requestId"])
            return
        thread = threading.Thread(
            target=self._export_and_publish, args=(request["requestId"],), name="pw-export", daemon=True
        )
        self._export_threads = [t for t in self._export_threads if t.is_alive()]
        self._export_threads.append(thread)
        thread.start()

    def _export_and_publish(self, request_id: str) -> None:
        result: dict = {"requestId": request_id}
        try:
            data = self.export_pdf()
            result["filename"] = re.sub(r"[^\w.-]+", "_", self._report_title).strip("_").lower() + ".pdf"
            result["data"] = base64.b64encode(data).decode("ascii")
        except Exception as exc:
            result["error"] = str(exc) or type(exc).__name__
        self.widget.export_result = result

    def export_pdf(
        self, path: str | pathlib.Path | None = None, title: str | None = None,
        include_authors: bool = False, include_settings: bool = False,
    ) -> bytes:
        """The annotation history as an academic-style PDF (needs the ``pdf`` extra).

        Annotations come in time order, each with its tags, the step number and
        the output it targets, drawn as the analysis showed it at that step
        (tables, figures). Returns the PDF bytes, and writes them to *path* if given.
        """
        from provenance_widget.export_pdf import build_pdf, collect_rows

        widget = self.widget
        rows = collect_rows(
            widget.tree,
            list(widget.commits),
            list(widget.removed_annotations),
            dict(widget.edited_annotations),
            dict(widget.annotation_aliases),
        )
        self._name_targets(rows)
        data = build_pdf(
            rows,
            self._artifact_value,
            title=title or self._report_title,
            stores_outputs=hasattr(self._source, "snapshot"),
            include_authors=include_authors,
            include_settings=include_settings,
        )
        if path is not None:
            pathlib.Path(path).write_bytes(data)
        return data

    def _name_targets(self, rows) -> None:
        """Targets a source stored without a name (only the state id) get their variable's name."""
        source = self._source
        if not hasattr(source, "variable_for_artifact"):
            return
        for row in rows:
            refs = []
            for ref in row.annotation.get("artifacts") or []:
                if ref.get("artifactName") in (None, "", ref.get("artifactId")):
                    try:
                        name = source.variable_for_artifact(row.state_id, ref.get("artifactId", ""))
                    except Exception:
                        name = None
                    ref = {**ref, "artifactName": name or ref.get("artifactName")}
                refs.append(ref)
            if refs:
                row.annotation = {**row.annotation, "artifacts": refs}

    def _artifact_value(self, row, ref: dict):
        """What an annotation's target held at its state, or None if it cannot be recovered."""
        source = self._source
        if not hasattr(source, "snapshot") or row.state_id not in (self.widget.tree.get("nodes") or {}):
            return None
        bound = source.snapshot_bindings(row.state_id) if hasattr(source, "snapshot_bindings") else set()
        name = None
        if hasattr(source, "variable_for_artifact"):
            name = source.variable_for_artifact(row.state_id, ref.get("artifactId", ""))
        for candidate in (ref.get("artifactName"), (ref.get("artifactName") or "").rsplit(".", 1)[0]):
            if name is None and candidate in bound:
                name = candidate
        if name is None:
            return self._shown_by_tuple_step(row, ref)
        try:
            return source.snapshot(row.state_id, [name]).get(name)
        except Exception:
            return None

    def _shown_by_tuple_step(self, row, ref: dict):
        """The output of a step that returns several variables (``figure, meta = ...``), when exactly one of them is a table
        or a figure. With none or several to show it is not known which the annotation meant, so nothing is guessed."""
        source = self._source
        if not hasattr(source, "variables_for_artifact"):
            return None
        from provenance_widget.export_pdf import is_displayable

        try:
            names = source.variables_for_artifact(row.state_id, ref.get("artifactId", ""))
            values = source.snapshot(row.state_id, names) if len(names) > 1 else {}
        except Exception:
            return None
        shown = [n for n in names if n in values and is_displayable(values[n])]
        return values[shown[0]] if len(shown) == 1 else None

    def remove_annotation(self, annotation_id: str) -> None:
        """Remove an annotation (hides it in the UI and deletes it in the source)."""
        if annotation_id not in self.widget.removed_annotations:
            self.widget.removed_annotations = [*self.widget.removed_annotations, annotation_id]

    def update_annotation(self, annotation_id: str, annotation_dict: dict) -> None:
        """Replace an annotation's content (title/note/tags) everywhere it shows."""
        self.widget.edited_annotations = {**self.widget.edited_annotations, annotation_id: annotation_dict}

    @property
    def latest_state_id(self) -> str | None:
        """The most recently recorded analysis state (last node in time order)."""
        nodes = self.widget.tree.get("nodes") or {}
        return next(reversed(nodes), None) if nodes else None

    @property
    def cursor_state_id(self) -> str | None:
        """The state the reviewer has stepped to, or None before any replay."""
        return self.widget.replay.get("stateId")

    def go_to(self, state_id: str) -> None:
        """Move the replay cursor to a state (what the sidebar's stepper does)."""
        node = (self.widget.tree.get("nodes") or {}).get(state_id)
        if node is None:
            raise KeyError(state_id)
        self.widget.replay = {
            "stateId": state_id,
            "params": node["params"],
            "isLatest": state_id == self.latest_state_id,
        }

    def go_latest(self) -> None:
        latest = self.latest_state_id
        if latest is not None:
            self.go_to(latest)

    def commit_annotation(self, annotation_dict: dict, state_id: str | None = None) -> None:
        """Record an annotation, associating it with an analysis state.

        Pass state_id explicitly to force it. Otherwise this resolves it
        from the annotation's own targeted artifact(s), via the source's
        `state_for_artifact()` — the state that contains/produced the
        artifact the annotation is actually about. Falls back to the latest
        recorded state if no artifact resolves (a note about the whole
        analysis), and to "python" only when nothing is recorded yet.
        """
        if state_id is None:
            for ref in annotation_dict.get("artifacts") or []:
                resolved = self._source.state_for_artifact(ref.get("artifactId", ""))
                if resolved:
                    state_id = resolved
                    break
        if state_id is None:
            # Not about a specific output: it's about the analysis as a whole,
            # so attach it to the latest state — an immutable snapshot of the
            # analysis as it stands now. "python" only if nothing is recorded yet.
            state_id = self.latest_state_id or "python"
        self.widget.commits = [*self.widget.commits, {"stateId": state_id, "annotation": annotation_dict}]

    def _on_replay_ping(self, change) -> None:
        """Answer the player's ping. It is handled after the move it follows, so by now the notebook has redrawn for it."""
        self.widget.replay_pong = dict(change["new"])

    def _cursor_from(self, replay: dict) -> str | None:
        """The recorded state a reviewer is looking at.

        Reviewers always look at the recorded history (the latest recorded
        state until they step elsewhere): a freshly opened notebook's live
        variables are not that history. Analysts work on the live analysis,
        so their cursor is None.
        """
        if self._mode != "reviewer":
            return None
        nodes = self.widget.tree.get("nodes") or {}
        state_id = replay.get("stateId")
        if state_id == INITIAL_STATE or state_id in nodes:
            return state_id
        return self.latest_state_id

    def on_replay(self, callback) -> None:
        """Call `callback(state_id)` whenever the reviewer steps to another
        recorded state (always the state itself, `Latest` included, and
        `INITIAL_STATE` for the start, before the first step). Analysts get None."""
        self.widget.observe(lambda change: callback(self._cursor_from(change["new"])), names="replay")

    def reactive_cursor(self, state_factory):
        """Bind the replay cursor to a marimo state and return its getter.

        Pass `mo.state`. A cell that calls the getter re-runs each time the
        reviewer steps (or clicks Replay on an annotation), so notebook cells
        can render the snapshot for that step. Starts at the latest recorded
        state for a reviewer.
        """
        get_cursor, set_cursor = state_factory(self._cursor_from(self.widget.replay))
        self.on_replay(set_cursor)
        self.widget.outputs_follow_cursor = True
        return get_cursor

    def snapshot(self, state_id: str | None = None) -> Snapshot:
        """The whole analysis at *state_id*, or a live snapshot when None.

        Needs a source that implements `snapshot(state_id, names)` and
        `snapshot_bindings(state_id)` (PmprovAdapter does, with pmprov >= 0.8).
        Other sources give an empty snapshot, so every variable reads as
        "not computed yet". Values load lazily, per name.
        """
        if state_id is None:
            return Snapshot(state_id=None)
        if state_id == INITIAL_STATE:
            # before the first step: nothing is bound, so every variable reads as "not computed yet"
            return Snapshot(state_id=INITIAL_STATE, operation="initial state", step=0, bound=frozenset())
        node = (self.widget.tree.get("nodes") or {}).get(state_id, {})
        bound: frozenset[str] | None = None
        error: str | None = None
        loader = None
        if hasattr(self._source, "snapshot"):
            source = self._source

            def loader(names: list[str]) -> dict:
                try:
                    return source.snapshot(state_id, names)
                except Exception:
                    return {}

            if hasattr(source, "snapshot_bindings"):
                try:
                    bound = frozenset(source.snapshot_bindings(state_id))
                except Exception as exc:  # e.g. a pmprov too old to record bindings
                    error = f"{type(exc).__name__}: {exc}"
        produced: frozenset[str] = frozenset()
        if hasattr(self._source, "snapshot_produced"):
            try:
                produced = frozenset(self._source.snapshot_produced(state_id, node.get("parentStateId")))
            except Exception:
                pass  # no highlight of what a step produced, nothing else is lost
        nodes = self.widget.tree.get("nodes") or {}
        path: list[dict] = []
        current = state_id
        while current in nodes:
            path.append(nodes[current])
            current = nodes[current].get("parentStateId")
        # settings in force at this state: the latest value of each parameter
        # along the path (e.g. the filter chosen several steps earlier)
        params: dict = {}
        for path_node in reversed(path):
            params.update(path_node.get("params") or {})
        path_length = len(path)
        return Snapshot(
            state_id=state_id,
            bound=bound,
            produced=produced,
            error=error,
            loader=loader,
            operation=(node.get("operation") or {}).get("name"),
            params=params,
            step=path_length or None,
        )
