from __future__ import annotations

import base64
import concurrent.futures
import inspect
import logging
import pathlib
import re
import threading
import warnings

import anywidget
import traitlets

from provenance_widget.builder_state import valid_builder_state
from provenance_widget.chart_tables import chart_layout, table_cells
from provenance_widget.element_snapshot import SNAPSHOT_IMAGE_MAX_BYTES
from provenance_widget.interfaces import EmptyProvenanceSource, ProvenanceSource
from provenance_widget.serialize import tree_to_json
from provenance_widget.snapshot import INITIAL_STATE, Snapshot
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
    # The guided tutorial (mode "guide"): the notebook decides which stop the student is on and says so here. Shape:
    # {"title", "stops": [{"id", "title", "goal", "annotations": [str]}], "current": int, "next": {"label", "targets": [ref]} or {},
    # "message", "reached": {"stop", "token"} or {}, "counts": {"steps", "detours"}}, where a ref is {"artifactName", "granularity",
    # "detail"} or {"control": name}. The panel methods guide_stops, guide_at, guide_reached and guide_counts write it.
    guide = traitlets.Dict({}).tag(sync=True)


def _takes(function, name: str) -> bool:
    """Whether a source's method accepts the argument `name` (a source written for an earlier version may not)."""
    try:
        parameters = inspect.signature(function).parameters.values()
    except (TypeError, ValueError):
        return False
    return any(p.name == name or p.kind is inspect.Parameter.VAR_KEYWORD for p in parameters)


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
_VALID_MODES = ("analyst", "reviewer", "guide")


class ProvenancePanel:
    """Python-side façade wrapping one ProvenanceWidget instance.

    `mode` ("analyst", "reviewer" or "guide") is fixed at construction: it decides
    which UI exists (annotation composer/edit/delete, read-only replay
    stepper, or the guided tutorial that the notebook drives through
    guide_stops/guide_at/guide_reached/guide_counts), so a reader of the
    notebook cannot switch themselves into it. The guide mode keeps no
    annotations and has no replay cursor.
    The Tree tab is hidden unless `show_tree=True` (or `tabs` includes
    "tree"); like the persona, it can't be changed from the UI.
    `empty_hint` replaces the line the analyst's list shows while there is no annotation yet, for a course that wants to
    say how to write one.
    `capture_charts=True` shows marimo's Visualize button on tables (also in `marimo run`) and records each chart the analyst builds
    there as a step, through the source's optional `record_chart(artifact_id, artifact_name, settings)`. With a source that also has
    `charts_to_restore()`, a resumed history gives those charts back in a browser that lacks them (marimo keeps the chart builder only
    in the browser): the page restores them and reloads once.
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
        )
        if capture_charts:
            enable_chart_builder()
        self._handled_charts: set[str] = set()
        # name of a table -> the cell that draws it in this notebook: asked here, while the cell that makes the panel runs
        self._chart_cells: dict = table_cells() if capture_charts and mode == "analyst" else {}
        if capture_charts and mode == "analyst":
            self.widget.chart_layout = chart_layout(self._chart_cells)
            self._hand_charts_to_restore_to_the_page(background=build_in_background)
        self._auto_refresh_stop: threading.Event | None = None
        self._persisted_commit_count = 0
        # commits made while no analysis state was recorded yet (see _persist_commit)
        self._pending_commits: list[dict] = []
        self._pending_lock = threading.Lock()
        # last token given to a guide_reached call; it only grows, so a token is never seen twice
        self._guide_reach_token = 0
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
        # Sources like PmprovAdapter grow on their own as the notebook runs
        # (a live pmprov RuntimeTracker being traced in the background) — for
        # those, poll and push updates automatically so tracked cells don't
        # need to call refresh() themselves. Sources with a fixed snapshot
        # (MockProvenanceSource, EmptyProvenanceSource) have no settle()
        # method and are skipped — there's nothing new to poll for.
        if auto_refresh and hasattr(self._source, "settle"):
            self._start_auto_refresh()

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
        if self._mode == "guide":
            return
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
        self._run_write(self._record_chart, record, event_id, artifact_id, name, settings, _decode_png(event.get("image")), builder)

    def _record_chart(
        self, record, event_id: str, artifact_id: str, name: str, settings: dict, png: bytes | None, builder: dict | None = None
    ) -> None:
        # marimo's builder state goes only to a source that takes it: an older record_chart(artifact_id, name, settings, png) still works
        extra = {"builder": builder} if builder is not None and _takes_builder(record) else {}
        recorded = record(artifact_id, name, settings, png, **extra)
        if isinstance(recorded, dict):
            self.widget.chart_ack = {"eventId": event_id, **recorded}
        # the page keeps the browser's saved tabs in step with what is recorded (see chart-restore.ts)
        restore = self._charts_to_restore()
        if restore is not None and restore != self.widget.chart_restore:
            self.widget.chart_restore = restore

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
        if self._mode == "guide":
            return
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
        if self._mode == "guide":
            return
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

    def _update_annotation_in_source(self, annotation_id: str, annotation: dict) -> None:
        try:
            self._source.update_annotation(self._source_ids.get(annotation_id, annotation_id), annotation)
        except Exception:
            _log.warning("Could not update annotation %r", annotation_id, exc_info=True)

    def _on_export_requested(self, change: dict) -> None:
        if self._mode == "guide":
            return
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

    def _need_guide_mode(self) -> None:
        if self._mode != "guide":
            raise RuntimeError("guide_* needs mode='guide'")

    def guide_stops(self, title: str, stops: list[dict]) -> None:
        """Set the tutorial's title and stops (each {"id", "title", "goal", "annotations"}); the student starts at the first one."""
        self._need_guide_mode()
        self.widget.guide = {
            "title": title, "stops": stops, "current": 0, "next": {}, "message": "", "reached": {},
            "counts": {"steps": 0, "detours": 0},
        }

    def guide_at(self, current: int, next: dict | None, message: str = "") -> None:
        """Say which stop the student is on, what to do next ({"label", "targets"}, or None for nothing) and a message."""
        self._need_guide_mode()
        self.widget.guide = {**self.widget.guide, "current": current, "next": next or {}, "message": message}

    def guide_reached(self, stop: int) -> None:
        """Say the student reached a stop. Each call carries a new token, so the page sees a repeated reach too."""
        self._need_guide_mode()
        self._guide_reach_token += 1
        self.widget.guide = {**self.widget.guide, "reached": {"stop": stop, "token": self._guide_reach_token}}

    def guide_counts(self, steps: int, detours: int) -> None:
        """Say how many steps the student has recorded and how many of them were detours from the guided path."""
        self._need_guide_mode()
        self.widget.guide = {**self.widget.guide, "counts": {"steps": steps, "detours": detours}}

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
